import type { Input, Lang } from './contracts';
import type { SummaryReport } from './summary';
import { summaryView, type SummaryTurn } from './summaryThread';
import { conversationBudget, mergeTitles, messageInput, type ConversationAction, type ConversationReply, type Thread } from './conversations';
import { planChatPrompt } from './planChat';

// Next and Expo install React in different packages. Take the hooks from
// the renderer that owns this UI.
type Renderer = {
  useState<T>(initial: T): [T, (next: T | ((prev:T) => T)) => void];
  useEffect(setup: () => () => void, deps: readonly unknown[]): void;
  useRef<T>(value: T): { current:T };
  useMemo<T>(create: () => T, deps: readonly unknown[]): T;
};

type Params = {
  projectId: string; lang: Lang; report?: SummaryReport; focus?: Input['focus']; initialDraft?:string; planPage?:number;
  request: (input: Input, controller: AbortController) => Promise<ConversationReply>;
  onDenied: (reason: Error) => void;
  newId: () => string;
};

type HistoryIssue = 'missing'|'conflict'|'offline';
const blank: SummaryReport = { mode:'rules', text:'', sources:[] };

// Mounted with an account, project and sheet-specific key. Drafts and interim
// speech stay on this device. History is read only after an explicit action.
export function useSummaryThread({ projectId, lang, report, request, onDenied, focus, initialDraft, newId, planPage }: Params,
  { useState, useRef, useEffect, useMemo }: Renderer) {
  const view = useMemo(() => summaryView(report ?? blank, lang), [report, lang]);
  const [draft, write] = useState(initialDraft || '');
  const [turns, setTurns] = useState<SummaryTurn[]>([]);
  const [error, setError] = useState<Error | undefined>(undefined);
  // Kept outside the turns so a new chat retains the live balance and
  // loading an old conversation cannot roll it back.
  const [remaining, setRemaining] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(false);
  const [items, setItems] = useState<Thread[]>([]);
  const [selected, select] = useState<Thread | undefined>(undefined);
  // An existing thread owns its own page, even when opened from a different drawing.
  const prompt = planChatPrompt(lang, !selected && !report && focus?.kind === 'plan' ? planPage : undefined, draft);
  const [loading, setLoading] = useState(false);
  const [issue, setIssue] = useState<HistoryIssue | undefined>(undefined);
  const [more, setMore] = useState(false);
  const [older, setOlder] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const retry = useRef<string | null>(null);

  function stop() {
    const controller = pending.current;
    pending.current = null;
    controller?.abort();
  }
  useEffect(() => stop, [projectId, lang, report]);
  function cancel() {
    stop();
    setBusy(false);
    setLoading(false);
  }
  function setDraft(text: string) {
    if (pending.current) return;
    if (text !== draft) retry.current = null;
    write(text);
    setError(undefined);
  }
  function clear() {
    retry.current = null;
    setError(undefined);
    setIssue(undefined);
    select(undefined);
    setTurns([]);
    setOlder(false);
  }
  function fresh() {
    if (pending.current) return;
    clear();
    write('');
    setPanel(false);
  }
  function close() {
    if (busy) return;
    cancel();
    setPanel(false);
  }

  async function run(action: ConversationAction, input?: Input) {
    if (pending.current) return;
    const sending = action.action === 'send';
    const controller = new AbortController();
    pending.current = controller;
    setIssue(undefined);
    if (sending) { setBusy(true); setError(undefined); }
    else setLoading(true);
    const timeout = setTimeout(() => {
      if (pending.current !== controller) return;
      cancel();
      if (sending) setError(new Error('NETWORK'));
      else setIssue('offline');
    }, sending ? 110000 : 30000);
    controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once:true });
    try {
      const data = await request(input ?? {task:'chat', projectId, lang, conversation:action}, controller);
      if (pending.current !== controller) return;
      if (action.action === 'list' && 'items' in data && Array.isArray(data.items)) {
        setItems(prev => action.offset ? mergeTitles(prev,data.items) : data.items);
        setMore(data.more);
      } else if (action.action === 'read' && 'turns' in data && data.thread?.id === action.id) {
        if (action.before !== undefined) {
          if (selected?.version !== data.thread.version) throw new Error('CONFLICT');
          setTurns(prev => [...data.turns,...prev]);
        } else {
          retry.current = null;
          setError(undefined);
          select(data.thread);
          setTurns(data.turns);
          setPanel(false);
        }
        setOlder(data.older);
      } else if (action.action === 'delete' && 'deleted' in data && data.deleted) {
        setItems(prev => prev.filter(row => row.id !== action.id));
        if (selected?.id === action.id) clear();
      } else if (action.action === 'send' && 'text' in data && data.text?.trim() && Array.isArray(data.sources)) {
        const { thread, remaining: balance, limit, ...result } = data;
        if (!thread) throw new Error('UNAVAILABLE');
        if ((action.id && action.id !== thread.id) || thread.version !== action.version + 1) throw new Error('CONFLICT');
        const budget = conversationBudget({remaining:balance,limit});
        if (budget) setRemaining(budget.remaining);
        retry.current = null;
        select(thread);
        setTurns(prev => [...prev, { question: prompt.question, result }]);
        write('');
      } else throw new Error('MODEL');
    } catch (reason) {
      if (pending.current !== controller) return;
      const failure = reason instanceof Error ? reason : new Error('NETWORK');
      if (failure.message === 'SESSION' || failure.message === 'FORBIDDEN') {
        clear();
        setRemaining(undefined);
        setItems([]);
        write('');
        setPanel(false);
        onDenied(failure);
      } else if (failure.message === 'MISSING' || failure.message === 'CONFLICT') {
        setIssue(failure.message === 'MISSING' ? 'missing' : 'conflict');
      } else if (sending) setError(failure);
      else setIssue('offline');
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
        setLoading(false);
      }
    }
  }

  async function send() {
    const question = prompt.question;
    if (pending.current || remaining === 0 || panel || !question || question.length > 4000) return;
    try {
      const key = retry.current ?? newId();
      retry.current = key;
      const input = messageInput(projectId,lang,question,key,selected,report,focus);
      await run(input.conversation!, input);
    } catch { setError(new Error('NETWORK')); }
  }
  function open() {
    if (pending.current) return;
    setPanel(true);
    setItems([]);
    setMore(false);
    void run({action:'list',offset:0});
  }
  function remove(id:string) {
    const item = items.find(row=>row.id === id);
    if (item) void run({action:'delete', id, version:item.version});
  }
  function previous() {
    if (selected && older) void run({action:'read', id:selected.id, before:selected.version-turns.length+1});
  }
  const history = {
    items, selected, panel, loading, issue, more, older, open, close, remove, fresh, previous,
    next:() => { if (more) void run({action:'list', offset:items.length}); },
    resume:(id:string) => { void run({action:'read', id}); },
  };
  return { view, draft, setDraft, turns, busy, error, send, cancel, history, prompt, remaining };
}
