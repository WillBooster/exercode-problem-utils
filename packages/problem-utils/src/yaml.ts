import { isMap, parseDocument, visit, type YAMLError } from '@willbooster/yaml';

export class InvalidYamlMappingTagError extends Error {}

function isTagDiagnostic({ code }: YAMLError): boolean {
  return code === 'TAG_RESOLVE_FAILED' || code === 'MULTIPLE_TAGS' || code === 'BAD_COLLECTION_TYPE';
}

/** Reject ambiguous tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);

  // A recovered map may be prose between thematic breaks. Both problem and material
  // front matter require a name, even when the syntax of a nested question is broken.
  const mapping = isMap(document.contents) && (document.contents.has('name') || document.errors.every(isTagDiagnostic));
  const TagError = mapping ? InvalidYamlMappingTagError : Error;
  const tagProblem = [...document.errors, ...document.warnings].find(isTagDiagnostic);
  if (tagProblem) throw new TagError(tagProblem.message, { cause: tagProblem });
  // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
  visit(document, {
    Scalar(_, node) {
      if (node.tag === '!') throw new TagError('Quote a leading ! to keep it in the learning material.');
    },
  });
  const problem = document.errors[0];
  if (problem) throw problem;
  return document.toJS();
}
