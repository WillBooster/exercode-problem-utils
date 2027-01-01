import child_process from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import { hasErrorCode } from '@willbooster/shared-lib';

import { findEntryPointFile } from '../helpers/findEntryPointFile.js';
import { findModelAnswerDirs } from '../helpers/findModelAnswerDirs.js';

/**
 * Files at the repository root that decide which runtimes and packages every problem is judged with. A problem reads no
 * other file outside its own directory, because only a copy of that directory is judged.
 */
const ENVIRONMENT_PATH_GLOBS = [
  '.github/workflows/**',
  '.python-version',
  '.tool-versions',
  'bun.lock',
  'bun.lockb',
  'bunfig.toml',
  'mise.toml',
  'package-lock.json',
  'package.json',
  'patches/**',
  'pnpm-lock.yaml',
  'pyproject.toml',
  'uv.lock',
  'yarn.lock',
];

const BUILD_MANIFEST_FILE_NAMES = new Set([
  'Gemfile',
  'build.gradle',
  'build.gradle.kts',
  'package.json',
  'pom.xml',
  'pyproject.toml',
  'requirements.txt',
]);

export interface Problem {
  dir: string;
  /** Path from the root directory of the check, with forward slashes. */
  relativeDir: string;
}

/**
 * Find the files changed between `baseCommit` and HEAD, as paths from the repository root. Throws when Git cannot tell,
 * e.g. in a shallow clone without the base: no narrower set of problems would be safe to judge then.
 */
export function readChangedFilePaths(rootDir: string, baseCommit: string): string[] {
  // --no-renames reports both the old and the new path of a moved file. --no-relative overrides the user's diff.relative.
  return runGit(rootDir, ['diff', '--name-only', '--no-renames', '--no-relative', '-z', `${baseCommit}...HEAD`, '--'])
    .split('\0')
    .filter(Boolean);
}

/** A moved or deleted problem counts by the directories that exist now. */
export function filterChangedProblems(
  rootDir: string,
  problems: readonly Problem[],
  changedFilePaths: readonly string[]
): Problem[] {
  const rootPrefix = runGit(rootDir, ['rev-parse', '--show-prefix']).trim();
  return problems.filter(({ relativeDir }) => {
    const prefix = relativeDir === '.' ? rootPrefix : `${rootPrefix}${relativeDir}/`;
    return changedFilePaths.some((filePath) => filePath.startsWith(prefix));
  });
}

export function isEnvironmentChanged(
  changedFilePaths: readonly string[],
  additionalGlobs: readonly string[] = []
): boolean {
  const globs = [...ENVIRONMENT_PATH_GLOBS, ...additionalGlobs].map((pattern) => new Bun.Glob(pattern));
  return changedFilePaths.some((filePath) => globs.some((glob) => glob.match(filePath)));
}

/**
 * Choose few problems that together cover every answer file type with every package its judges import, every build tool,
 * and every top-level directory. The same problems always yield the same sample.
 */
export async function sampleProblems(problems: readonly Problem[]): Promise<Problem[]> {
  const candidates = await Promise.all(
    problems.map(async (problem) => ({ problem, features: await readFeatures(problem) }))
  );
  const uncovered = new Set(candidates.flatMap(({ features }) => features));
  const sample: Problem[] = [];
  while (uncovered.size > 0) {
    let best: { problem: Problem; features: string[] } | undefined;
    let bestCount = 0;
    for (const candidate of candidates) {
      const count = candidate.features.filter((feature) => uncovered.has(feature)).length;
      if (count > bestCount) [best, bestCount] = [candidate, count];
    }
    if (!best) break;
    sample.push(best.problem);
    for (const feature of best.features) uncovered.delete(feature);
  }
  return sample;
}

async function readFeatures({ dir, relativeDir }: Problem): Promise<string[]> {
  const features = new Set<string>();
  const [topDirName, ...rest] = relativeDir.split('/');
  if (rest.length > 0) features.add(`directory ${topDirName}`);

  const fileExtensions = new Set<string>();
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (BUILD_MANIFEST_FILE_NAMES.has(entry.name)) features.add(`build ${entry.name}`);
    const filePath = path.relative(dir, path.join(entry.parentPath, entry.name));
    if (filePath.startsWith(`model_answers${path.sep}`)) fileExtensions.add(path.extname(entry.name));
  }

  // The same language runs in different ways, e.g. Kotlin by the default judge and in an Android project.
  const judgePackages = await readJudgePackages(path.join(dir, 'judge.ts'));
  for (const answerDir of await findModelAnswerDirs(dir)) {
    const extension = path.extname((await findEntryPointFile(answerDir)) ?? '');
    for (const judgePackage of judgePackages ?? ['default']) features.add(`run ${extension} by ${judgePackage}`);
  }
  // A custom judge may run any file of an answer, whereas the default one runs only the entry point.
  for (const extension of judgePackages ? fileExtensions : []) {
    for (const judgePackage of judgePackages ?? []) features.add(`answer ${extension} judged by ${judgePackage}`);
  }
  return [...features];
}

/** Returns `undefined` for a problem without a judge of its own. */
async function readJudgePackages(judgePath: string): Promise<string[] | undefined> {
  const source = await fs.readFile(judgePath, 'utf8').catch((error: unknown) => {
    if (hasErrorCode(error, 'ENOENT')) return;
    throw error;
  });
  if (source === undefined) return undefined;
  try {
    const packages = new Bun.Transpiler({ loader: 'ts' })
      .scanImports(source)
      .map((item) => item.path)
      .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:'));
    return packages.length > 0 ? packages : ['no package'];
  } catch {
    // Judging the problem reports the syntax error under its name.
    return ['unknown'];
  }
}

function runGit(cwd: string, args: string[]): string {
  const result = child_process.spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}
