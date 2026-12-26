import { isMap, isSeq, parseDocument } from '@willbooster/yaml';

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
  const ambiguous = options.allowThematicBreaks && match[1] === '---' && !hasStructuredMetadata(document);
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

function hasStructuredMetadata(document: ReturnType<typeof parseDocument>): boolean {
  const mapping = document.contents;
  if (!isMap(mapping)) return false;
  // A Markdown reference or list can parse as a YAML sequence. Grading rules and
  // question records are evidence of actual metadata even if their values are malformed.
  if (isMap(mapping.get('agentChallenge'))) return true;
  if (
    ['requiredRegExpsInCode', 'forbiddenRegExpsInCode', 'forbiddenTextsInCode'].some((key) => isSeq(mapping.get(key)))
  )
    return true;
  return ['questions', 'problems', 'turtleGraphicsQuestions'].some((key) => {
    const items = mapping.get(key);
    return isSeq(items) && items.items.some((item) => isMap(item));
  });
}
