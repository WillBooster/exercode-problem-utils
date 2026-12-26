import { isMap, parseDocument, visit } from '@willbooster/yaml';

export class InvalidYamlMappingTagError extends Error {}

/** Reject ambiguous tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);

  const TagError = isMap(document.contents) ? InvalidYamlMappingTagError : Error;
  const tagProblem = [...document.errors, ...document.warnings].find(
    ({ code }) => code === 'TAG_RESOLVE_FAILED' || code === 'MULTIPLE_TAGS' || code === 'BAD_COLLECTION_TYPE'
  );
  if (tagProblem) throw new TagError(tagProblem.message, { cause: tagProblem });
  // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
  visit(document, {
    Scalar(_, node) {
      if (node.tag === '!') throw new TagError('Quote a leading ! to keep it in the learning material.');
    },
  });
  const problem = document.errors[0] ?? document.warnings[0];
  if (problem) throw problem;
  return document.toJS();
}
