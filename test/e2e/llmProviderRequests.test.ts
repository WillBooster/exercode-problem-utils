import path from 'node:path';

import { DecisionCode } from '@exercode/problem-utils';
import { afterEach, expect, test, vi } from 'vitest';

import { llmJudgePreset } from '../../packages/problem-utils-llm/src/index.js';

const originalArgv = process.argv;

afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each([
  [
    'bedrock',
    'bedrock-runtime',
    {
      output: { message: { role: 'assistant', content: [{ text: 'controlled response' }] } },
      stopReason: 'end_turn',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    },
  ],
  [
    'google',
    'generativelanguage.googleapis.com',
    {
      candidates: [{ content: { role: 'model', parts: [{ text: 'controlled response' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
    },
  ],
  [
    'openai',
    'api.openai.com',
    {
      id: 'resp_test',
      object: 'response',
      created_at: 1,
      model: 'test-model',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_test',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'controlled response', annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  ],
  [
    'xai',
    'api.x.ai',
    {
      id: 'resp_test',
      object: 'response',
      created_at: 1,
      model: 'test-model',
      status: 'completed',
      output: [
        {
          type: 'message',
          id: 'msg_test',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'controlled response', annotations: [] }],
        },
      ],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  ],
])('sends a request through %s and judges its response', async (provider, host, response) => {
  for (const [key, value] of Object.entries({
    AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    GOOGLE_GENERATIVE_AI_API_KEY: 'test',
    OPENAI_API_KEY: 'test',
    XAI_API_KEY: 'test',
    OPENAI_COMPATIBLE_BASE_URL: '',
  }))
    vi.stubEnv(key, value);
  const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json(response));
  vi.stubGlobal('fetch', fetch);
  const problemDir = path.resolve('test/fixtures/llmJudgeModelOption');
  process.argv = [
    'bun',
    'judge.ts',
    path.join(problemDir, 'model_answers/default'),
    JSON.stringify({ model: `${provider}/test-model` }),
  ];
  const judge = vi.fn(() => ({ decisionCode: DecisionCode.ACCEPTED }));
  await llmJudgePreset(problemDir, { test: judge });
  expect(fetch).toHaveBeenCalledOnce();
  expect(String(fetch.mock.calls[0]?.[0])).toContain(host);
  expect(judge).toHaveBeenCalledWith(expect.objectContaining({ result: { output: 'controlled response' } }));
});
