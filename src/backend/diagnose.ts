// 失败诊断的纯函数部分：annotation 映射、定位到日志行、拼接给 Claude 的失败上下文。无 IO。
//
// 注意：annotation 的 start_line 与我们解析出的 job 日志行号不是同一套编号（实测 346 对 571），
// 所以不按行号对应。runner 输出的 `##[error]xxx` / `##[warning]xxx` 行与 annotation 的 message 文本相同，
// 这里按文本匹配定位；problem matcher 产生的 annotation 在日志里没有对应的 ##[error] 行，定位不到时就不标 step。

import type { Annotation, AnnotationLevel, FailedStepSummary, JobDiagnosis, LogLine, Run } from '../shared/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

const LEVELS: AnnotationLevel[] = ['failure', 'warning', 'notice'];
const MAX_MESSAGE = 2000;

export function mapAnnotation(a: Raw): Annotation {
  const level = LEVELS.includes(a.annotation_level) ? a.annotation_level as AnnotationLevel : 'notice';
  const message = String(a.message ?? '').slice(0, MAX_MESSAGE);
  const out: Annotation = { level, title: String(a.title ?? ''), message };
  // runner 自身的报错 path 是 ".github"，不是真实文件
  const p = typeof a.path === 'string' ? a.path : '';
  if (p && p !== '.github' && !p.startsWith('/') && !p.split('/').includes('..')) {
    out.file = p;
    if (Number.isInteger(a.start_line) && a.start_line > 0) out.fileLine = a.start_line;
  }
  return out;
}

const LEVEL_KIND: Record<AnnotationLevel, LogLine['kind']> = { failure: 'error', warning: 'warning', notice: 'notice' };

/**
 * 按文本把 annotation 定位到日志行和 step。同一条消息出现多次时依次对应，避免全部指向第一处。
 * annotation 的 message 可能是多行，只用第一行比较。
 */
export function locateAnnotations(annotations: Annotation[], byStep: Map<number, LogLine[]>): Annotation[] {
  const candidates: Array<{ step: number; line: LogLine; used: boolean }> = [];
  for (const [step, lines] of byStep) {
    for (const line of lines) {
      if (line.kind === 'error' || line.kind === 'warning' || line.kind === 'notice') candidates.push({ step, line, used: false });
    }
  }
  candidates.sort((a, b) => a.line.n - b.line.n);

  return annotations.map(a => {
    const first = (a.message.split('\n')[0] ?? '').trim();
    if (!first) return a;
    const hit = candidates.find(c => !c.used && c.line.kind === LEVEL_KIND[a.level] && c.line.text.trim() === first)
      ?? candidates.find(c => !c.used && c.line.text.trim() === first);
    if (!hit) return a;
    hit.used = true;
    return { ...a, step: hit.step, line: hit.line.n };
  });
}

const FENCE = '```';

/** 去掉可能闭合代码块的反引号序列，防止日志内容破坏 markdown 结构 */
function fenceSafe(s: string): string {
  return s.replace(/`{3,}/g, m => m.replace(/`/g, "'"));
}

export function buildDiagnosisMarkdown(run: Run, repo: string, jobs: JobDiagnosis[]): string {
  const out: string[] = [];
  out.push(`## CI 失败：${run.name} #${run.runNumber}`);
  out.push('');
  out.push(`- 仓库：${repo}`);
  out.push(`- 分支：${run.branch ?? '（无）'}，提交：${run.headSha.slice(0, 12)}`);
  out.push(`- 触发：${run.event}，第 ${run.runAttempt} 次尝试`);
  out.push(`- 链接：${run.htmlUrl}`);
  if (jobs.length === 0) {
    out.push('', '没有找到失败的 job。');
    return out.join('\n');
  }
  for (const job of jobs) {
    out.push('', `### Job：${job.jobName}（${job.conclusion ?? '未知'}）`);
    const notable = job.annotations.filter(a => a.level !== 'notice');
    if (notable.length) {
      out.push('', '报错与警告：');
      for (const a of notable) {
        const loc = a.file ? ` \`${a.file}${a.fileLine ? `:${a.fileLine}` : ''}\`` : '';
        out.push(`- [${a.level}]${loc} ${a.message.split('\n')[0]}`);
      }
    }
    for (const st of job.failedSteps) {
      out.push('', `失败的 step ${st.number}「${st.name}」日志最后 ${st.tail.length} 行：`, '', FENCE);
      for (const l of st.tail) out.push(fenceSafe(l.text));
      out.push(FENCE);
    }
    if (job.logNote) out.push('', `（${job.logNote}）`);
  }
  out.push('', '请根据以上信息分析失败原因，指出需要修改的文件和位置。');
  return out.join('\n');
}

export const FAILED_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure']);

export function pickFailedSteps(
  steps: Array<{ number: number; name: string; conclusion: string | null }>,
  byStep: Map<number, LogLine[]>,
  all: LogLine[],
  tailLines: number,
): FailedStepSummary[] {
  const failed = steps.filter(s => s.conclusion && FAILED_CONCLUSIONS.has(s.conclusion));
  if (failed.length === 0) {
    // job 失败但没有失败的 step（例如 job 级别超时、启动失败），取整份日志的尾部
    return all.length ? [{ number: 0, name: '整个 job', tail: all.slice(-tailLines) }] : [];
  }
  return failed.map(s => ({ number: s.number, name: s.name, tail: (byStep.get(s.number) ?? []).slice(-tailLines) }));
}
