import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';

const source = readFileSync('vercel-app/app/inspection/InspectionEntry.tsx', 'utf8');
const from = source.indexOf('const refresh=useCallback(');
const to = source.indexOf('useEffect(()=>{\n    if(!open || !enabled)', from);
// Exercise the actual initial effect, cleanup and click handler independently
// of the camera, IndexedDB and the user session.
const handlers = transpileModule(source.slice(from, to), {
  compilerOptions: { target: ScriptTarget.ES2022 },
}).outputText;
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
const granted = { enabled: true, aiAvailable: true, inspections: [] };

function mount(catalogOnDemand = true, clips: unknown[] | null = []) {
  const call = vi.fn().mockResolvedValue(granted);
  const wait = vi.fn().mockResolvedValue(undefined);
  const setAccess = vi.fn(), setMode = vi.fn(), setCatalog = vi.fn();
  let close = () => {};
  const context = {
    AbortController, Error, owner: 'member/org', planId: 'plan', c: [], catalogOnDemand,
    local: [] as unknown[], checking: { current: null }, enabled: false,
    access: 'automatic', setAccess: (value: string) => { context.access = value; setAccess(value); },
    setMode, setMessage: vi.fn(), call, waitForInspectionCatalog: wait,
    listClips: async () => { if (!clips) throw Error('storage'); return clips; },
    setLocal: (value: unknown[]) => { context.local = value; },
    setCatalog: (value: typeof granted | null) => { context.enabled = !!value?.enabled; setCatalog(value); },
    useCallback: (fn: unknown) => fn,
    useEffect: (run: () => () => void) => { close = run(); },
  };
  const open = runInNewContext(handlers + '\nopenInspection;', context) as () => void;
  return { call, wait, open, close, setAccess, setMode, setCatalog };
}

it('does not request catalogs while switching split plans with empty queues', async () => {
  for (let i = 0; i < 4; i++) {
    const view = mount();
    await settle();
    expect(view.wait).not.toHaveBeenCalled();
    expect(view.call).not.toHaveBeenCalled();
    expect(view.setAccess).toHaveBeenLastCalledWith('ready');
    view.close();
  }
});

it('checks server access once per click burst and waits for approval before opening', async () => {
  const view = mount();
  await settle();
  let approve!: (response: typeof granted) => void;
  view.call.mockReturnValueOnce(new Promise(resolve => { approve = resolve; }));
  view.open();
  view.open();
  await settle();
  expect(view.setAccess).toHaveBeenLastCalledWith('checking');
  expect(view.call).toHaveBeenCalledExactlyOnceWith({ action: 'list', planId: 'plan' }, expect.any(AbortSignal));
  expect(view.setMode).not.toHaveBeenCalled();
  approve(granted);
  await settle();
  expect(view.setCatalog).toHaveBeenCalledWith(granted);
  expect(view.setMode).toHaveBeenCalledExactlyOnceWith('home');
  view.close();
});

it('rejects disabled projects and revoked sessions without revealing data', async () => {
  for (const result of [{ ...granted, enabled: false }, Error('FORBIDDEN'), Error('SESSION')]) {
    const view = mount();
    await settle();
    if (result instanceof Error) view.call.mockRejectedValueOnce(result);
    else view.call.mockResolvedValueOnce(result);
    view.open();
    await settle();
    expect(view.setAccess).toHaveBeenLastCalledWith('denied');
    expect(view.setCatalog).toHaveBeenLastCalledWith(null);
    expect(view.setMode).not.toHaveBeenCalled();
    view.close();
  }
});

it('allows a deliberate retry after a network error and ignores a late approval after navigation', async () => {
  const view = mount();
  await settle();
  view.call.mockRejectedValueOnce(Error('NETWORK'));
  view.open();
  await settle();
  expect(view.setAccess).toHaveBeenLastCalledWith('retry');
  let finish!: (response: typeof granted) => void;
  view.call.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  view.open();
  await settle();
  expect(view.call).toHaveBeenCalledTimes(2);
  view.close();
  expect(view.call.mock.calls[1][1].aborted).toBe(true);
  finish(granted);
  await settle();
  expect(view.setMode).not.toHaveBeenCalled();
  expect(view.setCatalog).not.toHaveBeenCalledWith(granted);
});

it('keeps the normal automatic check outside split, for pending uploads and on storage failure', async () => {
  for (const [split, clips] of [[false, []], [true, [{}]], [true, null]] as const) {
    const view = mount(split, clips ? [...clips] : null);
    await settle();
    expect(view.wait).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), !!clips?.length);
    expect(view.call).toHaveBeenCalledOnce();
    expect(view.setCatalog).toHaveBeenCalledWith(granted);
    expect(view.setMode).not.toHaveBeenCalled();
    view.open();
    expect(view.setMode).toHaveBeenCalledWith('home');
    view.close();
  }
});

it('only enables the explicit preview picker, including in browser bundles without process', () => {
  const selector = source.slice(source.indexOf('function splitPicker()'), source.indexOf('export default function InspectionEntry'));
  const check = (search: string, env?: string) => runInNewContext(selector + '\nsplitPicker();', {
    URLSearchParams, window: { location: { search } },
    ...(env ? { process: { env: { NEXT_PUBLIC_VERCEL_ENV: env } } } : {}),
  });
  expect(check('')).toBe(false);
  expect(check('?choose=split')).toBe(false);
  expect(check('?choose=split', 'production')).toBe(false);
  expect(check('?choose=plan', 'preview')).toBe(false);
  expect(check('?choose=split', 'preview')).toBe(true);
});
