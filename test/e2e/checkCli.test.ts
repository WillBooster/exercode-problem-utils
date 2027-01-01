import child_process from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, expect, test } from 'vitest';

const cliPath = path.resolve('packages/problem-utils/src/cli/exercodeProblem.ts');

const tempRoots: string[] = [];
afterAll(async () => {
  await Promise.all(tempRoots.map((tempRoot) => fs.promises.rm(tempRoot, { recursive: true, force: true })));
});

function runCheck(
  rootDir: string,
  args: string[] = [],
  env: Record<string, string> = {}
): child_process.SpawnSyncReturns<string> {
  // The synchronous spawn blocks Vitest's timers, so enforce the deadline on the child itself;
  // SIGTERM lets the CLI's signal handlers tear down harness process groups and temp copies.
  return child_process.spawnSync('bun', ['run', cliPath, rootDir, ...args], {
    encoding: 'utf8',
    // The workflow run that executes these tests must not report the failures of their fixtures.
    env: { ...process.env, GITHUB_OUTPUT: '', GITHUB_STEP_SUMMARY: '', ...env },
    timeout: 110_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function copyProblemToTempRoot(): Promise<string> {
  await fs.promises.mkdir('temp', { recursive: true });
  const tempRoot = await fs.promises.mkdtemp(path.join('temp', 'check_'));
  tempRoots.push(tempRoot);
  const problemDir = path.join(tempRoot, 'a_plus_b_file');
  await fs.promises.cp('example/a_plus_b_file', problemDir, { recursive: true });
  return tempRoot;
}

test('check judges model_answers and model_answers.fails of all problems', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const problemDir = path.join(tempRoot, 'a_plus_b_file');
  // A wrong answer under model_answers.fails must be reported as passing (it fails as expected).
  await fs.promises.cp(
    path.join(problemDir, 'model_answers.test', 'javascript_wa'),
    path.join(problemDir, 'model_answers.fails', 'javascript_wa'),
    { recursive: true }
  );

  const result = runCheck(tempRoot);

  if (result.stderr) console.error(result.stderr);
  expect(result.stdout).toContain('✓ a_plus_b_file model_answers/javascript');
  expect(result.stdout).toContain('✓ a_plus_b_file model_answers.fails/javascript_wa');
  expect(result.stdout).toContain('2 passed, 0 failed, 0 not judged (2 runs, 1 problems, ');
  expect(result.status).toBe(0);
});

test('check rejects a committed copy of the default stdio harness', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  await fs.promises.writeFile(
    path.join(tempRoot, 'a_plus_b_file', 'judge.ts'),
    `import { stdioJudgePreset } from '@exercode/problem-utils/presets/stdio';\n\nawait stdioJudgePreset(import.meta.dirname);\n`
  );

  const result = runCheck(tempRoot);

  expect(result.stderr).toContain('judge.ts must not be committed');
  expect(result.status).toBe(1);
});

test('check rejects a standard problem without test cases', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  await fs.promises.rm(path.join(tempRoot, 'a_plus_b_file', 'test_cases'), { recursive: true });

  const result = runCheck(tempRoot);

  expect(result.stderr).toContain('needs at least one test case');
  expect(result.status).toBe(1);
});

test('check reports a model answer that fails a test case', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const problemDir = path.join(tempRoot, 'a_plus_b_file');
  await fs.promises.rm(path.join(problemDir, 'model_answers', 'javascript'), { recursive: true });
  await fs.promises.cp(
    path.join(problemDir, 'model_answers.test', 'javascript_wa'),
    path.join(problemDir, 'model_answers', 'javascript_wa'),
    { recursive: true }
  );

  const summaryPath = path.join(tempRoot, 'summary.md');
  const result = runCheck(tempRoot, [], { GITHUB_STEP_SUMMARY: summaryPath });

  const summary = await fs.promises.readFile(summaryPath, 'utf8');
  expect(summary).toContain('### ✗ a_plus_b_file model_answers/javascript_wa');
  expect(summary).toContain('WRONG_ANSWER on test case');
  expect(summary).toContain(`(cd ./${problemDir} && bun x exercode-problem judge model_answers/javascript_wa)`);
  expect(result.stderr).toContain('WRONG_ANSWER on test case');
  expect(result.stdout).toContain('0 passed, 1 failed');
  expect(result.status).toBe(1);
});

// Code rules and required submission files check the submission once; they do not replace the
// per-case output comparison. The rules fail the model answer, so the authoring error must surface
// before the static analysis.
test.each(["requiredRegExpsInCode: ['no_such_token']", "requiredSubmissionFilePaths: ['missing.txt']"])(
  'check rejects a problem with %s whose test case lacks an expected output',
  { timeout: 120_000 },
  async (frontMatterLine) => {
    const tempRoot = await copyProblemToTempRoot();
    const problemDir = path.join(tempRoot, 'a_plus_b_file');
    const problemFilePath = path.join(problemDir, 'problem.md');
    const problemFile = await fs.promises.readFile(problemFilePath, 'utf8');
    await fs.promises.writeFile(
      problemFilePath,
      problemFile.replace("requiredOutputFilePaths: ['c.txt']", frontMatterLine)
    );
    await fs.promises.rm(path.join(problemDir, 'test_cases', 'test_1.fout'), { recursive: true });

    const result = runCheck(tempRoot);

    expect(result.stderr).toContain('test case test_1 needs an expected output');
    expect(result.status).toBe(1);
  }
);

test(
  'check accepts a required-output-files problem whose test case has no expected output',
  { timeout: 120_000 },
  async () => {
    const tempRoot = await copyProblemToTempRoot();
    // The presence of the required output file judges such a case.
    await fs.promises.rm(path.join(tempRoot, 'a_plus_b_file', 'test_cases', 'test_1.fout'), { recursive: true });

    const result = runCheck(tempRoot);

    if (result.stderr) console.error(result.stderr);
    expect(result.stdout).toContain('1 passed, 0 failed');
    expect(result.status).toBe(0);
  }
);

test.each(['SIGINT', 'SIGTERM', 'SIGKILL'] as const)(
  'check removes HTML serving files after a harness receives %s',
  { timeout: 120_000 },
  async (signal) => {
    const tempRoot = await copyProblemToTempRoot();
    const marker = path.resolve(tempRoot, 'served-directory.txt');
    const problemDir = path.join(tempRoot, 'a_plus_b_file');
    await fs.promises.writeFile(
      path.join(problemDir, 'judge.ts'),
      `import { writeFileSync } from 'node:fs';
import { createHtmlServedDirectory } from '@exercode/problem-utils-browser';
const directory = await createHtmlServedDirectory(process.argv[2]);
writeFileSync(${JSON.stringify(marker)}, directory.path);
process.kill(process.pid, ${JSON.stringify(signal)});
`
    );
    const result = runCheck(tempRoot);
    const servedDirectory = await fs.promises.readFile(marker, 'utf8');
    try {
      expect(result.status, result.stderr).toBe(1);
      expect(fs.existsSync(servedDirectory)).toBe(false);
      expect(fs.existsSync(path.join(problemDir, 'model_answers', 'javascript', 'main.mjs'))).toBe(true);
    } finally {
      await fs.promises.rm(servedDirectory, { recursive: true, force: true });
    }
  }
);

test('check skips a valid agent challenge and fails an invalid or unexplained one', { timeout: 120_000 }, async () => {
  await fs.promises.mkdir('temp', { recursive: true });
  const tempRoot = await fs.promises.mkdtemp(path.join('temp', 'check_'));
  tempRoots.push(tempRoot);
  const writeAgentChallenge = async (name: string, method: string, hasExplanation: boolean): Promise<void> => {
    const problemDir = path.join(tempRoot, name);
    await fs.promises.mkdir(path.join(problemDir, 'model_answers', 'explanation'), { recursive: true });
    await fs.promises.writeFile(
      path.join(problemDir, 'problem.md'),
      `---\nname: ${name}\nagentChallenge:\n  playgrounds: [bbs]\n  expectedRequest:\n    method: ${method}\n    path: /messages\n---\n\nPost a greeting.\n`
    );
    if (hasExplanation) {
      await fs.promises.writeFile(path.join(problemDir, 'model_answers', 'explanation', 'explanation.md'), '# 解説\n');
    }
  };
  await writeAgentChallenge('valid', 'POST', true);

  const validResult = runCheck(tempRoot);

  expect(validResult.stdout).toContain('- not judged: valid: an agent challenge');
  expect(validResult.stdout).toContain('0 passed, 0 failed, 1 not judged (0 runs, 1 problems, ');
  expect(validResult.status).toBe(0);

  await writeAgentChallenge('invalid', 'post', true);
  await writeAgentChallenge('unexplained', 'POST', false);

  const invalidResult = runCheck(tempRoot);

  expect(invalidResult.stderr).toContain('✗ invalid: invalid agentChallenge');
  expect(invalidResult.stderr).toContain('✗ unexplained: no explanation found');
  expect(invalidResult.status).toBe(1);
});

test('check judges only what the commits since a base affect', { timeout: 120_000 }, async () => {
  const repoDir = path.resolve(await copyProblemToTempRoot());
  const rootDir = path.join(repoDir, 'courses');
  const problemDirs = ['changed', 'deleted', 'manual', 'skipped', 'untouched'].map((name) => path.join(rootDir, name));
  for (const problemDir of problemDirs) {
    await fs.promises.cp(path.join(repoDir, 'a_plus_b_file'), problemDir, { recursive: true });
  }
  await fs.promises.rm(path.join(rootDir, 'manual', 'model_answers'), { recursive: true });
  await fs.promises.writeFile(
    path.join(rootDir, 'manual', 'problem.md'),
    '---\nname: manual\nisManualScoringRequired: true\n---\n\nWrite a report.\n'
  );
  await fs.promises.rm(path.join(repoDir, 'a_plus_b_file'), { recursive: true });
  await fs.promises.writeFile(path.join(repoDir, 'bun.lock'), '{}\n');
  const git = (...args: string[]): string =>
    child_process.execFileSync(
      'git',
      ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'core.hooksPath=/dev/null', ...args],
      { cwd: repoDir, encoding: 'utf8' }
    );
  const commit = (): string => {
    git('add', '.');
    git('commit', '--quiet', '--message', 'test');
    return git('rev-parse', 'HEAD').trim();
  };
  git('init', '--quiet');
  const firstCommit = commit();

  for (const name of ['changed', 'manual', 'skipped']) {
    await fs.promises.appendFile(path.join(rootDir, name, 'problem.md'), '\nMore text.\n');
  }
  await fs.promises.rm(path.join(rootDir, 'deleted'), { recursive: true });
  const problemCommit = commit();
  const outputPath = path.join(repoDir, '..', `${path.basename(repoDir)}.output`);
  tempRoots.push(outputPath);
  const problemResult = runCheck(rootDir, ['--changed-since', firstCommit, '--skip', 'skipped'], {
    GITHUB_OUTPUT: outputPath,
  });
  expect(problemResult.status, problemResult.stderr).toBe(0);
  expect(problemResult.stdout).toContain('✓ changed model_answers/javascript');
  expect(problemResult.stdout).toContain('- not judged: manual: ');
  expect(problemResult.stdout).toContain('- not judged: skipped: ');
  expect(problemResult.stdout).toContain('1 passed, 0 failed, 2 not judged (1 runs, ');
  expect(await fs.promises.readFile(outputPath, 'utf8')).toBe('not-judged-count=2\n');

  const manualResult = runCheck(rootDir, ['--sample', '--only', 'manual', '--changed-since', firstCommit]);
  expect(manualResult.stdout).toContain('0 passed, 0 failed, 1 not judged (0 runs, ');

  await fs.promises.writeFile(path.join(repoDir, 'README.md'), 'text\n');
  const documentCommit = commit();
  const documentResult = runCheck(rootDir, ['--changed-since', problemCommit]);
  expect(documentResult.status, documentResult.stderr).toBe(0);
  expect(documentResult.stdout).toContain('0 passed, 0 failed, 0 not judged (0 runs, ');

  // A problem that the check leaves out is no part of the environment.
  await fs.promises.appendFile(path.join(rootDir, 'changed', 'model_answers', 'javascript', 'main.mjs'), '\n');
  const otherCommit = commit();
  for (const args of [[rootDir, '--only', 'untouched'], [path.join(rootDir, 'untouched')]]) {
    const otherResult = runCheck(args[0] ?? '', [...args.slice(1), '--changed-since', documentCommit]);
    expect(otherResult.status, otherResult.stderr).toBe(0);
    expect(otherResult.stdout).toContain('Selected 0 changed problems and a sample of 0 problems.');
  }

  // Files outside the problems may belong to the environment, wherever they are.
  await fs.promises.mkdir(path.join(repoDir, '.config'));
  await fs.promises.writeFile(path.join(repoDir, '.config', 'mise.toml'), '');
  commit();
  const configurationResult = runCheck(rootDir, ['--changed-since', otherCommit]);
  expect(configurationResult.status, configurationResult.stderr).toBe(0);
  expect(configurationResult.stdout).toContain('1 passed, 0 failed, 0 not judged (1 runs, ');
  const configurationCommit = git('rev-parse', 'HEAD').trim();

  // The three judgeable problems are alike, so one of them represents the environment.
  await fs.promises.writeFile(path.join(repoDir, 'bun.lock'), '{ }\n');
  commit();
  const environmentResult = runCheck(rootDir, ['--changed-since', configurationCommit]);
  expect(environmentResult.status, environmentResult.stderr).toBe(0);
  expect(environmentResult.stdout).toContain('1 passed, 0 failed, 0 not judged (1 runs, ');

  // A represented problem that can no longer be judged gives its place to another one.
  const sampledName = /✓ (\S+)/u.exec(environmentResult.stdout)?.[1] ?? '';
  await fs.promises.rm(path.join(rootDir, sampledName, 'model_answers'), { recursive: true });
  await fs.promises.copyFile(path.join(rootDir, 'manual', 'problem.md'), path.join(rootDir, sampledName, 'problem.md'));
  const unjudgeableCommit = commit();
  await fs.promises.writeFile(path.join(repoDir, 'bun.lock'), '{}\n');
  commit();
  const replacedResult = runCheck(rootDir, ['--changed-since', unjudgeableCommit]);
  expect(replacedResult.status, replacedResult.stderr).toBe(0);
  expect(replacedResult.stdout).toContain('1 passed, 0 failed, 0 not judged (1 runs, ');
  expect(replacedResult.stdout).not.toContain(`✓ ${sampledName} `);

  const lastProblemsCommit = git('rev-parse', 'HEAD').trim();
  for (const problemDir of problemDirs) await fs.promises.rm(problemDir, { recursive: true, force: true });
  await fs.promises.writeFile(path.join(rootDir, 'course.yaml'), 'name: test\n');
  commit();
  const emptiedResult = runCheck(rootDir, ['--changed-since', lastProblemsCommit]);
  expect(emptiedResult.status, emptiedResult.stderr).toBe(0);
  expect(emptiedResult.stdout).toContain('0 passed, 0 failed, 0 not judged (0 runs, ');

  git('config', 'core.sparseCheckout', 'true');
  expect(runCheck(rootDir, ['--changed-since', lastProblemsCommit]).status).not.toBe(0);
  git('config', '--unset', 'core.sparseCheckout');

  // A directory can be missing on disk although HEAD has it.
  await fs.promises.rename(rootDir, `${rootDir}.moved`);
  expect(runCheck(rootDir, ['--changed-since', lastProblemsCommit]).status).not.toBe(0);
  await fs.promises.rename(`${rootDir}.moved`, rootDir);

  const emptiedCommit = git('rev-parse', 'HEAD').trim();
  await fs.promises.rm(rootDir, { recursive: true });
  commit();
  expect(runCheck(rootDir, ['--changed-since', emptiedCommit]).status).toBe(0);
  expect(runCheck(path.join(repoDir, 'misspelled'), ['--changed-since', emptiedCommit]).status).not.toBe(0);
  await fs.promises.mkdir(rootDir);

  // Passing would hide that the affected problems are unknown.
  expect(runCheck(rootDir, ['--changed-since', '']).status).not.toBe(0);
  expect(runCheck(rootDir, ['--changed-since', '1'.repeat(40)]).status).not.toBe(0);
});

test('check covers every problem once across the shards', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  for (const name of ['second', 'third']) {
    await fs.promises.cp(path.join(tempRoot, 'a_plus_b_file'), path.join(tempRoot, name), { recursive: true });
  }

  const results = ['1/2', '2/2'].map((shard) => runCheck(tempRoot, ['--shard', shard, '--concurrency', '2']));

  expect(results.map((result) => result.status)).toEqual([0, 0]);
  const judged = results.flatMap((result) => [...result.stdout.matchAll(/✓ (\S+)/gu)].map((match) => match[1]));
  expect(judged.toSorted()).toEqual(['a_plus_b_file', 'second', 'third']);
});

test(
  'check samples outside a Git working tree and names the problems that --skip leaves out',
  { timeout: 120_000 },
  async () => {
    const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'check_'));
    tempRoots.push(tempRoot);
    await fs.promises.cp('example/a_plus_b_file', path.join(tempRoot, 'a_plus_b_file'), { recursive: true });

    const sampleResult = runCheck(tempRoot, ['--sample']);
    const skippedResult = runCheck(tempRoot, ['--sample', '--skip', 'a_plus_b_file']);

    expect(sampleResult.status, sampleResult.stderr).toBe(0);
    expect(sampleResult.stdout).toContain('1 passed, 0 failed, 0 not judged (1 runs, ');
    expect(skippedResult.status, skippedResult.stderr).toBe(0);
    expect(skippedResult.stdout).toContain('- not judged: a_plus_b_file: excluded by --skip');
    expect(runCheck(tempRoot, ['--only', 'missing', '--shard', '1/2']).status).toBe(1);
  }
);

test('check samples every executed language and no problem that cannot be judged', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const problemDir = path.join(tempRoot, 'a_plus_b_file');
  const pythonDir = path.join(tempRoot, 'python');
  await fs.promises.cp(problemDir, pythonDir, { recursive: true });
  await fs.promises.rm(path.join(pythonDir, 'model_answers'), { recursive: true });
  await fs.promises.mkdir(path.join(pythonDir, 'model_answers', 'python'), { recursive: true });
  await fs.promises.writeFile(path.join(pythonDir, 'model_answers', 'python', 'main.py'), 'raise SystemExit(1)\n');
  // A file that an answer only carries does not run its language.
  await fs.promises.writeFile(path.join(problemDir, 'model_answers', 'javascript', 'fixture.py'), '');
  const malformedDir = path.join(tempRoot, 'malformed judge');
  await fs.promises.cp(problemDir, malformedDir, { recursive: true });
  await fs.promises.writeFile(path.join(malformedDir, 'judge.ts'), 'import {;\n');
  const summaryPath = path.join(tempRoot, 'summary.md');

  const result = runCheck(tempRoot, ['--sample'], { GITHUB_STEP_SUMMARY: summaryPath });

  expect(result.stdout).toContain('✓ a_plus_b_file model_answers/javascript');
  expect(result.stderr).toContain('✗ python model_answers/python');
  expect(result.stderr).toContain('✗ malformed judge model_answers/javascript');
  const command = /\(cd .*malformed.*\)/u.exec(await fs.promises.readFile(summaryPath, 'utf8'))?.[0] ?? '';
  const repeated = child_process.spawnSync('bash', ['-c', command.replace(/&& .*/u, '&& ls judge.ts)')], {
    encoding: 'utf8',
  });
  expect(repeated.stdout.trim()).toBe('judge.ts');

  for (const dir of [problemDir, pythonDir, malformedDir]) {
    await fs.promises.rm(path.join(dir, 'model_answers'), { recursive: true });
    await fs.promises.writeFile(path.join(dir, 'problem.md'), '---\nname: m\nisManualScoringRequired: true\n---\n');
    await fs.promises.rm(path.join(dir, 'judge.ts'), { force: true });
  }
  const manualResult = runCheck(tempRoot, ['--sample']);
  expect(manualResult.status, manualResult.stderr).toBe(0);
  expect(manualResult.stdout).toContain('0 passed, 0 failed, 3 not judged (0 runs, ');
});

test('check samples every way to judge an answer', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const problemDir = path.join(tempRoot, 'a_plus_b_file');
  const copyProblem = async (name: string): Promise<string> => {
    await fs.promises.cp(problemDir, path.join(tempRoot, name), { recursive: true });
    return path.join(tempRoot, name);
  };
  // These come first by name, so that they would represent the answers that run in the other problems.
  const staticDir = await copyProblem('a_code_rules');
  await fs.promises.rm(path.join(staticDir, 'test_cases'), { recursive: true });
  await fs.promises.writeFile(
    path.join(staticDir, 'problem.md'),
    '---\nname: rules\nforbiddenTextsInCode: [eval]\n---\n\nText.\n'
  );
  const localDir = await copyProblem('a_local_judge');
  await fs.promises.writeFile(path.join(localDir, 'judge.ts'), "import './first.js';\n");
  await fs.promises.writeFile(path.join(localDir, 'first.ts'), "import './second.js';\n");
  await fs.promises.writeFile(path.join(localDir, 'second.ts'), 'process.exit(1);\n');
  const wrapperDir = await copyProblem('wrapped_judge');
  await fs.promises.writeFile(path.join(wrapperDir, 'judge.ts'), "import './first.js';\n");
  await fs.promises.writeFile(path.join(wrapperDir, 'first.ts'), "import './second.js';\n");
  await fs.promises.writeFile(path.join(wrapperDir, 'second.ts'), "import 'missing-package';\n");

  const wrongDir = await copyProblem('wrong_answer');
  await fs.promises.mkdir(path.join(wrongDir, 'model_answers.fails', 'python'), { recursive: true });
  await fs.promises.writeFile(path.join(wrongDir, 'model_answers.fails', 'python', 'main.py'), 'raise SystemExit(1)\n');

  // A rejected answer does not show that Python runs.
  const pythonDir = await copyProblem('zz_python');
  await fs.promises.rm(path.join(pythonDir, 'model_answers'), { recursive: true });
  await fs.promises.mkdir(path.join(pythonDir, 'model_answers', 'python'), { recursive: true });
  await fs.promises.writeFile(path.join(pythonDir, 'model_answers', 'python', 'main.py'), 'raise SystemExit(1)\n');

  const result = runCheck(tempRoot, ['--sample']);

  const judged = [...`${result.stdout}${result.stderr}`.matchAll(/[✓✗] (\S+ model_answers[\w./]*)/gu)].map(
    (match) => match[1]
  );
  expect(judged.toSorted()).toEqual([
    'a_code_rules model_answers/javascript',
    'a_local_judge model_answers/javascript',
    'wrapped_judge model_answers/javascript',
    'wrong_answer model_answers.fails/python',
    'wrong_answer model_answers/javascript',
    'zz_python model_answers/python',
  ]);
  expect(runCheck(tempRoot, ['--sample', '--skip', 'zz_python']).stdout).toContain('- not judged: zz_python: excluded');
});

test('check judges problems scored by hand only as far as something judges them', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const acceptingDir = path.join(tempRoot, 'a_plus_b_file');
  const frontMatter = '---\nname: manual\nisManualScoringRequired: true\n---\n\nText.\n';
  await fs.promises.writeFile(path.join(acceptingDir, 'problem.md'), frontMatter);
  const unjudgeableDir = path.join(tempRoot, 'without_cases');
  await fs.promises.cp(acceptingDir, unjudgeableDir, { recursive: true });
  await fs.promises.rm(path.join(unjudgeableDir, 'test_cases'), { recursive: true });
  await fs.promises.rename(path.join(acceptingDir, 'model_answers'), path.join(acceptingDir, 'model_answers.fails'));

  const result = runCheck(tempRoot);

  expect(result.stdout).toContain('- not judged: without_cases: scored by hand and without test cases');
  expect(result.stderr).toContain('✗ a_plus_b_file model_answers.fails/javascript: expected at least one failing');
  expect(result.stdout).toContain('0 passed, 1 failed, 1 not judged (1 runs, ');
});

test('check summarizes only the output that the judge expected', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const silentDir = path.join(tempRoot, 'silent');
  await fs.promises.mkdir(path.join(silentDir, 'model_answers', 'javascript'), { recursive: true });
  await fs.promises.mkdir(path.join(silentDir, 'test_cases'));
  await fs.promises.writeFile(path.join(silentDir, 'problem.md'), '---\nname: silent\n---\n\nText.\n');
  await fs.promises.writeFile(path.join(silentDir, 'model_answers', 'javascript', 'main.js'), '');
  await fs.promises.writeFile(path.join(silentDir, 'test_cases', '1.out'), 'silent expectation\n');
  const customDir = path.join(tempRoot, 'custom');
  await fs.promises.cp(silentDir, customDir, { recursive: true });
  await fs.promises.writeFile(path.join(customDir, 'test_cases', '1.out'), 'unused expectation\n');
  await fs.promises.writeFile(
    path.join(customDir, 'judge.ts'),
    `console.log('TEST_CASE_RESULT ' + JSON.stringify({ testCaseId: '1', decisionCode: 4000, stdout: 'custom output' }));\n`
  );
  const blockedDir = path.join(tempRoot, 'blocked');
  await fs.promises.cp(silentDir, blockedDir, { recursive: true });
  await fs.promises.writeFile(path.join(blockedDir, 'test_cases', '1.out'), 'unused expectation\n');
  await fs.promises.writeFile(
    path.join(blockedDir, 'problem.md'),
    '---\nname: blocked\nrequiredRegExpsInCode: [missing]\n---\n\nText.\n'
  );
  const summaryPath = path.join(tempRoot, 'summary.md');

  runCheck(tempRoot, [], { GITHUB_STEP_SUMMARY: summaryPath });

  const summary = await fs.promises.readFile(summaryPath, 'utf8');
  expect(summary).toContain('silent expectation');
  expect(summary).toContain('custom output');
  expect(summary).not.toContain('unused expectation');

  // GitHub drops a summary above 1 MiB, so the totals must survive any number of failures.
  for (let index = 0; index < 600; index++) {
    const invalidDir = path.join(tempRoot, `${'あ'.repeat(60)}${index}`);
    await fs.promises.mkdir(invalidDir);
    await fs.promises.writeFile(
      path.join(invalidDir, 'problem.md'),
      `---\nname: n\nagentChallenge:\n${Array.from({ length: 40 }, (_, key) => `  ${'い'.repeat(20)}${key}: 1\n`).join('')}---\n`
    );
  }
  const largeSummaryPath = path.join(tempRoot, 'large.md');
  runCheck(tempRoot, ['--only', 'あ'], { GITHUB_STEP_SUMMARY: largeSummaryPath });
  const largeSummary = await fs.promises.readFile(largeSummaryPath, 'utf8');
  expect(Buffer.byteLength(largeSummary)).toBeLessThan(1024 * 1024);
  expect(largeSummary).toContain('600 failed');
  expect(largeSummary).toMatch(/The log names \d+ more failures\.\n$/u);
});

test('check runs judges of the fixed port one after another', { timeout: 120_000 }, async () => {
  const tempRoot = await copyProblemToTempRoot();
  const helperDir = path.join(tempRoot, 'helper');
  await fs.promises.mkdir(helperDir);
  await fs.promises.writeFile(
    path.join(helperDir, 'index.ts'),
    `const server = Bun.serve({ port: 59_000, fetch: () => new Response() });
await Bun.sleep(1000);
await server.stop();
console.log('TEST_CASE_RESULT ' + JSON.stringify({ testCaseId: '1', decisionCode: 2000 }));
`
  );
  await fs.promises.mkdir(path.join(tempRoot, 'node_modules'));
  await fs.promises.symlink('../helper', path.join(tempRoot, 'node_modules', 'judge-helper'));
  await fs.promises.writeFile(path.join(tempRoot, 'a_plus_b_file', 'judge.ts'), "import 'judge-helper';\n");
  await fs.promises.cp(path.join(tempRoot, 'a_plus_b_file'), path.join(tempRoot, 'second'), { recursive: true });

  const result = runCheck(tempRoot, ['--concurrency', '2']);

  expect(result.stdout, result.stderr).toContain('2 passed, 0 failed');
});
