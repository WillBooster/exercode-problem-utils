import { isMap, parseDocument, visit } from '@willbooster/yaml';

export class InvalidYamlMappingError extends Error {}

/** Reject ambiguous tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);
  try {
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem) throw problem;
    // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
    visit(document, {
      Scalar(_, node) {
        if (node.tag === '!') throw new Error('Quote a leading ! to keep it in the learning material.');
      },
    });
    return document.toJS();
  } catch (error) {
    if (isMap(document.contents) && error instanceof Error) {
      throw new InvalidYamlMappingError(error.message, { cause: error });
    }
    throw error;
  }
}
