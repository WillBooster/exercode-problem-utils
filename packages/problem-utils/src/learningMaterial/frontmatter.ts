import { isMap, parseDocument } from '@willbooster/yaml';

import { materialFrontmatterSchema, problemFrontmatterSchema } from './schemas.js';
import { isTagDiagnostic, readLearningMaterialDocument } from './yaml.js';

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
  if (options.allowThematicBreaks && match[1] === '---' && isProse(document)) {
    return { attributes: {}, body: text };
  }
  return { attributes: readLearningMaterialDocument(document) ?? {}, body: text.slice(match[0].length) };
}

// A parser-recovered map may be prose. A field like questions or forbiddenTextsInCode
// signals material metadata, but name alone also occurs in ordinary form examples.
function isProse(document: ReturnType<typeof parseDocument>): boolean {
  const mapping = document.contents;
  if (!isMap(mapping)) return true;
  if (document.errors.every(isTagDiagnostic)) return false;
  const fields = [...Object.keys(materialFrontmatterSchema.shape), ...Object.keys(problemFrontmatterSchema.shape)];
  return !fields.some((field) => field !== 'name' && mapping.has(field));
}
