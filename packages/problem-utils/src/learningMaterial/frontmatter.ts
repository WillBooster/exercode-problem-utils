import { isMap, isScalar, isSeq, parseDocument } from '@willbooster/yaml';

import { problemFrontmatterSchema, questionInCodeBlockSchema } from './schemas.js';
import { isTagDiagnostic, validateLearningMaterialDocument } from './yaml.js';

const FRONTMATTER_REGEX = /^\uFEFF?(= yaml =|---)\r?\n([\s\S]*?)^(?:\1|\.\.\.)[ \t]*\r?(?:\n|(?!.))/m;
const FRONTMATTER_OPENER_REGEX = /^\uFEFF?(?:= yaml =|---)/;

/**
 * Splits a Markdown document into YAML frontmatter attributes and the remaining body.
 * Returns empty attributes when there is no opener. Throws for malformed delimiters or invalid YAML.
 * For PDF export, allowThematicBreaks keeps prose between Markdown rules, while = yaml = always starts metadata.
 */
export function parseFrontmatter(
  text: string,
  options: { allowThematicBreaks?: boolean } = {}
): { attributes: unknown; body: string } {
  const match = FRONTMATTER_REGEX.exec(text);
  if (!match || match.index !== 0) {
    // A document that starts with --- was clearly meant to carry frontmatter; failing here beats
    // letting the schema report "name is missing" for a file whose name: line is plainly visible.
    if (FRONTMATTER_OPENER_REGEX.test(text) && !(options.allowThematicBreaks && /^\uFEFF?---/u.test(text))) {
      throw new Error(
        'frontmatter block not recognized; the opening --- (or = yaml =) must be followed immediately by the line end (no trailing whitespace) and the closing delimiter must be alone on its line'
      );
    }
    return { attributes: {}, body: text };
  }
  const document = parseDocument(match[2] ?? '');
  const ambiguous = options.allowThematicBreaks && match[1] === '---' && !hasGradingFields(document);
  if (ambiguous && (!isMap(document.contents) || !document.errors.every(isTagDiagnostic))) {
    return { attributes: {}, body: text };
  }

  validateLearningMaterialDocument(document);
  try {
    return { attributes: document.toJS() ?? {}, body: text.slice(match[0].length) };
  } catch (error) {
    // Markdown emphasis in a note may look like an unresolved alias.
    if (ambiguous && error instanceof ReferenceError) return { attributes: {}, body: text };
    throw error;
  }
}

// Use grading fields even from partial question records. Generic form labels or
// Markdown lists alone cannot distinguish front matter from a lesson's prose.
const problemFields = new Set(
  Object.keys(problemFrontmatterSchema.shape).filter((key) => key !== 'name' && key !== 'type')
);
const questionFields = questionInCodeBlockSchema.options.flatMap((schema) =>
  Object.keys(schema.shape).filter((key) => /answer|^isSurvey$/iu.test(key))
);

function hasGradingFields(document: ReturnType<typeof parseDocument>): boolean {
  const root = document.contents;
  if (!isMap(root)) return false;
  // A partially parsed document can contain repeated keys. Inspect each occurrence.
  return root.items.some(({ key, value }) => {
    if (!isScalar(key) || typeof key.value !== 'string') return false;
    if (key.value !== 'questions') return problemFields.has(key.value);
    return isSeq(value) ? value.items.some(isQuestion) : isQuestion(value);
  });
}

function isQuestion(record: unknown): boolean {
  if (!isMap(record)) return false;
  if (questionFields.some((field) => record.has(field))) return true;
  return (
    record.has('id') &&
    questionInCodeBlockSchema.options.some((schema) => schema.shape.type.value === record.get('type'))
  );
}
