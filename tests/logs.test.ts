import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignSteps, parseLogText, stripAnsi } from '../src/backend/logs.parse';

// 结构仿照真实 job 日志（cli/cli 的 build job）：同一秒内多个 step 交界、composite action 嵌套、post 步骤
const LOG = [
  '﻿2026-12-04T18:59:06.0390857Z Current runner version: \'2.338.2\'',
  '2026-12-04T18:59:06.0416853Z ##[group]Runner Image Provisioner',
  '2026-12-04T18:59:06.0422521Z ##[endgroup]',
  '2026-12-04T18:59:06.6831075Z ##[group]Run actions/checkout@v4',
  '2026-12-04T18:59:06.6842873Z ##[endgroup]',
  '2026-12-04T18:59:08.1000000Z Checked out',
  '2026-12-04T18:59:08.1500000Z ##[group]Run ./.github/actions/setup-go',
  '2026-12-04T18:59:08.2000000Z ##[start-action display=Setup;id=x]',
  '2026-12-04T18:59:08.3000000Z ##[group]Run actions/setup-go@v5',
  '2026-12-04T18:59:08.4000000Z \u001b[36;1mgo version\u001b[0m',
  '2026-12-04T18:59:08.5000000Z ##[end-action id=x;outcome=success]',
  '2026-12-04T18:59:20.9252386Z ##[group]Run go test ./...',
  '2026-12-04T18:59:21.0000000Z [command]/usr/bin/go test ./...',
  '2026-12-04T18:59:22.0000000Z ##[error]Process completed with exit code 1.',
  '2026-12-04T18:59:22.1000000Z Post job cleanup.',
  '2026-12-04T18:59:22.2000000Z ##[warning]cache not saved',
  '2026-12-04T18:59:22.3000000Z Cleaning up orphan processes',
  '',
].join('\n');

const STEPS = [
  { number: 1, startedAt: '2026-12-04T18:59:06Z' },  // Set up job
  { number: 2, startedAt: '2026-12-04T18:59:06Z' },  // Check out code（与 step 1 同一秒）
  { number: 3, startedAt: '2026-12-04T18:59:08Z' },  // Set up Go（composite）
  { number: 4, startedAt: '2026-12-04T18:59:20Z' },  // Run tests
  { number: 5, startedAt: null },                    // 被跳过的 step
  { number: 13, startedAt: '2026-12-04T18:59:22Z' }, // Post Set up Go
  { number: 15, startedAt: '2026-12-04T18:59:22Z' }, // Complete job
];

test('stripAnsi 去掉颜色和 OSC 序列', () => {
  assert.equal(stripAnsi('\u001b[36;1mgo\u001b[0m \u001b]8;;http://x\u0007link\u001b]8;;\u0007'), 'go link');
});

test('parseLogText：去 BOM、时间戳、ANSI，识别行类型，跳过 start/end-action', () => {
  const lines = parseLogText(LOG);
  assert.equal(lines.length, 15);
  assert.deepEqual(lines[0], { n: 1, kind: 'plain', text: "Current runner version: '2.338.2'", tsMs: Date.parse('2026-12-04T18:59:06.0390857Z'), marker: false, depth: 0 });
  assert.equal(lines[1]?.kind, 'group');
  assert.equal(lines[1]?.text, 'Runner Image Provisioner');
  const byText = (t: string) => lines.find(l => l.text === t);
  assert.equal(byText('go version')?.depth, 1);
  assert.equal(byText('Run actions/setup-go@v5')?.marker, true);
  assert.equal(byText('/usr/bin/go test ./...')?.kind, 'command');
  assert.equal(byText('Process completed with exit code 1.')?.kind, 'error');
  assert.equal(byText('cache not saved')?.kind, 'warning');
  // 行号保留原始位置（start-action 行虽然不输出，也占行号）
  assert.equal(byText('Run go test ./...')?.n, 12);
});

test('assignSteps：按时间和起始标记切分 step', () => {
  const byStep = assignSteps(parseLogText(LOG), STEPS);
  const texts = (n: number) => (byStep.get(n) ?? []).map(l => l.text);
  assert.deepEqual(texts(1), ["Current runner version: '2.338.2'", 'Runner Image Provisioner', '']);
  assert.deepEqual(texts(2), ['Run actions/checkout@v4', '', 'Checked out']);
  // composite action 内部的 "Run ..." 不会切出新 step
  assert.deepEqual(texts(3), ['Run ./.github/actions/setup-go', 'Run actions/setup-go@v5', 'go version']);
  assert.deepEqual(texts(4), ['Run go test ./...', '/usr/bin/go test ./...', 'Process completed with exit code 1.']);
  assert.equal(byStep.has(5), false);
  assert.deepEqual(texts(13), ['Post job cleanup.', 'cache not saved']);
  assert.deepEqual(texts(15), ['Cleaning up orphan processes']);
});

test('assignSteps：没有已开始的 step 时返回空', () => {
  assert.equal(assignSteps(parseLogText(LOG), [{ number: 1, startedAt: null }]).size, 0);
});

test('assignSteps：日志跨过多个 step 时一次跳过', () => {
  const log = [
    '2026-01-01T00:00:00.1Z a',
    '2026-01-01T00:00:30.1Z b',
  ].join('\n');
  const byStep = assignSteps(parseLogText(log), [
    { number: 1, startedAt: '2026-01-01T00:00:00Z' },
    { number: 2, startedAt: '2026-01-01T00:00:10Z' },
    { number: 3, startedAt: '2026-01-01T00:00:20Z' },
  ]);
  assert.deepEqual(byStep.get(1)?.map(l => l.text), ['a']);
  assert.deepEqual(byStep.get(2), []);
  assert.deepEqual(byStep.get(3)?.map(l => l.text), ['b']);
});
