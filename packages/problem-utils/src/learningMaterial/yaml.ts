import { parseDocument, visit, type YAMLError } from '@willbooster/yaml';

export function isTagDiagnostic({ code }: YAMLError): boolean {
  return code === 'TAG_RESOLVE_FAILED' || code === 'MULTIPLE_TAGS' || code === 'BAD_COLLECTION_TYPE';
}

/** Reject ambiguous tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);
  validateLearningMaterialDocument(document);
  return document.toJS();
}

export function validateLearningMaterialDocument(document: ReturnType<typeof parseDocument>): void {
  const tagProblem = [...document.errors, ...document.warnings].find(isTagDiagnostic);
  if (tagProblem) throw tagProblem;
  // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
  visit(document, {
    Scalar(_, node) {
      if (node.tag === '!') throw new Error('Quote a leading ! to keep it in the learning material.');
    },
  });
  const problem = document.errors[0];
  if (problem) throw problem;
}
