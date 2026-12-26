/* eslint-disable @typescript-eslint/no-unsafe-assignment -- to allow `expect.any */
import child_process from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import type { TestCaseResult } from '../../packages/problem-utils/src/types/testCaseResult.js';
import {
  TEST_CASE_RESULT_PREFIX,
  testCaseResultSchema,
} from '../../packages/problem-utils/src/types/testCaseResult.js';

const acceptedTestCaseResultsForAPlusB = [
  {
    testCaseId: '01_small_00',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '1 1\n',
    stdout: '2\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '01_small_01',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '2 3\n',
    stdout: '5\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '02_large_00',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '883855166 558951962\n',
    stdout: '1442807128\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '02_large_01',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '517836678 497798119\n',
    stdout: '1015634797\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '03_edge_00',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '0 0\n',
    stdout: '0\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '03_edge_01',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '1000000000 1000000000\n',
    stdout: '2000000000\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '03_edge_02',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '0 1000000000\n',
    stdout: '1000000000\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: '03_edge_03',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: '1000000000 0\n',
    stdout: '1000000000\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
] as const satisfies readonly TestCaseResult[];

const acceptedTestCaseResultsForAPlusBFile = [
  {
    testCaseId: 'example_1',
    decisionCode: 2000,
    exitStatus: 0,
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
    outputFiles: [{ path: 'c.txt', data: '2\n' }],
  },
  {
    testCaseId: 'test_1',
    decisionCode: 2000,
    exitStatus: 0,
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
    outputFiles: [{ path: 'c.txt', data: '1442807128\n' }],
  },
  {
    testCaseId: 'test_2',
    decisionCode: 2000,
    exitStatus: 0,
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
    outputFiles: [{ path: 'c.txt', data: '2000000000\n' }],
  },
] as const satisfies readonly TestCaseResult[];

const acceptedTestCaseResultsForFileCommand = [
  {
    testCaseId: 'smallest',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: 'temp/smallest',
    stdout: 'readme.txt\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
  {
    testCaseId: 'symbols',
    decisionCode: 2000,
    exitStatus: 0,
    stdin: 'temp/symbols',
    stdout: 'short.txt\n',
    timeSeconds: expect.any(Number),
    cpuTimeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
  },
] as const satisfies readonly TestCaseResult[];

const acceptedTestCaseResultsForGuiPythonWindow = [
  {
    testCaseId: 'default',
    decisionCode: 2000,
    exitStatus: 0,
    timeSeconds: expect.any(Number),
    memoryBytes: expect.any(Number),
    outputFiles: [{ path: 'Hello_Window_1.png', data: 'mock-image', encoding: 'base64' }],
  },
] as const satisfies readonly TestCaseResult[];

test.each<
  [string, string, string, Record<string, unknown>, Record<string, string | undefined>, readonly TestCaseResult[]]
>([
  // stdioDebugPreset
  [
    'example/a_plus_b',
    'debug.ts',
    'model_answers/java',
    { stdin: '1 1' },
    {},
    [
      {
        testCaseId: 'debug',
        decisionCode: 2000,
        exitStatus: 0,
        stdin: '1 1',
        stdout: '2\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],

  // stdioJudgePreset
  ['example/a_plus_b', 'judge.ts', 'model_answers/java', {}, {}, acceptedTestCaseResultsForAPlusB],
  ['example/a_plus_b', 'judge.ts', 'model_answers/kotlin', {}, {}, acceptedTestCaseResultsForAPlusB],
  ['example/a_plus_b', 'judge.ts', 'model_answers/python', {}, {}, acceptedTestCaseResultsForAPlusB],
  ['example/a_plus_b', 'judge.ts', 'model_answers.test/java_rename', {}, {}, acceptedTestCaseResultsForAPlusB],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_mrsfe',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1201,
        feedbackMarkdown:
          'ファイルが不足しています。\n次のファイルを追加してから再度提出してください。\n\n- `required.txt`\n',
      },
    ],
  ],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_fpe',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1006,
        feedbackMarkdown: `ソースコード中に禁止された文字列が含まれています。
ソースコードを修正してから再度提出してください。

- 組み込みの \`sum()\` は使わないでください
  - \`main.py\`: \`sum(\`
- 禁止パターン \`/\\bprint\\s*\\(\\s*sum\\b/g\`
  - \`main.py\`: \`print(sum\`
- 禁止文字列 \`some_forbidden_name\`
  - \`main.py\`: \`some_forbidden_name\`
`,
      },
    ],
  ],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_rpe',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1007,
        feedbackMarkdown: `ソースコード中に必要な文字列が含まれていません。
ソースコードを修正してから再度提出してください。

- \`+\` 演算子で2つの整数を足してください
- \`/\\bprint(?:ln)?\\s*\\(/\`
`,
      },
    ],
  ],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_tle',
    {},
    {},
    [
      ...acceptedTestCaseResultsForAPlusB.slice(0, 2),
      {
        testCaseId: '02_large_00',
        decisionCode: 1002,
        exitStatus: 0,
        stdin: '883855166 558951962\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_re',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1001,
        exitStatus: 1,
        stdin: '1 1\n',
        stderr: expect.stringContaining('ZeroDivisionError'),
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],
  [
    'example/a_plus_b',
    'judge.ts',
    'model_answers.test/python_wa',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 2000,
        exitStatus: 0,
        stdin: '1 1\n',
        stdout: '2\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
      {
        testCaseId: '01_small_01',
        decisionCode: 2000,
        exitStatus: 0,
        stdin: '2 3\n',
        stdout: '5\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
      {
        testCaseId: '02_large_00',
        decisionCode: 1000,
        exitStatus: 0,
        stdin: '883855166 558951962\n',
        stdout: '8\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],

  // a_plus_b_file has no judge.ts, so the exercode-problem CLI's judge subcommand applies stdioJudgePreset (like the server).
  [
    'example/a_plus_b_file',
    '../../packages/problem-utils/src/cli/exercodeProblem.ts judge',
    'model_answers/javascript',
    {},
    {},
    acceptedTestCaseResultsForAPlusBFile,
  ],
  [
    'example/a_plus_b_file',
    '../../packages/problem-utils/src/cli/exercodeProblem.ts judge',
    'model_answers.test/javascript_mrofe',
    {},
    {},
    [
      {
        testCaseId: 'example_1',
        decisionCode: 1202,
        exitStatus: 0,
        stdout: '2\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],
  [
    'example/a_plus_b_file',
    '../../packages/problem-utils/src/cli/exercodeProblem.ts judge',
    'model_answers.test/javascript_wa',
    {},
    {},
    [
      ...acceptedTestCaseResultsForAPlusBFile.slice(0, 1),
      {
        testCaseId: 'test_1',
        decisionCode: 1000,
        exitStatus: 0,
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
        outputFiles: [
          { path: 'c_expected.txt', data: '1442807128\n' },
          { path: 'c_received.txt', data: '8\n' },
        ],
      },
    ],
  ],

  // commandJudgePreset without a `test` option compares `.out` like the stdio preset.
  [
    'example/a_plus_b_command',
    'judge.ts',
    'model_answers/python',
    {},
    {},
    [acceptedTestCaseResultsForAPlusB[0], acceptedTestCaseResultsForAPlusB[2]],
  ],
  [
    'example/a_plus_b_command',
    'judge.ts',
    'model_answers.fails/python_wa',
    {},
    {},
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1000,
        exitStatus: 0,
        stdin: '1 1\n',
        stdout: '0\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],

  // llmJudgePreset
  [
    'example/prompt_summary',
    'judge.ts',
    'model_answers/default',
    { model: 'google/gemini-2.5-flash-lite' },
    { GOOGLE_GENERATIVE_AI_API_KEY: process.env.GOOGLE_GENERATIVE_AI_API_KEY },
    [
      {
        testCaseId: '01_small_00',
        decisionCode: expect.any(Number),
        stdin: expect.any(String),
        stdout: expect.any(String),
        timeSeconds: expect.any(Number),
      },
      {
        testCaseId: '02_large_00',
        decisionCode: expect.any(Number),
        stdin: expect.any(String),
        stdout: expect.any(String),
        timeSeconds: expect.any(Number),
      },
    ],
  ],
  [
    'example/prompt_summary',
    'judge.ts',
    'model_answers.test/wa',
    { model: 'google/gemini-2.5-flash-lite' },
    { GOOGLE_GENERATIVE_AI_API_KEY: process.env.GOOGLE_GENERATIVE_AI_API_KEY },
    [
      {
        testCaseId: '01_small_00',
        decisionCode: expect.any(Number),
        stdin: expect.any(String),
        stdout: expect.any(String),
        timeSeconds: expect.any(Number),
      },
    ],
  ],
  [
    'example/prompt_summary',
    'judge.ts',
    'model_answers/default',
    { model: 'google/gemini-2.5-flash-lite' },
    { GOOGLE_GENERATIVE_AI_API_KEY: undefined },
    [
      {
        testCaseId: '01_small_00',
        decisionCode: 1001,
        stdin: expect.any(String),
        stderr:
          "Google Generative AI API key is missing. Pass it using the 'apiKey' parameter or the GOOGLE_GENERATIVE_AI_API_KEY environment variable.",
        timeSeconds: expect.any(Number),
      },
    ],
  ],

  // HTML comparison
  [
    'example/web_page_comparison',
    'judge.ts',
    'model_answers/default',
    {},
    {},
    [
      { testCaseId: 'snapshot_body', decisionCode: 2000 },
      { testCaseId: 'screenshot', decisionCode: 2000 },
    ],
  ],
  [
    'example/web_page_comparison',
    'judge.ts',
    'model_answers.test/wrong_structure',
    {},
    {},
    [{ testCaseId: 'snapshot_body', decisionCode: 1000, feedbackMarkdown: 'HTMLの構造が模範解答と一致しません。' }],
  ],
  [
    'example/web_page_comparison',
    'judge.ts',
    'model_answers.test/wrong_style',
    {},
    {},
    [
      { testCaseId: 'snapshot_body', decisionCode: 2000 },
      {
        testCaseId: 'screenshot',
        decisionCode: 1000,
        feedbackMarkdown: 'スクリーンショットが模範解答と一致しません。',
        outputFiles: [
          { path: 'screenshot_expected.png', data: expect.any(String), encoding: 'base64' },
          { path: 'screenshot_received.png', data: expect.any(String), encoding: 'base64' },
        ],
      },
    ],
  ],
  // startHttpServer
  [
    'example/web_page_weather',
    'judge.ts',
    'model_answers/default',
    {},
    {},
    [
      { testCaseId: '01_h1', decisionCode: 2000 },
      { testCaseId: '02_hr', decisionCode: 2000 },
      { testCaseId: '03_p', decisionCode: 2000 },
    ],
  ],
  [
    'example/web_page_weather',
    'judge.ts',
    'model_answers.test/extra_elements',
    {},
    {},
    [
      { testCaseId: '01_h1', decisionCode: 2000 },
      { testCaseId: '02_hr', decisionCode: 2000 },
      { testCaseId: '03_p', decisionCode: 2000 },
    ],
  ],
  [
    'example/web_page_weather',
    'judge.ts',
    'model_answers.test/wa',
    {},
    {},
    [
      { testCaseId: '01_h1', decisionCode: 2000 },
      { testCaseId: '02_hr', decisionCode: 2000 },
      {
        testCaseId: '03_p',
        decisionCode: 1000,
        feedbackMarkdown: '`p`タグの件数が一致しません。\n4件必要ですが、3件見つかりました。',
      },
    ],
  ],
  [
    'example/file_command_min_length',
    'judge.ts',
    'model_answers/default',
    {},
    {},
    acceptedTestCaseResultsForFileCommand,
  ],
  [
    'example/file_command_min_length',
    'judge.ts',
    'model_answers.test/wa',
    {},
    {},
    [
      {
        testCaseId: 'smallest',
        decisionCode: 1000,
        exitStatus: 0,
        stdin: 'temp/smallest',
        feedbackMarkdown: '期待したファイル名: `readme.txt`',
        stdout: expect.any(String),
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],
  [
    'example/external_build',
    'judge.ts',
    'model_answers/default',
    {},
    {},
    [
      {
        testCaseId: 'external_build',
        decisionCode: 2000,
        exitStatus: 0,
        stdin: '',
        stdout: 'built externally\n',
        timeSeconds: expect.any(Number),
        cpuTimeSeconds: expect.any(Number),
        memoryBytes: expect.any(Number),
      },
    ],
  ],
  [
    'example/model_evaluation_rmsle',
    'judge.ts',
    'model_answers/default',
    {},
    {},
    [
      {
        testCaseId: 'evaluation',
        decisionCode: 2000,
        score: expect.closeTo(0.0558, 4),
        scoreLabel: 'RMSLE',
        feedbackMarkdown:
          '| 指標 | スコア |\n| ---- | ------ |\n| RMSLE | 0.0557601 |\n\n評価件数: 5件\n合格基準: RMSLE ≦ 0.5（達成）\n',
      },
    ],
  ],
  [
    'example/model_evaluation_rmsle',
    'judge.ts',
    'model_answers.fails/missing_rows',
    {},
    {},
    [
      {
        testCaseId: 'evaluation',
        decisionCode: 1000,
        feedbackMarkdown: '`submission.csv`の内容に問題があります。\n\n- `Id`が`4`, `5`の行がありません（不足 2件）\n',
      },
    ],
  ],
  [
    'example/model_evaluation_rmsle',
    'judge.ts',
    'model_answers.fails/wrong_scale',
    {},
    {},
    [
      {
        testCaseId: 'evaluation',
        decisionCode: 1000,
        score: expect.closeTo(2.2985, 4),
        scoreLabel: 'RMSLE',
        feedbackMarkdown:
          '| 指標 | スコア |\n| ---- | ------ |\n| RMSLE | 2.29849 |\n\n評価件数: 5件\n合格基準: RMSLE ≦ 0.5（未達成）\n',
      },
    ],
  ],
  [
    'example/gui_python_window',
    'judge.ts',
    'model_answers/default',
    {},
    { DISPLAY: ':99', MOCK_GUI_SCREENSHOT_PATH: 'Hello_Window_1.png' },
    acceptedTestCaseResultsForGuiPythonWindow,
  ],
  // A run that is still animating at the time limit reaches `test` together with its recording.
  [
    'example/gui_python_window',
    'judge.ts',
    'model_answers/default',
    {},
    {
      DISPLAY: ':99',
      MOCK_GUI_SCREENSHOT_PATH: 'Hello_Window_1.png',
      MOCK_GUI_RECORDING_PATH: 'Hello_Window_1_recording.png',
    },
    [
      {
        ...acceptedTestCaseResultsForGuiPythonWindow[0],
        outputFiles: [
          ...acceptedTestCaseResultsForGuiPythonWindow[0].outputFiles,
          { path: 'Hello_Window_1_recording.png', data: 'mock-animation', encoding: 'base64' },
        ],
      },
    ],
  ],
])(
  '%s %s %s %j',
  { timeout: 60_000, concurrent: true },
  async (cwd, scriptFilename, argsCwd, argsParams, env, expectedTestCaseResults) => {
    // The target files may be changed during the judging, so clone it before testing.
    await fs.promises.mkdir('temp', { recursive: true });
    const tempDir = await fs.promises.mkdtemp(path.join('temp', 'judge_'));
    await fs.promises.cp(cwd, tempDir, { recursive: true });

    // scriptFilename may carry a CLI subcommand (e.g. "../../packages/problem-utils/src/cli/exercodeProblem.ts judge").
    const spawnResult = child_process.spawnSync(
      'bun',
      ['run', ...scriptFilename.split(' '), argsCwd, JSON.stringify(argsParams)],
      {
        cwd: tempDir,
        encoding: 'utf8',
        env: { ...process.env, ...env },
      }
    );

    if (spawnResult.stderr) console.error(spawnResult.stderr);

    const testCaseResults = spawnResult.stdout
      .split('\n')
      .filter((line) => line.startsWith(TEST_CASE_RESULT_PREFIX))
      .map((line) => testCaseResultSchema.parse(JSON.parse(line.slice(TEST_CASE_RESULT_PREFIX.length))));

    if (cwd === 'example/prompt_summary' && env.GOOGLE_GENERATIVE_AI_API_KEY) {
      for (const result of testCaseResults) {
        const required = await fs.promises.readFile(path.join(cwd, 'test_cases', `${result.testCaseId}.out`), 'utf8');
        const accepted =
          (result.stdout?.trim().length ?? 0) < (result.stdin?.trim().length ?? 0) &&
          (result.stdout?.includes(required.trim()) ?? false);
        expect(result.decisionCode).toBe(accepted ? 2000 : 1000);
      }
    }

    if (cwd === 'example/prompt_summary' && env.GOOGLE_GENERATIVE_AI_API_KEY) {
      expect(testCaseResults.length).toBeGreaterThan(0);
      expect(testCaseResults.length).toBeLessThanOrEqual(2);
      expect(testCaseResults.map((result) => result.testCaseId)).toEqual(
        ['01_small_00', '02_large_00'].slice(0, testCaseResults.length)
      );
      expect(testCaseResults.slice(0, -1).every((result) => result.decisionCode === 2000)).toBe(true);
    } else {
      expect(testCaseResults).toEqual(expectedTestCaseResults);
    }
  }
);

test('debug mode derives the isolation check budget from timeLimitMs', { timeout: 150_000 }, async () => {
  await fs.promises.mkdir('temp', { recursive: true });
  const tempDir = await fs.promises.mkdtemp(path.join('temp', 'judge_'));
  await fs.promises.cp('example/long_running', tempDir, { recursive: true });
  // The isolation check copies the problem directory outside the repository and links only
  // `node_modules` directories, so neither the root tsconfig `paths` nor self-reference resolves
  // this package there. Stage a shim package that maps the package entry points to `src/`.
  const shimDir = path.join(tempDir, 'node_modules', '@exercode', 'problem-utils');
  await fs.promises.mkdir(shimDir, { recursive: true });
  await fs.promises.symlink(
    path.resolve('packages/problem-utils/src'),
    path.join(shimDir, 'src'),
    process.platform === 'win32' ? 'junction' : 'dir'
  );
  await fs.promises.writeFile(
    path.join(shimDir, 'package.json'),
    JSON.stringify({
      name: '@exercode/problem-utils',
      type: 'module',
      exports: { '.': './src/index.ts', './presets/*': './src/presets/*.ts' },
    })
  );

  // No cwd argument: debug mode runs the isolation check, then judges every model answer.
  // The synchronous spawn blocks Vitest's timers, so enforce the deadline on the child itself.
  const spawnResult = child_process.spawnSync('bun', ['run', 'judge.ts'], {
    cwd: tempDir,
    encoding: 'utf8',
    timeout: 140_000,
  });

  expect(spawnResult.stderr).toContain('[DEBUG MODE] isolated problem directory check passed');
  expect(spawnResult.status).toBe(0);
});
