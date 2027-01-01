import child_process from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { findEntryPointFile } from '../helpers/findEntryPointFile.js';

/** Files outside the problems that cannot change how an answer is judged. Any other file might, so it is not listed here. */
const HARMLESS_PATH_GLOBS = ['**/*.md', '**/course.{yaml,yml}', '**/*.contest.yaml'].map(
  (pattern) => new Bun.Glob(pattern)
);

const BUILD_MANIFEST_FILE_NAMES = new Set([
  'Gemfile',
  'build.gradle',
  'build.gradle.kts',
  'package.json',
  'pom.xml',
  'pyproject.toml',
  'requirements.txt',
]);

export interface PlannedRun {
  answerDir: string;
  /** Whether all test cases must be accepted (`model_answers`) or at least one must fail (`model_answers.fails`). */
  expectation: 'accepted' | 'rejected';
  /** `code rules` is the default judge without test cases, which never runs the answer. */
  judge: 'judge.ts' | 'default' | 'code rules';
}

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
  return runGit(findExistingAncestor(rootDir), [
    'diff',
    '--name-only',
    '--no-renames',
    '--no-relative',
    '-z',
    `${baseCommit}...HEAD`,
    '--',
  ])
    .split('\0')
    .filter(Boolean);
}

/** A moved or deleted problem counts by the directories that exist now. */
export function filterChangedProblems(
  rootDir: string,
  problems: readonly Problem[],
  changedFilePaths: readonly string[]
): Problem[] {
  const rootPath = readPathFromRepository(rootDir);
  return problems.filter(({ relativeDir }) => {
    const problemDir = path.posix.join(rootPath, relativeDir);
    return changedFilePaths.some((filePath) => isInside(filePath, problemDir));
  });
}

/** Every problem of the repository counts as a problem here, also one that this check leaves out. */
export function isEnvironmentChanged(rootDir: string, changedFilePaths: readonly string[]): boolean {
  // The changed paths add the directories of moved and deleted problems.
  const problemDirs = [...listCommittedFilePaths(rootDir), ...changedFilePaths]
    .filter((filePath) => isProblemMarkdown(path.posix.basename(filePath)))
    .map((filePath) => path.posix.dirname(filePath));
  return changedFilePaths.some(
    (filePath) =>
      !HARMLESS_PATH_GLOBS.some((glob) => glob.match(filePath)) && !problemDirs.some((dir) => isInside(filePath, dir))
  );
}

/** Whether commits since `baseCommit` removed a directory, unlike a misspelled one or one left out of a sparse checkout. */
export function wasDirectoryDeleted(rootDir: string, baseCommit: string): boolean {
  if (existsSync(rootDir)) return false;
  const rootPath = readPathFromRepository(rootDir);
  const isInRoot = (filePath: string): boolean => isInside(filePath, rootPath);
  return readChangedFilePaths(rootDir, baseCommit).some(isInRoot) && !listCommittedFilePaths(rootDir).some(isInRoot);
}

function listCommittedFilePaths(rootDir: string): string[] {
  return runGit(findExistingAncestor(rootDir), ['ls-tree', '-r', '--full-tree', '--name-only', '-z', 'HEAD'])
    .split('\0')
    .filter(Boolean);
}

export function isProblemMarkdown(fileName: string): boolean {
  return fileName === 'problem.md' || fileName.endsWith('.problem.md');
}

/**
 * Choose few problems that together cover every answer file type with every way to judge it, every build tool, and
 * every top-level directory. The same problems always yield the same sample.
 */
export async function sampleProblems(
  plannedProblems: readonly { problem: Problem; runs: readonly PlannedRun[] }[]
): Promise<Problem[]> {
  const candidates = await Promise.all(
    plannedProblems.map(async ({ problem, runs }) => ({ problem, features: await readFeatures(problem, runs) }))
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

async function readFeatures({ dir, relativeDir }: Problem, runs: readonly PlannedRun[]): Promise<string[]> {
  const features = new Set<string>();
  const [topDirName, ...rest] = relativeDir.split('/');
  if (rest.length > 0) features.add(`directory ${topDirName}`);
  for (const fileName of await listFileNames(dir)) {
    if (BUILD_MANIFEST_FILE_NAMES.has(fileName)) features.add(`build ${fileName}`);
  }

  // The same language runs in different ways, e.g. Kotlin by the default judge and in an Android project.
  const hasJudge = runs.some(({ judge }) => judge === 'judge.ts');
  const { packages } = await readJudgeImports(hasJudge ? [path.join(dir, 'judge.ts')] : []);
  const judgePackages = packages.size > 0 ? packages : ['no package'];
  // A wrong answer is also rejected when its language no longer runs, so it cannot stand for an accepted one.
  for (const { answerDir, expectation, judge } of runs) {
    const entryPoint = await findEntryPointFile(answerDir);
    const entryFeature = `${expectation} ${path.extname(entryPoint ?? '')} entry point`;
    if (judge !== 'judge.ts') {
      features.add(`${entryFeature} by ${judge}`);
      continue;
    }
    // A custom judge may run any file of an answer, whereas the default one runs only the entry point.
    const fileNames = await listFileNames(answerDir);
    const fileExtensions = new Set(fileNames.map((fileName) => path.extname(fileName)));
    for (const judgePackage of judgePackages) {
      features.add(`${entryFeature} by ${judgePackage}`);
      for (const extension of fileExtensions) features.add(`${expectation} ${extension} file by ${judgePackage}`);
    }
  }
  // An update can make the check refuse problems that it judged before.
  if (runs.length === 0) features.add('refused');
  return [...features];
}

async function listFileNames(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

/** Follow the imports of a judge through its local modules and the repository's own packages. */
export async function readJudgeImports(
  judgePaths: readonly string[]
): Promise<{ modulePaths: Set<string>; packages: Set<string> }> {
  const modulePaths = new Set(judgePaths);
  const packages = new Set<string>();
  // The loop also visits the modules added meanwhile.
  for (const modulePath of modulePaths) {
    for (const specifier of await readImportSpecifiers(modulePath)) {
      if (!specifier.startsWith('.') && !specifier.startsWith('node:')) packages.add(specifier);
      const importedPath = await resolveRepositoryModule(specifier, modulePath);
      if (importedPath) modulePaths.add(importedPath);
    }
  }
  return { modulePaths, packages };
}

async function readImportSpecifiers(modulePath: string): Promise<string[]> {
  const source = await fs.readFile(modulePath, 'utf8');
  try {
    const transpiler = new Bun.Transpiler({ loader: modulePath.endsWith('x') ? 'tsx' : 'ts' });
    return transpiler.scanImports(source).map((item) => item.path);
  } catch {
    // Judging the problem reports the syntax error under its name.
    return ['unknown'];
  }
}

/** Returns `undefined` for a built-in, external or missing module and for a file that is no script. */
async function resolveRepositoryModule(specifier: string, importerPath: string): Promise<string | undefined> {
  let importedPath: string;
  try {
    importedPath = await fs.realpath(Bun.resolveSync(specifier, path.dirname(importerPath)));
  } catch {
    return undefined;
  }
  const isExternal = importedPath.split(path.sep).includes('node_modules');
  return !isExternal && /\.[cm]?[jt]sx?$/u.test(importedPath) ? importedPath : undefined;
}

/** Returns a path with forward slashes, as Git prints them, also for a directory that no longer exists. */
function readPathFromRepository(rootDir: string): string {
  const existingDir = findExistingAncestor(rootDir);
  const prefix = runGit(existingDir, ['rev-parse', '--show-prefix']).replace(/\n$/u, '');
  return path.posix.join(prefix, path.relative(existingDir, rootDir).replaceAll(path.sep, '/'));
}

function findExistingAncestor(dir: string): string {
  return existsSync(dir) ? dir : findExistingAncestor(path.dirname(dir));
}

function isInside(filePath: string, dir: string): boolean {
  return dir === '.' || filePath.startsWith(`${dir.replace(/\/$/u, '')}/`);
}

function runGit(cwd: string, args: string[]): string {
  const result = child_process.spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}
