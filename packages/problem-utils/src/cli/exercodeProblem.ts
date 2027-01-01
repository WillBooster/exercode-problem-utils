import { type Args, defineCommand, type Positionals, runCli } from '@willbooster/args';

import { checkAllProblems, type Shard } from './checkAllProblems.js';
import { runSingleHarness } from './runSingleHarness.js';
import { validateContest, validateCourse, validateProblems } from './validateLearningMaterial.js';

const harnessPositionals = {
  answerDir: { type: 'string', required: true, description: 'Answer directory, relative to the problem directory' },
  paramsJson: { type: 'string', description: 'JSON object of parameters, e.g. \'{ "stdin": "1 2" }\'' },
  harnessArgs: { type: 'string', variadic: true, description: 'Further arguments, which only a custom harness reads' },
} as const satisfies Positionals;

const judgeAll = defineCommand({
  name: 'judge-all',
  description: 'Judge all model answers of all problems under a root directory',
  options: {
    only: {
      type: 'string',
      multiple: true,
      placeholder: 'substring',
      description: 'Judge only the problems whose path contains one of the substrings',
    },
    skip: {
      type: 'string',
      multiple: true,
      placeholder: 'substring',
      description: 'Leave out the problems whose path contains one of the substrings',
    },
    changedSince: {
      type: 'string',
      placeholder: 'commit',
      parse: parseCommit,
      description:
        'Judge only the problems changed since the commit, plus a sample when the runtimes or packages changed',
    },
    environmentPath: {
      type: 'string',
      multiple: true,
      placeholder: 'glob',
      description: 'Treat a change to these files, from the repository root, like a change of the runtimes',
    },
    sample: {
      type: 'boolean',
      description: 'Judge few problems that cover every answer file type, build tool and judge package',
    },
    shard: {
      type: 'string',
      placeholder: 'i/n',
      parse: parseShard,
      description: 'Judge only the i-th of n equal parts of the problems',
    },
    concurrency: {
      type: 'string',
      placeholder: 'n',
      // Serial by default: judging decides TIME_LIMIT_EXCEEDED from wall-clock time, so parallel
      // runs on a small CI runner could fail timing-sensitive problems non-deterministically.
      default: 1,
      parse: parsePositiveInteger,
      description: 'Number of answers to judge at the same time',
    },
  },
  positionals: { rootDir: { type: 'string', default: '.', description: 'Root directory' } },
  run: (args) => setExitCode(checkAllProblems(args)),
});

const judge = defineCommand({
  name: 'judge',
  description: 'Judge one answer directory of the problem in the current directory',
  optionsFirst: true,
  positionals: harnessPositionals,
  run: (args) => runHarness('judge', args),
});

const debug = defineCommand({
  name: 'debug',
  description: 'Debug one answer directory of the problem in the current directory',
  optionsFirst: true,
  positionals: harnessPositionals,
  run: (args) => runHarness('debug', args),
});

const problemsDir = {
  type: 'string',
  placeholder: 'dir',
  description: 'Directory of the referenced problems',
} as const;

const validateProblem = defineCommand({
  name: 'validate-problem',
  description: 'Validate problem directories without running any program',
  positionals: {
    problemDirs: { type: 'string', required: true, variadic: true, description: 'Problem directories' },
  },
  run: (args) => setExitCode(validateProblems(args.problemDirs)),
});

const validateCourseCommand = defineCommand({
  name: 'validate-course',
  description: 'Validate a course directory (course.yaml and lecture materials)',
  options: { problemsDir },
  positionals: { courseDir: { type: 'string', required: true, description: 'Course directory' } },
  run: (args) => setExitCode(validateCourse(args.courseDir, args.problemsDir)),
});

const validateContestCommand = defineCommand({
  name: 'validate-contest',
  description: 'Validate a contest (*.contest.yaml) file',
  options: { problemsDir },
  positionals: { contestYamlPath: { type: 'string', required: true, description: 'Contest file' } },
  run: (args) => setExitCode(validateContest(args.contestYamlPath, args.problemsDir)),
});

try {
  await runCli({
    name: 'exercode-problem',
    commands: [judgeAll, judge, debug, validateProblem, validateCourseCommand, validateContestCommand],
    defaultCommand: 'judge-all',
    epilogue: `Examples:
  exercode-problem courses --only a_plus --skip gui_
  exercode-problem judge model_answers/python
  exercode-problem debug model_answers/python '{ "stdin": "1 2" }'`,
  });
} catch (error) {
  // Print the whole error: harness failures need their stack and `cause`, not just the message.
  console.error(error);
  process.exitCode = 1;
}

async function runHarness(
  kind: 'judge' | 'debug',
  { answerDir, paramsJson, harnessArgs }: Args<Record<never, never>, typeof harnessPositionals>
): Promise<void> {
  // Harness scripts and presets read the answer directory and params from fixed positions in `process.argv`.
  process.argv.splice(2, Infinity, answerDir, ...(paramsJson === undefined ? [] : [paramsJson]), ...harnessArgs);
  await setExitCode(runSingleHarness(kind));
}

async function setExitCode(exitCode: Promise<number>): Promise<void> {
  process.exitCode = await exitCode;
}

function parseCommit(value: string): string {
  // Git reads an empty commit as HEAD, which would report a missing base as an unchanged course.
  if (!value.trim()) throw new Error('Expected a commit.');
  return value;
}

function parseShard(value: string): Shard {
  const [index, count, ...rest] = value.split('/').map(parsePositiveInteger);
  if (index === undefined || count === undefined || rest.length > 0 || index > count) {
    throw new Error('Expected i/n with 1 <= i <= n.');
  }
  return { index, count };
}

function parsePositiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error('Expected a positive integer.');
  return parsed;
}
