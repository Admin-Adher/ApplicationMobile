import type { Input, Lang, Result } from './contracts';
import type { SummaryReport } from './summary';
import { followUpInput, summaryView, type SummaryTurn } from './summaryThread';

// Next and Expo install React in different packages. Take the hooks from
// the renderer that owns this UI so a standalone web build needs no root
// node_modules or second React runtime.
type Renderer = {
  useState<T>(initial: T): [T, (next: T | ((prev:T) => T)) => void];
  useEffect(setup: () => () => void, deps: readonly unknown[]): void;
  useRef<T>(value: T): { current:T };
  useMemo<T>(create: () => T, deps: readonly unknown[]): T;
};

type Params = {
  projectId: string;
  lang: Lang;
  report: SummaryReport;
  request: (input: Input, controller: AbortController) => Promise<Result>;
  onDenied: (reason: Error) => void;
};

// The sheet is keyed by account, project and report revision. Nothing is
// persisted between sheets. Dictation and chips can only update the draft.
export function useSummaryThread({ projectId, lang, report, request, onDenied }: Params,
  { useState, useRef, useEffect, useMemo }: Renderer) {
  const view = useMemo(() => summaryView(report, lang), [report, lang]);
  const [draft, write] = useState('');
  const [turns, setTurns] = useState<SummaryTurn[]>([]);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  function stop() {
    const controller = pending.current;
    pending.current = null;
    controller?.abort();
  }
  useEffect(() => stop, [projectId, lang, report]);

  function cancel() {
    stop();
    setBusy(false);
  }
  function setDraft(text: string) {
    if (pending.current) return;
    write(text);
    setError(undefined);
  }
  async function send() {
    const question = draft.trim();
    if (pending.current || !question) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(undefined);
    const timeout = setTimeout(() => {
      if (pending.current !== controller) return;
      cancel();
      setError(new Error('NETWORK'));
    }, 110000);
    controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once:true });
    try {
      const result = await request(followUpInput(projectId, lang, report, turns, question), controller);
      if (pending.current !== controller) return;
      if (!result?.text?.trim() || !Array.isArray(result.sources)) throw new Error('MODEL');
      setTurns(prev => [...prev, { question, result }]);
      write('');
    } catch (reason) {
      if (pending.current !== controller) return;
      const failure = reason instanceof Error ? reason : new Error('NETWORK');
      if (failure.message === 'SESSION' || failure.message === 'FORBIDDEN') {
        write('');
        setTurns([]);
        onDenied(failure);
      } else setError(failure);
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return { view, draft, setDraft, turns, busy, error, send, cancel };
}
