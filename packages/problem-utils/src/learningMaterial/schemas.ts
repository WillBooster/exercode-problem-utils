import { isRecord } from '@willbooster/shared-lib';
import { z } from 'zod';

import { languageIdToDefinition } from '../types/language.js';
import { codeRuleSchema } from '../types/problem.js';

// Schemas in this file mirror the Exercode judge importer so that generated materials validate
// exactly like the importer would parse them.

export const LEARNING_MATERIAL_ID_REGEX = /^[0-9_a-z-]+$/;

export const learningMaterialIdSchema = z.string().regex(LEARNING_MATERIAL_ID_REGEX);

export const availableLanguageIds = Object.keys(languageIdToDefinition);
const availableLanguageIdSchema = z.enum(availableLanguageIds);

const environmentVariableNameSchema = z.string().regex(/^\w+$/);

const jsonSchemaSchema = z.record(z.string(), z.unknown());
const httpStatusSchema = z.number().int().min(100).max(599);
const pathTemplateSchema = z
  .string()
  .startsWith('/')
  .refine((path) => !path.includes('?') && !path.includes('#'), 'path must not carry a query or fragment; use query')
  .refine(
    (path) => path.split('/').every((segment) => !/[{}]/.test(segment) || /^\{[^{}]+\}$/.test(segment)),
    'a {name} placeholder must be one whole path segment'
  );
// Header names are lower-cased before matching, so a capitalized name could never match.
const headersJsonSchemaSchema = jsonSchemaSchema.refine(
  (schema) => declaresOnlyLowerCaseNames(schema),
  'header names in properties and required must be lower case'
);

// Mirrors the judge server's `agentChallengeSchema`.
export const agentChallengeSchema = z.strictObject({
  playgrounds: z.array(z.enum(['bbs', 'backlog', 'hosting'])).min(1),
  expectedRequest: z.strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    path: pathTemplateSchema,
    status: z.union([httpStatusSchema, z.array(httpStatusSchema).min(1)]).optional(),
    query: jsonSchemaSchema.optional(),
    headers: headersJsonSchemaSchema.optional(),
    body: jsonSchemaSchema.optional(),
  }),
});

// Mirrors the judge server's strict problem frontmatter schema; keys the server removed with the
// v1 judge (judgeEnvironmentId, generalJudgeEnvironmentConfigOverrides, testCases, isGui) are
// rejected here as unknown keys as well.
export const problemFrontmatterSchema = z.strictObject({
  name: z.string().min(1),
  type: z.enum(['prompt_study']).optional(),
  timeLimitMs: z.number().int().min(0).optional(),
  memoryLimitByte: z.number().int().min(0).optional(),
  requiredRegExpsInCode: codeRuleSchema.array().default([]),
  forbiddenRegExpsInCode: codeRuleSchema.array().default([]),
  forbiddenTextsInCode: codeRuleSchema.array().default([]),
  canCreateFiles: z.boolean().optional(),
  isEditorDisabled: z.boolean().optional(),
  isAttachedFileRequired: z.boolean().optional(),
  isManualScoringRequired: z.boolean().optional(),
  isVotable: z.boolean().optional(),
  requiredEnvironmentVariables: z.array(environmentVariableNameSchema).default([]),
  requiredOutputFilePaths: z.string().min(1).array().default([]),
  requiredSubmissionFilePaths: z.string().min(1).array().default([]),
  agentChallenge: agentChallengeSchema.optional(),
});

export type ProblemFrontmatter = z.infer<typeof problemFrontmatterSchema>;

const materialConfigShape = {
  availableLanguageIds: availableLanguageIdSchema.array().optional(),
  areTestCasesHidden: z.boolean().optional(),
  isProblemGradingResultHidden: z.boolean().optional(),
  isAutoFormatDisabled: z.boolean().optional(),
  isCopyAndPasteDisabled: z.boolean().optional(),
  isDebugHintDisabled: z.boolean().optional(),
  isFixHintDisabled: z.boolean().optional(),
  isDiffHintDisabled: z.boolean().optional(),
  debugHintWaitingSeconds: z.number().min(0).optional(),
  fixHintWaitingSeconds: z.number().min(0).optional(),
  diffHintWaitingSeconds: z.number().min(0).optional(),
  // z.iso.datetime is the zod v4 API (this repo pins zod 4); z.string().datetime is the v3 form.
  submissionOpenedAt: z.iso.datetime({ offset: true }).optional(),
  submissionSoftClosedAt: z.iso.datetime({ offset: true }).optional(),
  submissionHardClosedAt: z.iso.datetime({ offset: true }).optional(),
  isAutoTranslationDisabled: z.boolean().optional(),
  isModelAnswerShownAfterDeadline: z.boolean().optional(),
  isVotable: z.boolean().optional(),
  isMaterialChatDisabled: z.boolean().optional(),
} as const;

export const courseFileSchema = z.strictObject({
  ...materialConfigShape,
  name: z.string().min(1),
  description: z.string(),
  author: z.string().min(1).optional(),
  isMotivationFeatureEnabled: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  startsAt: z.iso.datetime({ offset: true }).optional(),
  // The importer strips unknown keys of a lecture entry (plain object) while the course object is strict.
  lectures: z
    .array(
      z.object({
        id: learningMaterialIdSchema,
        name: z.string().min(1),
        description: z.string(),
      })
    )
    .optional(),
});

export type CourseFile = z.infer<typeof courseFileSchema>;

const uniqueOptionsSchema = z
  .string()
  .array()
  .min(1)
  // zod 4 names the custom-message option `error` (`message` is the deprecated zod 3 spelling).
  .refine((options) => options.length === new Set(options).size, { error: 'options must contain unique values' });

// A quoted index is coerced like the judge does, but a non-numeric string is a schema error rather
// than a NaN that would surface as an out-of-bounds index.
const answerIndexStringSchema = z
  .string()
  .regex(/^\d+$/, { error: 'must be a non-negative integer index (quoted numbers such as "0" are accepted)' })
  .transform(Number);

const questionBaseShape = {
  id: learningMaterialIdSchema,
  isResubmittable: z.boolean().optional(),
  isSurvey: z.boolean().optional(),
  explanation: z.string().optional(),
  hint: z.string().optional(),
  difficulty: z.enum(['easy', 'normal', 'hard']).optional(),
} as const;

const selectQuestionShape = {
  ...questionBaseShape,
  type: z.literal('select'),
  options: uniqueOptionsSchema,
  answerIndex: z
    .union([
      z.number().int().nonnegative(),
      answerIndexStringSchema,
      z.number().int().nonnegative().array(),
      answerIndexStringSchema.array(),
    ])
    .optional(),
} as const;

const selectMultipleQuestionShape = {
  ...questionBaseShape,
  type: z.literal('select_multiple'),
  options: uniqueOptionsSchema,
  answerIndices: z.union([z.number().int().nonnegative().array(), answerIndexStringSchema.array()]).optional(),
} as const;

const textQuestionShape = {
  ...questionBaseShape,
  type: z.literal('text'),
  answerPattern: z.string().min(1).optional(),
  modelAnswer: z.string().optional(),
} as const;

export const questionInCodeBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...selectQuestionShape, question: z.string() }),
  z.strictObject({ ...selectMultipleQuestionShape, question: z.string() }),
  z.strictObject({ ...textQuestionShape, question: z.string() }),
]);

// The judge still supports question definitions in material frontmatter where `question` is optional.
const questionInFrontmatterSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...selectQuestionShape, question: z.string().optional() }),
  z.strictObject({ ...selectMultipleQuestionShape, question: z.string().optional() }),
  z.strictObject({ ...textQuestionShape, question: z.string().optional() }),
]);

export type MaterialQuestion = z.infer<typeof questionInFrontmatterSchema>;

export const materialFrontmatterSchema = z.strictObject({
  ...materialConfigShape,
  name: z.string().min(1),
  problems: z.strictObject({ id: learningMaterialIdSchema }).array().optional(),
  questions: z.array(questionInFrontmatterSchema).optional(),
  turtleGraphicsQuestions: z.object({ id: learningMaterialIdSchema }).array().optional(),
  isExamination: z.boolean().optional(),
  isMockExamination: z.boolean().optional(),
  isRealtimeSurvey: z.boolean().optional(),
});

export const CONTEST_MATERIAL_FILE_SUFFIX = '.contest.yaml';

const contestDivisionSchema = z
  .strictObject({
    id: learningMaterialIdSchema,
    name: z.string().min(1),
    openedAt: z.iso.datetime({ offset: true }),
    closedAt: z.iso.datetime({ offset: true }),
    password: z.string().min(1).optional(),
  })
  .refine((division) => new Date(division.openedAt) < new Date(division.closedAt), {
    error: 'openedAt must be earlier than closedAt',
  });

const contestProblemSchema = z.strictObject({
  id: learningMaterialIdSchema,
  score: z.number().int().nonnegative(),
  // Per-problem overrides reuse the shared material-config fields, mirroring the judge schema.
  areTestCasesHidden: materialConfigShape.areTestCasesHidden,
  isDebugHintDisabled: materialConfigShape.isDebugHintDisabled,
  isFixHintDisabled: materialConfigShape.isFixHintDisabled,
  isDiffHintDisabled: materialConfigShape.isDiffHintDisabled,
  debugHintWaitingSeconds: materialConfigShape.debugHintWaitingSeconds,
  fixHintWaitingSeconds: materialConfigShape.fixHintWaitingSeconds,
  diffHintWaitingSeconds: materialConfigShape.diffHintWaitingSeconds,
  isMaterialChatDisabled: materialConfigShape.isMaterialChatDisabled,
});

export const contestFileSchema = z.strictObject({
  ...materialConfigShape,
  name: z.string().min(1),
  description: z.string().optional(),
  // Exercode reads the contest administrators itself and strips the key before the judge's strict schema.
  adminEmails: z.array(z.string().trim().email()).optional(),
  showsProblemsAfterClose: z.boolean().optional(),
  divisions: z.array(contestDivisionSchema).min(1),
  problems: z.array(contestProblemSchema).min(1),
});

/** Checks every `properties` key and `required` item at any depth, so composed schemas (allOf, $defs, if/then) count too. */
function declaresOnlyLowerCaseNames(schema: unknown, visited = new WeakSet<object>()): boolean {
  // A YAML alias can make the schema cyclic.
  if (typeof schema !== 'object' || schema === null || visited.has(schema)) return true;
  visited.add(schema);
  if (Array.isArray(schema)) return schema.every((item) => declaresOnlyLowerCaseNames(item, visited));
  if (!isRecord(schema)) return true;
  const propertyNames = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  const requiredNames: unknown[] = Array.isArray(schema.required) ? schema.required : [];
  return (
    [...propertyNames, ...requiredNames].every((name) => typeof name !== 'string' || name === name.toLowerCase()) &&
    Object.values(schema).every((value) => declaresOnlyLowerCaseNames(value, visited))
  );
}
