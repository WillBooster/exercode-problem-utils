import fs from 'node:fs/promises';
import path from 'node:path';

import { forEachConcurrently, getErrorMessage, hasErrorCode } from '@willbooster/shared-lib';

import { findDefaultStdioHarnessFiles } from '../helpers/defaultStdioHarness.js';
import { findFailingModelAnswerDirs, findModelAnswerDirs } from '../helpers/findModelAnswerDirs.js';
import { judgesWithoutTestCases, readProblemMarkdownFrontMatter } from '../helpers/readProblemMarkdownFrontMatter.js';
import { readTestCases } from '../helpers/readTestCases.js';
import { type HarnessProcessResult, runHarnessProcess } from '../helpers/runHarnessProcess.js';
import { copyProblemDirToTemporaryRoot, forciblyRemoveDirectory } from '../helpers/temporaryProblemDirCopy.js';
import { agentChallengeSchema } from '../learningMaterial/schemas.js';
import { DecisionCode } from '../types/decisionCode.js';
import { TEST_CASE_RESULT_PREFIX, testCaseResultSchema } from '../types/testCaseResult.js';
import { formatDefaultHarnessError, MISSING_TEST_CASES_ERROR } from './runSingleHarness.js';
import {
  filterChangedProblems,
  isEnvironmentChanged,
  type Problem,
  readChangedFilePaths,
  sampleProblems,
} from './selectProblems.js';

const RUN_TIMEOUT_MS = 600_000;
const MAX_RUN_OUTPUT_BYTES = 64 * 1024 * 1024;
const MAX_FAILURE_DETAIL_LENGTH = 1000;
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
  environmentPath?: string[];
  sample?: boolean;
  shard?: Shard;
}

export interface Shard {
  /** From 1 to `count`. */
  index: number;
  count: number;
}

interface CheckRun {
  problemDir: string;
  answerDir: string;
  /** Whether all test cases must be accepted (`model_answers`) or at least one must fail (`model_answers.fails`). */
  expectation: 'accepted' | 'rejected';
  usesFixedPort: boolean;
}

/**
 * Judge all model answers of all problems (directories containing `problem.md` or
 * `<id>.problem.md`) under a root directory: `model_answers/*` must be fully accepted and
 * `model_answers.fails/*` must fail at least one test case. A problem that cannot be judged is
 * listed as not judged and never counts as passed.
 */
export async function checkAllProblems(options: CheckOptions): Promise<number> {
  const rootDir = path.resolve(options.rootDir);
  const allProblemDirs = await findProblemDirs(rootDir);
  const allProblems = allProblemDirs.map((dir): Problem => ({
    dir,
    // Normalize to forward slashes so --only / --skip substrings like courses/foo match on Windows.
    relativeDir: (path.relative(rootDir, dir) || '.').replaceAll(path.sep, '/'),
  }));
  if (allProblems.length === 0) {
    console.error(`No problem directories (containing problem.md or <id>.problem.md) found under ${rootDir}.`);
    return 1;
  }

  const notJudged: string[] = [];
  const problems = await selectProblems(rootDir, allProblems, options, notJudged);
  if (problems.length === 0 && options.changedSince === undefined && !options.shard) {
    console.error(`All ${allProblems.length} problem directories under ${rootDir} were excluded by --only/--skip.`);
    return 1;
  }

  const failures: string[] = [];
  const runs: CheckRun[] = [];
  for (const { dir, relativeDir } of problems) {
    const plan = await planProblemCheck(dir);
    if (plan.type === 'notJudged') {
      notJudged.push(`${relativeDir}: ${plan.reason}`);
    } else if (plan.type === 'failure') {
      failures.push(`${relativeDir}: ${plan.message}`);
    } else {
      runs.push(...plan.runs);
    }
  }
  for (const failure of failures) console.error(`✗ ${failure}`);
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
    const failureDetail = await executeCheckRun(run, cliEntryPath);
    if (failureDetail === undefined) {
      passedCount++;
      console.info(`✓ ${label} (${formatSeconds(runStartedAt)})`);
    } else {
      failures.push(`${label}: ${failureDetail}`);
      console.error(`✗ ${label}: ${failureDetail}`);
    }
  };
  const fixedPortRuns = runs.filter((run) => run.usesFixedPort);
  const otherRuns = runs.filter((run) => !run.usesFixedPort);
  const fixedPortLaneCount = options.concurrency > 1 && fixedPortRuns.length > 0 ? 1 : 0;
  await Promise.all([
    forEachConcurrently(fixedPortLaneCount === 0 ? runs : otherRuns, options.concurrency - fixedPortLaneCount, execute),
    forEachConcurrently(fixedPortLaneCount === 0 ? [] : fixedPortRuns, 1, execute),
  ]);

  console.info(
    `\n${passedCount} passed, ${failures.length} failed, ${notJudged.length} not judged (${runs.length} runs, ${problems.length} problems, ${formatSeconds(startedAt)})`
  );
  return failures.length === 0 ? 0 : 1;
}

/** Apply the options that narrow the check, adding every affected problem that --skip leaves out to `notJudged`. */
async function selectProblems(
  rootDir: string,
  allProblems: readonly Problem[],
  options: CheckOptions,
  notJudged: string[]
): Promise<Problem[]> {
  const isSkipped = ({ relativeDir }: Problem): boolean =>
    options.skip?.some((substring) => relativeDir.includes(substring)) ?? false;
  const candidates = allProblems.filter(
    ({ relativeDir }) => !options.only || options.only.some((substring) => relativeDir.includes(substring))
  );

  let selected = candidates;
  if (options.changedSince !== undefined || options.sample) {
    const changedFilePaths =
      options.changedSince === undefined ? [] : readChangedFilePaths(rootDir, options.changedSince);
    const changed = filterChangedProblems(rootDir, candidates, changedFilePaths);
    const needsSample = options.sample || isEnvironmentChanged(changedFilePaths, options.environmentPath);
    const sample = needsSample
      ? await sampleJudgeableProblems(candidates.filter((problem) => !isSkipped(problem)))
      : [];
    console.info(`Selected ${changed.length} changed problems and a sample of ${sample.length} problems.`);
    const affected = new Set([...changed, ...sample]);
    selected = candidates.filter((problem) => affected.has(problem));
  }

  const { shard } = options;
  if (shard) selected = selected.filter((_, index) => index % shard.count === shard.index - 1);
  for (const problem of selected.filter(isSkipped)) notJudged.push(`${problem.relativeDir}: excluded by --skip`);
  return selected.filter((problem) => !isSkipped(problem));
}

/** Problems that fail before they are judged stay in, since an update of the runtimes or packages can cause that. */
async function sampleJudgeableProblems(problems: readonly Problem[]): Promise<Problem[]> {
  const judgeable = [];
  for (const problem of problems) {
    const plan = await planProblemCheck(problem.dir);
    if (plan.type !== 'notJudged') judgeable.push(problem);
  }
  return sampleProblems(judgeable);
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

  const modelAnswerDirs = await findModelAnswerDirs(problemDir);
  if (modelAnswerDirs.length === 0) {
    if ('frontMatter' in frontMatterResult && frontMatterResult.frontMatter.isManualScoringRequired) {
      return { type: 'notJudged', reason: 'scored by hand and without a model answer' };
    }
    return { type: 'failure', message: 'no model answers found under model_answers/' };
  }

  // Without test cases, stdioJudgePreset prints a single accepted sentinel result, so a standard
  // problem with an empty or missing test_cases/ would otherwise pass without being judged —
  // unless static-analysis rules or manual scoring make the problem judgeable without them.
  const judgeSource = await readFileIfExists(path.join(problemDir, 'judge.ts'));
  if (judgeSource === undefined) {
    const testCases = await readTestCases(path.join(problemDir, 'test_cases'));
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
    }
  }

  const failingModelAnswerDirs = await findFailingModelAnswerDirs(problemDir);
  const usesFixedPort = FIXED_PORT_MARKERS.some((marker) => judgeSource?.includes(marker));
  return {
    type: 'runs',
    runs: [
      ...modelAnswerDirs.map((answerDir): CheckRun => ({
        problemDir,
        answerDir,
        expectation: 'accepted',
        usesFixedPort,
      })),
      ...failingModelAnswerDirs.map((answerDir): CheckRun => ({
        problemDir,
        answerDir,
        expectation: 'rejected',
        usesFixedPort,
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
 * Run one answer directory through the problem's harness and return a failure detail, if any.
 * The problem directory is copied to a temporary location first so that judging (e.g. build
 * artifacts in answer directories) never modifies the checked repository.
 */
async function executeCheckRun(run: CheckRun, cliEntryPath: string): Promise<string | undefined> {
  let tempRoot: string;
  let copiedProblemDir: string;
  try {
    ({ tempRoot, copiedProblemDir } = await copyProblemDirToTemporaryRoot(run.problemDir));
  } catch (error) {
    return truncate(`failed to copy the problem directory to a temporary location: ${getErrorMessage(error)}`);
  }

  let harnessFailureDetail;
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
    harnessFailureDetail = summarizeHarnessFailure(run, result);
  } catch (error) {
    harnessFailureDetail = truncate(`harness execution failed: ${getErrorMessage(error)}`);
  } finally {
    removedTempRoot = await forciblyRemoveDirectory(tempRoot);
  }
  if (removedTempRoot) return harnessFailureDetail;
  const removalFailureDetail = `failed to remove the temporary copy at ${tempRoot} (judged code may have left permission-locked files)`;
  return harnessFailureDetail === undefined
    ? removalFailureDetail
    : truncate(`${harnessFailureDetail}; ${removalFailureDetail}`);
}

/** Return why the harness run failed the check, or `undefined` when it passed. */
function summarizeHarnessFailure(run: CheckRun, result: HarnessProcessResult): string | undefined {
  const { stdout, stderr } = result;
  if (result.failureReason !== undefined) return truncate(result.failureReason);
  if (result.exitCode !== 0) {
    return truncate(`harness exited with ${result.exitCode ?? 'a signal'}${stderr.trim() ? `: ${stderr.trim()}` : ''}`);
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
    if (!parsedResult?.success) return truncate(`malformed test case result line: ${line}`);
    testCaseResults.push(parsedResult.data);
  }
  if (testCaseResults.length === 0) return 'no test case results were printed';

  if (run.expectation === 'accepted') {
    const rejectedResult = testCaseResults.find((result) => result.decisionCode !== DecisionCode.ACCEPTED);
    if (rejectedResult) {
      return truncate(
        `${decisionCodeNames.get(rejectedResult.decisionCode) ?? rejectedResult.decisionCode} on test case ${rejectedResult.testCaseId}${rejectedResult.stderr?.trim() ? `: ${rejectedResult.stderr.trim()}` : ''}`
      );
    }
    return undefined;
  }
  return testCaseResults.every((result) => result.decisionCode === DecisionCode.ACCEPTED)
    ? 'expected at least one failing test case, but all test cases were accepted'
    : undefined;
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
  if (entries.some((entry) => entry.isFile() && (entry.name === 'problem.md' || entry.name.endsWith('.problem.md')))) {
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
