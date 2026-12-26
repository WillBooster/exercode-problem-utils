import { parse as parseYaml } from '@willbooster/yaml';

import { parseLearningMaterialYaml } from './parseLearningMaterialYaml.js';

const FRONTMATTER_REGEX = /^\uFEFF?(= yaml =|---)\r?\n([\s\S]*?)^(?:\1|\.\.\.)[ \t]*\r?(?:\n|(?!.))/m;
const FRONTMATTER_OPENER_REGEX = /^\uFEFF?(?:= yaml =|---)/;

/**
 * Splits a Markdown document into YAML frontmatter attributes and the remaining body.
 * Without an opener the body is the original input and attributes are empty.
 * Invalid YAML and malformed delimiters throw. With allowThematicBreaks, an unmatched
 * --- opener is treated as ordinary Markdown. An unmatched = yaml = still throws.
 * A closed --- pair still yields the text after the block as the body and keeps the parsed attributes
 * even when null. PDF export uses the original input for non-mapping attributes to preserve prose.
 */
export function parseFrontmatter(
  text: string,
  options: { allowThematicBreaks?: boolean } = {}
): { attributes: unknown; body: string } {
  return readFrontmatter(text, parseLearningMaterialYaml, options);
}

/** Read already stored problems with their original tag resolution. Use parseFrontmatter for new material. */
export function parseStoredProblemFrontmatter(text: string): { attributes: unknown; body: string } {
  return readFrontmatter(text, (source) => parseYaml(source, { logLevel: 'error' }), {});
}

function readFrontmatter(
  text: string,
  parse: (source: string) => unknown,
  options: { allowThematicBreaks?: boolean }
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
  try {
    const attributes = parse(match[2] ?? '');
    return {
      attributes: options.allowThematicBreaks && match[1] === '---' ? attributes : (attributes ?? {}),
      body: text.slice(match[0].length),
    };
  } catch (error) {
    if (!options.allowThematicBreaks || match[1] !== '---') throw error;
    throw new Error(
      `Fix the YAML frontmatter or use *** for Markdown rules. ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}
