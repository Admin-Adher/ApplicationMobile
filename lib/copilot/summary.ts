import type { Input, Lang, Result } from './contracts';

export type SummaryReport = Result & { siteName?: string; canExport?: boolean };

// A site summary has no free-text, history, file or other form inputs.
export function summaryInput(projectId: string, lang: Lang, day = new Date()): Input {
  if (!projectId.trim() || projectId === 'all') throw new Error('INPUT');
  const two = (n: number) => String(n).padStart(2, '0');
  return { task: 'summary', projectId, lang,
    today: [day.getFullYear(), two(day.getMonth() + 1), two(day.getDate())].join('-') };
}

// Only mounted by a tap on the named site action. Deferring a tick avoids a
// second provider call during React's mount/cleanup/remount checks.
export function loadSummary(
  request: (controller: AbortController) => Promise<SummaryReport>,
  done: (report: SummaryReport) => void,
  fail: (error: unknown) => void,
) {
  const controller = new AbortController();
  let active = true;
  const timeout = setTimeout(() => {
    active = false;
    controller.abort();
    fail(new Error('NETWORK'));
  }, 110000);
  const start = setTimeout(async () => {
    try {
      const report = await request(controller);
      if (!active) return;
      if (!report?.text?.trim() || !Array.isArray(report.sources)) throw new Error('MODEL');
      done(report);
    } catch (error) {
      if (active) fail(error);
    } finally { clearTimeout(timeout); }
  }, 0);
  return () => {
    active = false;
    clearTimeout(start);
    clearTimeout(timeout);
    controller.abort();
  };
}

export function summarySections(text: string) {
  return text.trim().split(/\n\s*\n/).map(part => {
    const [first, ...lines] = part.trim().split('\n');
    if (!lines.length || first.length > 78) return { title: '', body: part.trim() };
    return { title: first.replace(/^#{1,4}\s*|\*\*|\s*:\s*$/g, '').trim(), body: lines.join('\n').trim() };
  });
}
