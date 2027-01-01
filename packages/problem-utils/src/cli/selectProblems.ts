import child_process from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { findEntryPointFile } from '../helpers/findEntryPointFile.js';
import {
  FAILING_MODEL_ANSWERS_DIRNAME,
  findFailingModelAnswerDirs,
  findModelAnswerDirs,
  MODEL_ANSWERS_DIRNAME,
} from '../helpers/findModelAnswerDirs.js';
import { readTestCases } from '../helpers/readTestCases.js';

/** Files at the repository root that decide which runtimes and packages every problem is judged with. */
const ENVIRONMENT_PATH_GLOBS = [
  '.github/workflows/**',
  '.mise.toml',
  '.python-version',
  '.tool-versions',
  'bun.lock',
  'bun.lockb',
  'bunfig.toml',
  'mise.lock',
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
  const rootPath = readPathFromRepository(rootDir);
  return problems.filter(({ relativeDir }) => {
    const problemDir = path.join(rootPath, relativeDir);
    return changedFilePaths.some((filePath) => isInside(filePath, problemDir));
  });
}

/** Only a copy of a problem's directory is judged, so it reads no other files than these and linked packages. */
export async function isEnvironmentChanged(
  rootDir: string,
  problems: readonly Problem[],
  changedFilePaths: readonly string[],
  additionalGlobs: readonly string[] = []
): Promise<boolean> {
  const globs = [...ENVIRONMENT_PATH_GLOBS, ...additionalGlobs].map((pattern) => new Bun.Glob(pattern));
  if (changedFilePaths.some((filePath) => globs.some((glob) => glob.match(filePath)))) return true;
  if (changedFilePaths.length === 0) return false;

  const repositoryDir = runGit(rootDir, ['rev-parse', '--show-toplevel']).replace(/\n$/u, '');
  const rootPath = readPathFromRepository(rootDir);
  const problemDirs = problems.map(({ relativeDir }) => path.join(rootPath, relativeDir));
  const packageDirs = await findLinkedPackageDirs(repositoryDir, problemDirs);
  return changedFilePaths.some(
    (filePath) =>
      packageDirs.some((dir) => isInside(filePath, dir)) && !problemDirs.some((dir) => isInside(filePath, dir))
  );
}

/** Find the repository's own packages that problems can import, as paths from the repository root. */
async function findLinkedPackageDirs(repositoryDir: string, problemDirs: readonly string[]): Promise<string[]> {
  const importingDirs = new Set<string>();
  for (let dir of problemDirs) {
    while (!importingDirs.has(dir)) {
      importingDirs.add(dir);
      dir = path.dirname(dir);
    }
  }
  const packageDirs = new Set<string>();
  // The loop also visits the packages added meanwhile, which can import further ones.
  for (const dir of importingDirs) {
    for (const packagePath of await listPackagePaths(path.join(repositoryDir, dir, 'node_modules'))) {
      const packageDir = path.relative(repositoryDir, await fs.realpath(packagePath));
      if (packageDir.split(path.sep).some((name) => name === 'node_modules' || name === '..')) continue;
      packageDirs.add(packageDir);
      importingDirs.add(packageDir);
    }
  }
  return [...packageDirs];
}

async function listPackagePaths(nodeModulesDir: string): Promise<string[]> {
  if (!existsSync(nodeModulesDir)) return [];
  const names = await fs.readdir(nodeModulesDir);
  const scopedPaths = await Promise.all(
    names.map(async (name) => {
      const packagePath = path.join(nodeModulesDir, name);
      if (!name.startsWith('@')) return packagePath;
      const scopedNames = await fs.readdir(packagePath);
      return scopedNames.map((scopedName) => path.join(packagePath, scopedName));
    })
  );
  // A link of a removed package leads nowhere.
  return scopedPaths.flat().filter((packagePath) => existsSync(packagePath));
}

/**
 * Choose few problems that together cover every answer file type with every way to judge it, every build tool, and
 * every top-level directory. The same problems always yield the same sample.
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
    const [answersDirName = ''] = path.relative(dir, entry.parentPath).split(path.sep);
    if ([MODEL_ANSWERS_DIRNAME, FAILING_MODEL_ANSWERS_DIRNAME].includes(answersDirName))
      fileExtensions.add(path.extname(entry.name));
  }

  // The same language runs in different ways, e.g. Kotlin by the default judge and in an Android project.
  const judgePackages = await readJudgePackages(path.join(dir, 'judge.ts'));
  // Without test cases, the default judge only checks the text of an answer.
  const testCases = await readTestCases(path.join(dir, 'test_cases'));
  const defaultJudge = testCases.length > 0 ? 'the default judge' : 'static analysis';
  for (const answerDir of [...(await findModelAnswerDirs(dir)), ...(await findFailingModelAnswerDirs(dir))]) {
    const extension = path.extname((await findEntryPointFile(answerDir)) ?? '');
    for (const judgePackage of judgePackages ?? [defaultJudge]) features.add(`run ${extension} by ${judgePackage}`);
  }
  // A custom judge may run any file of an answer, whereas the default one runs only the entry point.
  for (const extension of judgePackages ? fileExtensions : []) {
    for (const judgePackage of judgePackages ?? []) features.add(`answer ${extension} judged by ${judgePackage}`);
  }
  return [...features];
}

/** Returns `undefined` for a problem without a judge of its own. */
async function readJudgePackages(judgePath: string): Promise<string[] | undefined> {
  if (!existsSync(judgePath)) return undefined;
  const packages = new Set<string>();
  const modulePaths = new Set([judgePath]);
  // The loop also visits the modules added meanwhile.
  for (const modulePath of modulePaths) {
    try {
      const imports = new Bun.Transpiler({ loader: modulePath.endsWith('x') ? 'tsx' : 'ts' }).scanImports(
        await fs.readFile(modulePath, 'utf8')
      );
      for (const { path: specifier } of imports) {
        if (specifier.startsWith('node:')) continue;
        if (!specifier.startsWith('.')) {
          packages.add(specifier);
          continue;
        }
        const importedPath = Bun.resolveSync(specifier, path.dirname(modulePath));
        if (/\.[cm]?[jt]sx?$/u.test(importedPath)) modulePaths.add(importedPath);
      }
    } catch {
      // Judging the problem reports the syntax error or the missing module under its name.
      packages.add('unknown');
    }
  }
  return packages.size > 0 ? [...packages] : ['no package'];
}

function readPathFromRepository(rootDir: string): string {
  return runGit(rootDir, ['rev-parse', '--show-prefix']).replace(/\n$/u, '') || '.';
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
