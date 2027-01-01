import fs from 'node:fs/promises';
import path from 'node:path';

import {
  createConcurrencyLimiter,
  forEachConcurrently,
  getErrorMessage,
  hasErrorCode,
  quoteForShell,
  toCodeBlock,
} from '@willbooster/shared-lib';

import { findDefaultStdioHarnessFiles } from '../helpers/defaultStdioHarness.js';
import { findFailingModelAnswerDirs, findModelAnswerDirs } from '../helpers/findModelAnswerDirs.js';
import {
  hasStaticAnalysisRules,
  judgesWithoutTestCases,
  readProblemMarkdownFrontMatter,
} from '../helpers/readProblemMarkdownFrontMatter.js';
import { readTestCases } from '../helpers/readTestCases.js';
import { type HarnessProcessResult, runHarnessProcess } from '../helpers/runHarnessProcess.js';
import { copyProblemDirToTemporaryRoot, forciblyRemoveDirectory } from '../helpers/temporaryProblemDirCopy.js';
import { agentChallengeSchema } from '../learningMaterial/schemas.js';
import { DecisionCode } from '../types/decisionCode.js';
import { TEST_CASE_RESULT_PREFIX, type TestCaseResult, testCaseResultSchema } from '../types/testCaseResult.js';
import { formatDefaultHarnessError, MISSING_TEST_CASES_ERROR } from './runSingleHarness.js';
import {
  filterChangedProblems,
  isEnvironmentChanged,
  isProblemMarkdown,
  type PlannedRun,
  type Problem,
  readChangedFilePaths,
  readImportSpecifiers,
  sampleProblems,
  wasDirectoryDeleted,
} from './selectProblems.js';

const RUN_TIMEOUT_MS = 600_000;
const MAX_RUN_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_FAILURE_DETAIL_LENGTH = 1000;
/** GitHub drops the whole summary of a step above 1 MiB. The rest is left for other commands of the step. */
const MAX_STEP_SUMMARY_BYTES = 900_000;
/** What a judge.ts contains when it starts a server on the port that the Tomcat and Spring Boot presets share. */
const FIXED_PORT_MARKERS = ['problem-utils/presets/tomcat', 'problem-utils/presets/springBoot', '59000', '59_000'];

// DecisionCode is a plain const object (not a TypeScript enum), so it has no reverse mapping.
const decisionCodeNames = new Map<number, string>(Object.entries(DecisionCode).map(([name, code]) => [code, name]));

interface CheckOptions {
  rootDir: string;
  concurrency: number;
  only?: string[];
  skip?: string[];
  changedSince?: string;
  sample?: boolean;
  shard?: Shard;
}

export interface Shard {
  /** From 1 to `count`. */
  index: number;
  count: number;
}

interface CheckRun extends PlannedRun {
  problemDir: string;
  usesFixedPort: boolean;
}

interface CheckFailure {
  /** The problem, followed by the answer when one was judged. */
  label: string;
  message: string;
  run?: CheckRun;
  outputs?: { expected?: string; actual: string };
}

/**
 * Judge all model answers of all problems (directories containing `problem.md` or
 * `<id>.problem.md`) under a root directory: `model_answers/*` must be fully accepted and
 * `model_answers.fails/*` must fail at least one test case. A problem that cannot be judged is
 * listed as not judged and never counts as passed.
 */
export async function checkAllProblems(options: CheckOptions): Promise<number> {
  const rootDir = path.resolve(options.rootDir);
  const isDeleted = options.changedSince !== undefined && wasDirectoryDeleted(rootDir, options.changedSince);
  const allProblemDirs = isDeleted ? [] : await findProblemDirs(rootDir);
  const allProblems = allProblemDirs.map((dir): Problem => ({
    dir,
    // Normalize to forward slashes so --only / --skip substrings like courses/foo match on Windows.
    relativeDir: (path.relative(rootDir, dir) || '.').replaceAll(path.sep, '/'),
  }));
  // A commit may delete the last problem.
  if (allProblems.length === 0 && options.changedSince === undefined) {
    console.error(`No problem directories (containing problem.md or <id>.problem.md) found under ${rootDir}.`);
    return 1;
  }

  const isIncluded = ({ relativeDir }: Problem): boolean =>
    options.only?.some((substring) => relativeDir.includes(substring)) ?? true;
  if (allProblems.length > 0 && !allProblems.some(isIncluded)) {
    console.error(`--only matches none of the ${allProblems.length} problem directories under ${rootDir}.`);
    return 1;
  }

  const notJudged: string[] = [];
  const problems = await selectProblems(rootDir, allProblems.filter(isIncluded), options, notJudged);

  const failures: CheckFailure[] = [];
  const runs: CheckRun[] = [];
  for (const { dir, relativeDir } of problems) {
    const plan = await planProblemCheck(dir);
    if (plan.type === 'notJudged') {
      notJudged.push(`${relativeDir}: ${plan.reason}`);
    } else if (plan.type === 'failure') {
      failures.push({ label: relativeDir, message: plan.message });
    } else {
      runs.push(...plan.runs);
    }
  }
  for (const { label, message } of failures) console.error(`✗ ${label}: ${message}`);
  for (const line of notJudged) console.info(`- not judged: ${line}`);
  // Lets a workflow show these problems apart from the passing ones, which the exit code cannot tell.
  if (process.env.GITHUB_OUTPUT)
    await fs.appendFile(process.env.GITHUB_OUTPUT, `not-judged-count=${notJudged.length}\n`);

  const cliEntryPath = path.resolve(process.argv[1] ?? '');
  let passedCount = 0;
  const startedAt = performance.now();
  const execute = async (run: CheckRun): Promise<void> => {
    const label = `${path.relative(rootDir, run.problemDir).replaceAll(path.sep, '/') || '.'} ${path.relative(run.problemDir, run.answerDir).replaceAll(path.sep, '/')}`;
    const runStartedAt = performance.now();
    const failure = await executeCheckRun(run, cliEntryPath);
    if (failure === undefined) {
      passedCount++;
      console.info(`✓ ${label} (${formatSeconds(runStartedAt)})`);
    } else {
      failures.push({ label, run, ...failure });
      console.error(`✗ ${label}: ${failure.message}`);
    }
  };
  const fixedPortRuns = runs.filter((run) => run.usesFixedPort);
  const otherRuns = runs.filter((run) => !run.usesFixedPort);
  const limit = createConcurrencyLimiter(options.concurrency);
  await Promise.all([
    forEachConcurrently(fixedPortRuns, 1, (run) => limit(() => execute(run))),
    forEachConcurrently(otherRuns, options.concurrency, (run) => limit(() => execute(run))),
  ]);

  const totals = `${passedCount} passed, ${failures.length} failed, ${notJudged.length} not judged (${runs.length} runs, ${problems.length} problems, ${formatSeconds(startedAt)})`;
  console.info(`\n${totals}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, formatStepSummary(totals, failures, notJudged));
  }
  return failures.length === 0 ? 0 : 1;
}

/** Tell the author of a problem in Markdown what failed and how to repeat it. */
function formatStepSummary(totals: string, failures: readonly CheckFailure[], notJudged: readonly string[]): string {
  let summary = `## Judged problems\n\n${totals}\n\n`;
  if (notJudged.length > 0) summary += `### Not judged\n\n${notJudged.map((line) => `- ${line}`).join('\n')}\n\n`;
  for (const [index, failure] of failures.entries()) {
    const section = formatFailure(failure);
    if (Buffer.byteLength(summary + section) > MAX_STEP_SUMMARY_BYTES) {
      return `${summary}The log names ${failures.length - index} more failures.\n`;
    }
    summary += section;
  }
  return summary;
}

function formatFailure({ label, message, run, outputs }: CheckFailure): string {
  const sections = [`### ✗ ${label}`];
  if (run) {
    const expectation =
      run.expectation === 'accepted' ? 'every test case is accepted' : 'at least one test case is rejected';
    sections.push(`Expected: ${expectation}. Actual:`);
  }
  sections.push(toCodeBlock(message));
  if (outputs?.expected !== undefined) sections.push('Expected output:', toCodeBlock(outputs.expected));
  if (outputs) sections.push('Actual output:', toCodeBlock(outputs.actual));
  if (run) {
    // Without the prefix, the shell reads a leading dash as an option and looks other names up in CDPATH.
    const problemDir = `./${path.relative(process.cwd(), run.problemDir)}`;
    // `exercode-problem judge` would judge in the original directory, where files outside the problem exist.
    sections.push('Repeat it locally:', toCodeBlock(`(cd ${quoteForShell(problemDir)} && bun x exercode-problem)`));
  }
  return `${sections.join('\n\n')}\n\n`;
}

/** Apply the options that narrow the check, adding every affected problem that --skip leaves out to `notJudged`. */
async function selectProblems(
  rootDir: string,
  candidates: readonly Problem[],
  options: CheckOptions,
  notJudged: string[]
): Promise<Problem[]> {
  const isSkipped = ({ relativeDir }: Problem): boolean =>
    options.skip?.some((substring) => relativeDir.includes(substring)) ?? false;

  let selected = candidates;
  if (options.changedSince !== undefined || options.sample) {
    const changedFilePaths =
      options.changedSince === undefined ? [] : readChangedFilePaths(rootDir, options.changedSince);
    // --sample alone also works outside a Git working tree.
    const changed = changedFilePaths.length === 0 ? [] : filterChangedProblems(rootDir, candidates, changedFilePaths);
    const needsSample =
      options.sample || (changedFilePaths.length > 0 && isEnvironmentChanged(rootDir, changedFilePaths));
    let sample = needsSample ? await sampleJudgeableProblems(candidates.filter((problem) => !isSkipped(problem))) : [];
    console.info(`Selected ${changed.length} changed problems and a sample of ${sample.length} problems.`);
    // An explicit sample also names what it cannot represent, which an update of the environment does not affect.
    if (options.sample) sample = sample.length > 0 ? [...sample, ...candidates.filter(isSkipped)] : [...candidates];
    const affected = new Set([...changed, ...sample]);
    selected = candidates.filter((problem) => affected.has(problem));
  }

  const { shard } = options;
  if (shard) selected = selected.filter((_, index) => index % shard.count === shard.index - 1);
  for (const problem of selected.filter(isSkipped)) notJudged.push(`${problem.relativeDir}: excluded by --skip`);
  return selected.filter((problem) => !isSkipped(problem));
}

async function sampleJudgeableProblems(problems: readonly Problem[]): Promise<Problem[]> {
  const plannedProblems = [];
  for (const problem of problems) {
    const plan = await planProblemCheck(problem.dir);
    if (plan.type !== 'notJudged') plannedProblems.push({ problem, runs: plan.type === 'runs' ? plan.runs : [] });
  }
  return sampleProblems(plannedProblems);
}

type ProblemCheckPlan =
  | { type: 'notJudged'; reason: string }
  | { type: 'failure'; message: string }
  | { type: 'runs'; runs: CheckRun[] };

async function planProblemCheck(problemDir: string): Promise<ProblemCheckPlan> {
  // As before agent challenges existed, a front matter that fails to parse fails the problem only
  // when the test-case check below needs the front matter.
  const frontMatterResult = await readProblemMarkdownFrontMatter(problemDir).then(
    (frontMatter) => ({ frontMatter }),
    (error: unknown) => ({ error })
  );
  if ('frontMatter' in frontMatterResult && frontMatterResult.frontMatter.agentChallenge !== undefined) {
    return planAgentChallengeCheck(problemDir, frontMatterResult.frontMatter.agentChallenge);
  }

  const defaultHarnessFileNames = await findDefaultStdioHarnessFiles(problemDir);
  if (defaultHarnessFileNames.length > 0) {
    return { type: 'failure', message: formatDefaultHarnessError(defaultHarnessFileNames) };
  }

  const isManual = 'frontMatter' in frontMatterResult && frontMatterResult.frontMatter.isManualScoringRequired;
  const modelAnswerDirs = await findModelAnswerDirs(problemDir);
  const failingModelAnswerDirs = await findFailingModelAnswerDirs(problemDir);
  if (isManual && modelAnswerDirs.length === 0 && failingModelAnswerDirs.length === 0) {
    return { type: 'notJudged', reason: 'scored by hand and without a model answer' };
  }
  if (!isManual && modelAnswerDirs.length === 0) {
    return { type: 'failure', message: 'no model answers found under model_answers/' };
  }

  // Without test cases, stdioJudgePreset prints a single accepted sentinel result, so a standard
  // problem with an empty or missing test_cases/ would otherwise pass without being judged —
  // unless static-analysis rules or manual scoring make the problem judgeable without them.
  let judge: PlannedRun['judge'] = 'judge.ts';
  const judgeSource = await readFileIfExists(path.join(problemDir, 'judge.ts'));
  if (judgeSource === undefined) {
    const testCases = await readTestCases(path.join(problemDir, 'test_cases'));
    judge = testCases.length > 0 ? 'default' : 'code rules';
    if (testCases.length === 0) {
      if ('error' in frontMatterResult) {
        return {
          type: 'failure',
          message: `failed to read the problem markdown front matter: ${getErrorMessage(frontMatterResult.error)}`,
        };
      }
      if (!judgesWithoutTestCases(frontMatterResult.frontMatter)) {
        return { type: 'failure', message: MISSING_TEST_CASES_ERROR };
      }
      if (!hasStaticAnalysisRules(frontMatterResult.frontMatter)) {
        return { type: 'notJudged', reason: 'scored by hand and without test cases or code rules' };
      }
    }
  }

  const usesFixedPort = judgeSource !== undefined && (await mayUseFixedPort(problemDir, judgeSource));
  return {
    type: 'runs',
    runs: [
      ...modelAnswerDirs.map((answerDir): CheckRun => ({
        problemDir,
        answerDir,
        expectation: 'accepted',
        usesFixedPort,
        judge,
      })),
      ...failingModelAnswerDirs.map((answerDir): CheckRun => ({
        problemDir,
        answerDir,
        expectation: 'rejected',
        usesFixedPort,
        judge,
      })),
    ],
  };
}

/** Skips a valid agent challenge and fails an invalid one instead of judging it as a stdio problem. */
async function planAgentChallengeCheck(problemDir: string, agentChallenge: unknown): Promise<ProblemCheckPlan> {
  const parsed = agentChallengeSchema.safeParse(agentChallenge);
  if (parsed.success) {
    const explanationDirents = await fs
      .readdir(path.join(problemDir, 'model_answers', 'explanation'), { recursive: true, withFileTypes: true })
      .catch(() => []);
    return explanationDirents.some((dirent) => dirent.isFile() && dirent.name.endsWith('.md'))
      ? { type: 'notJudged', reason: 'an agent challenge, which has no harness' }
      : { type: 'failure', message: 'no explanation found under model_answers/explanation/' };
  }
  const issues = parsed.error.issues.map((issue) => `${['agentChallenge', ...issue.path].join('.')}: ${issue.message}`);
  return { type: 'failure', message: `invalid agentChallenge (see validate-problem): ${issues.join('; ')}` };
}

/**
 * Any code that the judge takes from elsewhere counts as a server: finding out what it does would need to follow every
 * way to load or start it, whereas a needless match only costs time.
 */
async function mayUseFixedPort(problemDir: string, judgeSource: string): Promise<boolean> {
  if (FIXED_PORT_MARKERS.some((marker) => judgeSource.includes(marker))) return true;

  const specifiers = await readImportSpecifiers(path.join(problemDir, 'judge.ts'));
  if (specifiers.some((specifier) => !/^(?:node:|@exercode\/problem-utils)/u.test(specifier))) return true;

  for await (const filePath of new Bun.Glob('**/*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}').scan(problemDir)) {
    const isJudgeCode = !/^(?:model_answers[^/\\]*|node_modules|templates|test_cases)[/\\]/u.test(filePath);
    if (isJudgeCode && filePath !== 'judge.ts' && filePath !== 'debug.ts') return true;
  }
  return false;
}

/**
 * Run one answer directory through the problem's harness and return a failure detail, if any.
 * The problem directory is copied to a temporary location first so that judging (e.g. build
 * artifacts in answer directories) never modifies the checked repository.
 */
async function executeCheckRun(
  run: CheckRun,
  cliEntryPath: string
): Promise<Pick<CheckFailure, 'message' | 'outputs'> | undefined> {
  let tempRoot: string;
  let copiedProblemDir: string;
  try {
    ({ tempRoot, copiedProblemDir } = await copyProblemDirToTemporaryRoot(run.problemDir));
  } catch (error) {
    return {
      message: truncate(`failed to copy the problem directory to a temporary location: ${getErrorMessage(error)}`),
    };
  }

  let failure: Pick<CheckFailure, 'message' | 'outputs'> | undefined;
  let removedTempRoot;
  try {
    const result = await runHarnessProcess(
      ['run', cliEntryPath, 'judge', path.relative(run.problemDir, run.answerDir)],
      {
        cwd: copiedProblemDir,
        env: process.env,
        timeoutMs: RUN_TIMEOUT_MS,
        maxOutputBytes: MAX_RUN_OUTPUT_BYTES,
        tempRoot,
      }
    );
    failure = await summarizeHarnessFailure(run, result);
  } catch (error) {
    failure = { message: truncate(`harness execution failed: ${getErrorMessage(error)}`) };
  } finally {
    removedTempRoot = await forciblyRemoveDirectory(tempRoot);
  }
  if (removedTempRoot) return failure;
  const removalFailureDetail = `failed to remove the temporary copy at ${tempRoot} (judged code may have left permission-locked files)`;
  return failure === undefined
    ? { message: removalFailureDetail }
    : { ...failure, message: truncate(`${failure.message}; ${removalFailureDetail}`) };
}

/** Return why the harness run failed the check, or `undefined` when it passed. */
async function summarizeHarnessFailure(
  run: CheckRun,
  result: HarnessProcessResult
): Promise<Pick<CheckFailure, 'message' | 'outputs'> | undefined> {
  const { stdout, stderr } = result;
  if (result.failureReason !== undefined) return { message: truncate(result.failureReason) };
  if (result.exitCode !== 0) {
    return {
      message: truncate(
        `harness exited with ${result.exitCode ?? 'a signal'}${stderr.trim() ? `: ${stderr.trim()}` : ''}`
      ),
    };
  }

  const resultLines = stdout.split(/\r?\n/).filter((line) => line.startsWith(TEST_CASE_RESULT_PREFIX));
  const testCaseResults = [];
  for (const line of resultLines) {
    let parsedResult;
    try {
      parsedResult = testCaseResultSchema.safeParse(JSON.parse(line.slice(TEST_CASE_RESULT_PREFIX.length)));
    } catch {
      parsedResult = undefined;
    }
    if (!parsedResult?.success) return { message: truncate(`malformed test case result line: ${line}`) };
    testCaseResults.push(parsedResult.data);
  }
  if (testCaseResults.length === 0) return { message: 'no test case results were printed' };

  if (run.expectation === 'accepted') {
    const rejectedResult = testCaseResults.find((result) => result.decisionCode !== DecisionCode.ACCEPTED);
    return rejectedResult && describeRejection(run, rejectedResult);
  }
  return testCaseResults.every((result) => result.decisionCode === DecisionCode.ACCEPTED)
    ? { message: 'expected at least one failing test case, but all test cases were accepted' }
    : undefined;
}

async function describeRejection(
  { problemDir, judge }: CheckRun,
  result: TestCaseResult
): Promise<Pick<CheckFailure, 'message' | 'outputs'>> {
  const { decisionCode, exitStatus, feedbackMarkdown, stderr, stdout, testCaseId } = result;
  const verdict = `${decisionCodeNames.get(decisionCode) ?? decisionCode} on test case ${testCaseId}`;
  const details = [feedbackMarkdown, stderr].map((text) => text?.trim()).filter(Boolean);
  const message = truncate([verdict, details.join('\n')].filter(Boolean).join(': '));

  // A custom judge may expect something else than the files in test_cases/, and the default one compares no output of an
  // answer that it did not run.
  const isOutputCompared =
    judge === 'default' && decisionCode === DecisionCode.WRONG_ANSWER && exitStatus !== undefined;
  const testCases = isOutputCompared ? await readTestCases(path.join(problemDir, 'test_cases')) : [];
  const expected = testCases.find((testCase) => testCase.id === testCaseId)?.output;
  if (expected === undefined)
    return stdout === undefined ? { message } : { message, outputs: { actual: truncate(stdout) } };
  return { message, outputs: { expected: truncate(expected), actual: truncate(stdout ?? '') } };
}

/** Find directories containing `problem.md` or `<id>.problem.md`, without descending into found problems. */
async function findProblemDirs(rootDir: string): Promise<string[]> {
  const problemDirs: string[] = [];
  await visitDirectory(rootDir, problemDirs);
  return problemDirs.toSorted();
}

async function visitDirectory(dir: string, problemDirs: string[]): Promise<void> {
  // Traversal errors (e.g. an unreadable subtree) must fail the check: skipping them silently
  // could report a green result while covering only part of the repository.
  const entries = await fs.readdir(dir, { withFileTypes: true });
  if (entries.some((entry) => entry.isFile() && isProblemMarkdown(entry.name))) {
    problemDirs.push(dir);
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    await visitDirectory(path.join(dir, entry.name), problemDirs);
  }
}

async function readFileIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return undefined;
    throw error;
  }
}

function formatSeconds(startedAt: number): string {
  return `${((performance.now() - startedAt) / 1000).toFixed(1)} s`;
}

function truncate(text: string): string {
  return text.length <= MAX_FAILURE_DETAIL_LENGTH ? text : `${text.slice(0, MAX_FAILURE_DETAIL_LENGTH)}...`;
}
