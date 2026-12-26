import { isMap, parseDocument, visit } from '@willbooster/yaml';

export class InvalidYamlMappingTagError extends Error {}

/** Reject ambiguous tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);
  if (document.errors[0]) throw document.errors[0];

  const TagError = isMap(document.contents) ? InvalidYamlMappingTagError : Error;
  const warning = document.warnings[0];
  if (warning) throw new TagError(warning.message, { cause: warning });
  // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
  visit(document, {
    Scalar(_, node) {
      if (node.tag === '!') throw new TagError('Quote a leading ! to keep it in the learning material.');
    },
  });
  return document.toJS();
}
