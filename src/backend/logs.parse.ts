// job 日志解析：纯函数，无 IO。
//
// GitHub 日志每行形如 `2026-12-04T18:59:06.0416853Z ##[group]Run actions/checkout@v4`。
// 日志本身没有 step 边界，按 step 切分用的是启发式：jobs API 给出每个 step 的 started_at（精确到秒），
// 每行有毫秒级时间戳。规则：
//   1. 行时间已越过下一个 step 的开始秒（>= start + 1s），直接切到下一个 step；
//   2. 行时间落在下一个 step 的开始秒内，只有遇到 step 起始标记才切换：
//      `##[group]Run ...`、`Post job cleanup.`、`Cleaning up orphan processes`；
//   3. 在 `##[start-action]` 与 `##[end-action]` 之间（composite action 内部）的标记不算数。
// 同一秒内没有标记的边界行可能归到前一个 step，这是已知的不精确之处。

import type { LogLine, LogLineKind } from '../shared/types';

export interface ParsedLine extends LogLine {
  tsMs: number | null;
  /** 是否是 step 起始标记（规则 2） */
  marker: boolean;
  /** 所在的 composite action 嵌套深度 */
  depth: number;
}

export interface StepTiming {
  number: number;
  startedAt: string | null;
}

// CSI 序列（颜色等）和 OSC 序列
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const TS_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) ?/;
const CMD_RE = /^##\[(group|endgroup|error|warning|notice|debug)\]/;

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export function parseLogText(raw: string): ParsedLine[] {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows = text.split(/\r?\n/);
  if (rows.length && rows[rows.length - 1] === '') rows.pop();

  const out: ParsedLine[] = [];
  let depth = 0;
  let n = 0;
  for (const row of rows) {
    n++;
    let body = row;
    let tsMs: number | null = null;
    const m = TS_RE.exec(body);
    if (m && m[1]) {
      tsMs = Date.parse(m[1]);
      body = body.slice(m[0].length);
    }
    body = stripAnsi(body);

    // composite action 的嵌套标记只用于计算深度，不输出
    if (body.startsWith('##[start-action')) {
      depth++;
      continue;
    }
    if (body.startsWith('##[end-action')) {
      depth = Math.max(0, depth - 1);
      continue;
    }

    let kind: LogLineKind = 'plain';
    const cmd = CMD_RE.exec(body);
    if (cmd && cmd[1]) {
      kind = cmd[1] as LogLineKind;
      body = body.slice(cmd[0].length);
    } else if (body.startsWith('[command]')) {
      kind = 'command';
      body = body.slice('[command]'.length);
    }

    const marker =
      (kind === 'group' && body.startsWith('Run ')) ||
      (kind === 'plain' && (body === 'Post job cleanup.' || body.startsWith('Cleaning up orphan processes')));

    out.push({ n, kind, text: body, tsMs, marker, depth });
  }
  return out;
}

/** 把解析后的行分配到各个 step。返回 step number → 行；没有任何已开始的 step 时返回空 Map */
export function assignSteps(lines: ParsedLine[], steps: StepTiming[]): Map<number, LogLine[]> {
  const started = steps
    .filter(s => s.startedAt)
    .map(s => ({ number: s.number, startMs: Date.parse(s.startedAt as string) }))
    .filter(s => !Number.isNaN(s.startMs))
    .sort((a, b) => a.number - b.number);

  const result = new Map<number, LogLine[]>();
  if (started.length === 0) return result;
  for (const s of started) result.set(s.number, []);

  let i = 0;
  for (const line of lines) {
    if (line.tsMs !== null) {
      // 规则 1：越过下一个 step 的开始秒，可能一次跳过多个 step
      while (i + 1 < started.length && line.tsMs >= (started[i + 1] as { startMs: number }).startMs + 1000) i++;
      // 规则 2、3：同一秒内遇到顶层起始标记，切到下一个 step
      const next = started[i + 1];
      if (next && line.marker && line.depth === 0 && line.tsMs >= next.startMs) i++;
    }
    const step = started[i] as { number: number };
    (result.get(step.number) as LogLine[]).push({ n: line.n, kind: line.kind, text: line.text });
  }
  return result;
}

export function toLogLines(lines: ParsedLine[]): LogLine[] {
  return lines.map(l => ({ n: l.n, kind: l.kind, text: l.text }));
}
