import { parseDocument } from '@willbooster/yaml';

/** Reject unresolved tags before they can silently replace part or all of a learner-facing string. */
export function parseLearningMaterialYaml(text: string): unknown {
  const document = parseDocument(text);
  const problem = document.errors[0] ?? document.warnings.find((warning) => warning.code === 'TAG_RESOLVE_FAILED');
  if (problem) throw problem;
  return document.toJS();
}
