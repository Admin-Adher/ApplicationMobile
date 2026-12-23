import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSummary, summaryInput, summarySections, type SummaryReport } from '../lib/copilot/summary';
import { sheetMetrics, fieldScroll } from '../lib/copilot/keyboard';

describe('Site summary from Today', () => {
  afterEach(() => { vi.useRealTimers(); });
  const result: SummaryReport = { mode: 'model', text: 'Priority', sources: [] };
  it('only requests the selected site with a local civil day, without a question or attachment', () => {
    expect(summaryInput('site', 'fr', new Date(2026, 11, 23, 0, 5))).toEqual({
      projectId: 'site', lang: 'fr', task: 'summary', today: '2026-12-23',
    });
    for (const id of ['all','',' ']) expect(() => summaryInput(id, 'fr')).toThrow('INPUT');
  });
  it('keeps the introduction even when it covers four lines and groups headings with their paragraphs', () => {
    const groups = summarySections('1\n2\n3\n4\n\nPriorités\nContrôler la fenêtre.\n\nProchaine visite\nMardi');
    expect(groups[0]).toEqual({title:'1', body:'2\n3\n4'});
    expect(groups[1]).toEqual({title:'Priorités', body:'Contrôler la fenêtre.'});
    expect(groups[2].body).toBe('Mardi');
  });
  it('starts once per action even after a development mount/unmount cycle', async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => result), done = vi.fn(), fail = vi.fn();
    loadSummary(request,done,fail)();
    const close = loadSummary(request,done,fail);
    await vi.runAllTimersAsync();
    expect(request).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(result);
    expect(fail).not.toHaveBeenCalled();
    close();
  });
  it('abandons late answers on close or project change and does not retry by itself', async () => {
    vi.useFakeTimers();
    let settle!: (report: SummaryReport) => void;
    const pending = new Promise<SummaryReport>(resolve => { settle = resolve; });
    const request = vi.fn((_ctrl: AbortController) => pending), done = vi.fn(), fail = vi.fn();
    const close = loadSummary(request,done,fail);
    await vi.advanceTimersByTimeAsync(1);
    close();
    expect(request.mock.calls[0][0].signal.aborted).toBe(true);
    settle(result);
    await vi.runAllTimersAsync();
    expect(done).not.toHaveBeenCalled();
    expect(fail).not.toHaveBeenCalled();
  });
  it('reports an empty result or timeout instead of presenting a blank report', async () => {
    vi.useFakeTimers();
    const done = vi.fn(), fail = vi.fn();
    loadSummary(async () => ({...result,text:'  '}),done,fail);
    await vi.runAllTimersAsync();
    expect(fail.mock.calls[0][0].message).toBe('MODEL');
    loadSummary(() => new Promise<SummaryReport>(() => {}),done,fail);
    await vi.runAllTimersAsync();
    expect(fail.mock.calls[1][0].message).toBe('NETWORK');
    expect(done).not.toHaveBeenCalled();
  });
});

describe('Keyboard in a mobile sheet', () => {
  it('reserves the obscured region only once with Android resize or a full-window overlay', () => {
    expect(sheetMetrics(806,503,41,48)).toMatchObject({ height:462, bottom:303 });
    expect(sheetMetrics(503,503,41,48)).toMatchObject({ height:462, bottom:0 });
    expect(sheetMetrics(806,null,41,48)).toMatchObject({ height:717, bottom:48 });
  });
  it('leaves room around the active editor for the header and submit button', () => {
    expect(fieldScroll(0,91,354,450,108)).toBe(121);
    expect(fieldScroll(20,91,354,120,108)).toBe(20);
    expect(fieldScroll(70,91,354,70,108)).toBe(41);
    expect(fieldScroll(0,50,98,295,110)).toBe(237);
  });
});
