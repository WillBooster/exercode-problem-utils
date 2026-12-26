import { parseDocument, visit } from '@willbooster/yaml';

/** Reject unresolved and non-specific tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);
  const problem = document.errors[0] ?? document.warnings.find((warning) => warning.code === 'TAG_RESOLVE_FAILED');
  if (problem) throw problem;
  // YAML's non-specific ! tag resolves successfully, even for a standalone ! choice.
  visit(document, {
    Scalar(_, node) {
      if (node.tag === '!') throw new Error('Quote a leading ! to keep it in the learning material.');
    },
  });
  return document.toJS();
}
