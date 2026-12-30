import { validateContestFile } from '../learningMaterial/validateContest.js';
import { validateCourseDirectory } from '../learningMaterial/validateCourse.js';
import { validateProblemDirectory } from '../learningMaterial/validateProblem.js';
import { formatValidationReport, type ValidationResult } from '../learningMaterial/validationResult.js';

export async function validateProblems(problemDirs: readonly string[]): Promise<number> {
  let hasError = false;
  for (const problemDir of problemDirs) {
    hasError = report(problemDir, await validateProblemDirectory(problemDir)) || hasError;
  }
  return hasError ? 1 : 0;
}

export async function validateCourse(courseDir: string, problemsDirectoryPath?: string): Promise<number> {
  return report(courseDir, await validateCourseDirectory(courseDir, { problemsDirectoryPath })) ? 1 : 0;
}

export async function validateContest(contestYamlPath: string, problemsDirectoryPath?: string): Promise<number> {
  return report(contestYamlPath, await validateContestFile(contestYamlPath, { problemsDirectoryPath })) ? 1 : 0;
}

/** Returns whether the target has an error; warnings alone pass. */
function report(target: string, result: ValidationResult): boolean {
  process.stdout.write(formatValidationReport(target, result));
  return result.errors.length > 0;
}
