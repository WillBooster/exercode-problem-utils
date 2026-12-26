import path from 'node:path';

import { DecisionCode } from '@exercode/problem-utils';
import { afterEach, expect, test, vi } from 'vitest';

const generateText = vi.hoisted(() => vi.fn());
vi.mock('../../packages/problem-utils-llm/node_modules/ai/dist/index.js', async (importOriginal) => ({
  ...(await importOriginal()),
  generateText,
}));

import { llmJudgePreset } from '../../packages/problem-utils-llm/src/index.js';

const originalArgv = process.argv;

afterEach(() => {
  process.argv = originalArgv;
  vi.restoreAllMocks();
  generateText.mockReset();
});

test.each([
  ['bedrock', 'amazon-bedrock'],
  ['google', 'google.generative-ai'],
  ['openai', 'openai.responses'],
  ['xai', 'xai.responses'],
])('dispatches %s models to the matching provider', async (provider, expectedProvider) => {
  const problemDir = path.resolve('test/fixtures/llmJudgeModelOption');
  process.argv = [
    'bun',
    'judge.ts',
    path.join(problemDir, 'model_answers/default'),
    JSON.stringify({ model: `${provider}/test-model` }),
  ];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  generateText.mockResolvedValue({ text: 'controlled response' });
  const testResult = vi.fn(() => ({ decisionCode: DecisionCode.ACCEPTED }));

  await llmJudgePreset(problemDir, { test: testResult });

  expect(generateText).toHaveBeenCalledOnce();
  expect(generateText.mock.calls[0]?.[0].model).toMatchObject({ provider: expectedProvider, modelId: 'test-model' });
  expect(testResult).toHaveBeenCalledWith(expect.objectContaining({ result: { output: 'controlled response' } }));
});
