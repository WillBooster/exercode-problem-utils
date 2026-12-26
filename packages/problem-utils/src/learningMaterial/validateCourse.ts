import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

import { getErrorMessage } from '@willbooster/shared-lib';

import { parseLearningMaterialYaml } from '../yaml.js';
import {
  collectProblemDefinitions,
  isDirectory,
  isFile,
  isRegularDirectory,
  isRegularFile,
  isUsableProblemsDirectory,
  reportProblemDefinitionIssues,
} from './fsHelpers.js';
import {
  CONTEST_MATERIAL_FILE_SUFFIX,
  type CourseFile,
  courseFileSchema,
  LEARNING_MATERIAL_ID_REGEX,
} from './schemas.js';
import { validateContestFile } from './validateContest.js';
import { type MaterialValidationOptions, validateMaterialFile, validateSubmissionPeriods } from './validateMaterial.js';
import { formatZodIssues, reportDuplicateIds, type ValidationResult } from './validationResult.js';

export interface CourseValidationOptions {
  /**
   * Optional extra check only: problem references always resolve against the problems discovered
   * inside the course directory, so a given directory must lie inside it (an outside or missing one
   * is an error).
   */
  problemsDirectoryPath?: string;
}

/** Validates an exercode course directory (course.yaml plus one directory per lecture with material files). */
export async function validateCourseDirectory(
  courseDirectoryPath: string,
  options: CourseValidationOptions = {}
): Promise<ValidationResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const result = { errors, warnings };

  // Course discovery does not traverse a symbolic link, so a linked course directory is never imported.
  if (!(await isRegularDirectory(resolve(courseDirectoryPath)))) {
    errors.push(
      (await isDirectory(resolve(courseDirectoryPath)))
        ? `course directory is a symbolic link, which the judge does not traverse: ${courseDirectoryPath}`
        : `course directory not found: ${courseDirectoryPath}`
    );
    return result;
  }
  // Canonical paths make the "inside the course" comparisons below independent of how the caller
  // spelled either path (e.g. `/var` vs `/private/var` on macOS).
  const absoluteDirectoryPath = await realpath(courseDirectoryPath);
  const explicitProblemsDirectoryPath =
    options.problemsDirectoryPath === undefined ? undefined : await canonicalize(options.problemsDirectoryPath);
  const courseId = basename(absoluteDirectoryPath);
  if (!LEARNING_MATERIAL_ID_REGEX.test(courseId)) {
    errors.push(`course ID "${courseId}" (directory name) must match ${LEARNING_MATERIAL_ID_REGEX}`);
  }

  const parsedCourseFile = await parseCourseFile(absoluteDirectoryPath, errors);
  // Messages name the course directory because that is what discovery searches (see collectAvailableProblemIds).
  const problemsDirectoryPath = absoluteDirectoryPath;
  const availableProblemIds = await collectAvailableProblemIds(
    absoluteDirectoryPath,
    options.problemsDirectoryPath,
    explicitProblemsDirectoryPath,
    errors
  );

  if (!parsedCourseFile) return result;
  const { courseFile, courseFileName } = parsedCourseFile;
  const coursePeriodErrors: string[] = [];
  validateSubmissionPeriods(courseFile, coursePeriodErrors);
  errors.push(...coursePeriodErrors.map((error) => `${courseFileName}: ${error}`));
  // The importer treats a missing `lectures` as an empty list, so a course without lectures imports
  // nothing but is valid.
  const lectures = courseFile.lectures ?? [];
  if (lectures.length === 0) {
    warnings.push(`${courseFileName} declares no lectures, so no materials are imported`);
  }
  reportDuplicateIds(
    lectures.map((lecture) => lecture.id),
    'lecture',
    errors
  );
  for (const lecture of lectures) {
    await validateLectureDirectory(
      absoluteDirectoryPath,
      { courseSubmissionPeriods: courseFile, problemsDirectoryPath, availableProblemIds },
      lecture.id,
      errors,
      warnings
    );
  }
  await reportOrphanLectureDirectories(absoluteDirectoryPath, courseFile, courseFileName, warnings);
  return result;
}

/**
 * Resolves symbolic links (and, on a case-insensitive file system, the casing) of a regular
 * directory; a linked or missing final entry keeps its own name so it can be reported as such,
 * with only its ancestors resolved.
 */
async function canonicalize(path: string): Promise<string> {
  const absolutePath = resolve(path);
  if (await isRegularDirectory(absolutePath)) return realpath(absolutePath);
  try {
    return join(await realpath(dirname(absolutePath)), basename(absolutePath));
  } catch {
    return absolutePath;
  }
}

/** Directories not listed as lectures are never imported, so their materials silently disappear. */
async function reportOrphanLectureDirectories(
  courseDirectoryPath: string,
  courseFile: CourseFile,
  courseFileName: string,
  warnings: string[]
): Promise<void> {
  const lectureIds = new Set((courseFile.lectures ?? []).map((lecture) => lecture.id));
  const dirents = await readdir(courseDirectoryPath, { withFileTypes: true });
  for (const dirent of dirents) {
    if (
      !dirent.isDirectory() ||
      dirent.name.startsWith('.') ||
      lectureIds.has(dirent.name) ||
      dirent.name === 'problems'
    )
      continue;
    // A lecture imports only its direct files, so only a directory that directly holds material files
    // would gain anything from being listed (problems are found at any depth regardless).
    const entries = await readdir(join(courseDirectoryPath, dirent.name), { withFileTypes: true });
    if (!entries.some((entry) => entry.isFile() && isMaterialFileName(entry.name))) continue;
    warnings.push(
      `directory "${dirent.name}" is not listed as a lecture in ${courseFileName}, so its materials are not imported`
    );
  }
}

async function parseCourseFile(
  courseDirectoryPath: string,
  errors: string[]
): Promise<{ courseFile: CourseFile; courseFileName: string } | undefined> {
  // The judge discovers courses by `course.yaml` or `course.yml` (rejecting a directory with both)
  // and skips symbolic links.
  const courseFileNames = ['course.yaml', 'course.yml'];
  const presentFileNames: string[] = [];
  for (const fileName of courseFileNames) {
    if (await isRegularFile(join(courseDirectoryPath, fileName))) presentFileNames.push(fileName);
  }
  if (presentFileNames.length > 1) {
    errors.push('both course.yaml and course.yml exist; the judge rejects the conflicting course files');
    return undefined;
  }
  const courseFileName = presentFileNames[0];
  if (courseFileName === undefined) {
    const symlinkFileName = await findFirst(courseFileNames, (fileName) => isFile(join(courseDirectoryPath, fileName)));
    errors.push(
      symlinkFileName === undefined
        ? 'course.yaml not found'
        : `${symlinkFileName} is a symbolic link, which the judge ignores; commit a regular file`
    );
    return undefined;
  }
  const courseFilePath = join(courseDirectoryPath, courseFileName);
  let rawContent: unknown;
  try {
    rawContent = parseLearningMaterialYaml(await readFile(courseFilePath, 'utf8'));
  } catch (error) {
    errors.push(`${courseFileName}: invalid YAML: ${getErrorMessage(error)}`);
    return undefined;
  }
  const parsed = courseFileSchema.safeParse(rawContent);
  if (!parsed.success) {
    errors.push(...formatZodIssues(parsed.error, courseFileName));
    return undefined;
  }
  return { courseFile: parsed.data, courseFileName };
}

async function findFirst<T>(items: readonly T[], predicate: (item: T) => Promise<boolean>): Promise<T | undefined> {
  for (const item of items) {
    if (await predicate(item)) return item;
  }
  return undefined;
}

function isMaterialFileName(fileName: string): boolean {
  return (
    fileName.endsWith(CONTEST_MATERIAL_FILE_SUFFIX) ||
    (fileName.endsWith('.md') && fileName !== 'problem.md' && !fileName.endsWith('.problem.md'))
  );
}

/**
 * The judge scopes every problem inside the course directory (at any depth) to the course, so the
 * course is always searched; an explicit directory must lie inside it.
 */
async function collectAvailableProblemIds(
  courseDirectoryPath: string,
  problemsDirectoryOption: string | undefined,
  explicitProblemsDirectoryPath: string | undefined,
  errors: string[]
): Promise<Set<string>> {
  const definitionPathsById = await collectProblemDefinitions(courseDirectoryPath);
  reportProblemDefinitionIssues(definitionPathsById, errors);
  const availableProblemIds = new Set(definitionPathsById.keys());
  // Discovery does not traverse a symbolic link, so a linked problems directory imports nothing.
  const courseProblemsDirectoryPath = join(courseDirectoryPath, 'problems');
  const namesConventionalDirectory =
    explicitProblemsDirectoryPath !== undefined &&
    (await isSameEntry(explicitProblemsDirectoryPath, courseProblemsDirectoryPath));
  if (namesConventionalDirectory || (await isDirectory(courseProblemsDirectoryPath))) {
    await isUsableProblemsDirectory(courseProblemsDirectoryPath, errors);
  }
  if (explicitProblemsDirectoryPath === undefined || namesConventionalDirectory) return availableProblemIds;
  if (
    (await isUsableProblemsDirectory(explicitProblemsDirectoryPath, errors)) &&
    isOutsideDirectory(courseDirectoryPath, explicitProblemsDirectoryPath)
  ) {
    // Exercode links a material only to problems inside its course, so outside problems never count.
    errors.push(
      `problems directory ${problemsDirectoryOption} is outside the course directory; Exercode links a material only to problems inside the course, so move them under the course`
    );
  }
  return availableProblemIds;
}

/** Whether two paths name the same directory entry (e.g. differently cased on a case-insensitive file system). */
async function isSameEntry(path1: string, path2: string): Promise<boolean> {
  if (path1 === path2) return true;
  try {
    const [stats1, stats2] = await Promise.all([lstat(path1), lstat(path2)]);
    return stats1.dev === stats2.dev && stats1.ino === stats2.ino;
  } catch {
    return false;
  }
}

function isOutsideDirectory(parentPath: string, path: string): boolean {
  const relativePath = relative(parentPath, path);
  return relativePath === '..' || relativePath.startsWith(`..${sep}`);
}

async function validateLectureDirectory(
  courseDirectoryPath: string,
  materialOptions: MaterialValidationOptions,
  lectureId: string,
  errors: string[],
  warnings: string[]
): Promise<void> {
  const lectureDirectoryPath = join(courseDirectoryPath, lectureId);
  // The judge lists lecture entries as regular files and directories, so symbolic links vanish.
  if (!(await isRegularDirectory(lectureDirectoryPath))) {
    errors.push(
      (await isDirectory(lectureDirectoryPath))
        ? `lecture "${lectureId}": directory is a symbolic link, which the judge does not traverse`
        : `lecture "${lectureId}": directory not found`
    );
    return;
  }

  const materialIds: string[] = [];
  const dirents = await readdir(lectureDirectoryPath, { withFileTypes: true });
  for (const dirent of dirents) {
    if (dirent.isSymbolicLink()) {
      errors.push(`${lectureId}/${dirent.name} is a symbolic link, which the judge ignores; commit a regular file`);
    }
  }
  const fileNames = dirents
    .filter((dirent) => dirent.isFile())
    .map((dirent) => dirent.name)
    .toSorted((f1, f2) => f1.localeCompare(f2));
  for (const fileName of fileNames) {
    const materialFilePath = join(lectureDirectoryPath, fileName);
    let materialResult: ValidationResult;
    if (fileName.endsWith(CONTEST_MATERIAL_FILE_SUFFIX)) {
      materialIds.push(fileName.slice(0, -CONTEST_MATERIAL_FILE_SUFFIX.length));
      materialResult = await validateContestFile(materialFilePath, { ...materialOptions, isNestedInCourse: true });
    } else if (fileName.endsWith('.md')) {
      materialIds.push(fileName.replace(/\.[^/.]+$/, ''));
      materialResult = await validateMaterialFile(materialFilePath, materialOptions);
    } else {
      continue;
    }
    errors.push(...materialResult.errors.map((error) => `${lectureId}/${fileName}: ${error}`));
    warnings.push(...materialResult.warnings.map((warning) => `${lectureId}/${fileName}: ${warning}`));
  }

  if (materialIds.length === 0) {
    warnings.push(`lecture "${lectureId}": no material files (*.md or *${CONTEST_MATERIAL_FILE_SUFFIX}) found`);
  }
  // Material IDs only need to be unique per lecture: exercode's import key is
  // `${courseId}.${lectureId}.${materialId}`, so a course-wide check would reject courses
  // that import fine. Scope the report to the lecture so multi-lecture courses point at the
  // right files.
  const duplicateMaterialErrors: string[] = [];
  reportDuplicateIds(materialIds, 'material', duplicateMaterialErrors);
  errors.push(...duplicateMaterialErrors.map((error) => `lecture "${lectureId}": ${error}`));
}
