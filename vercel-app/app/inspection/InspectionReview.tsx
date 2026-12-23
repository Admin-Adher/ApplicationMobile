'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { inspectionSourceWarnings, matchInspection } from '../../lib/inspection-matching';
import type {
  CreatedInspectionReserve, InspectionDetail, InspectionItem, InspectionLanguage,
} from '../../lib/inspection-types';
import PlanLocator from './PlanLocator';
import { clipTime, inspectFrame, snapshot } from './review-frame';
import FindingEditor, { findingIssue, FindingSummary, type FieldIssue } from './FindingEditor';
import { findingCopy } from './finding-copy';
import { clock, mergeFindings, newFinding, reviewMatch, revise } from './review-model';
import { reviewCopy } from './review-copy';
import { reviewModeCopy } from './review-mode-copy';
import { chooseSuggestion, decisionOf, evidenceCopy, recordEdit } from './review-evidence';
import ProposalReader, { type ReaderAction, type ReaderPanel } from './ProposalReader';
import { readerCopy, selectionOf } from './review-reader-copy';
import styles from './InspectionReview.module.css';

export type InspectionReviewProps = {
  detail: InspectionDetail;
  language: InspectionLanguage;
  onSave: (items: InspectionItem[]) => Promise<void>;
  onAnalyze: (items: InspectionItem[], dirty: boolean) => Promise<InspectionDetail>;
  analysisPending?: boolean;
  onResume?: () => void;
  onCommit: (items: InspectionItem[], photos: Map<string, Blob>, draft: InspectionItem[],
    onDraftSaved: () => void) => Promise<CreatedInspectionReserve[]>;
  onClose: () => void;
};

type MediaTab = 'video' | 'snapshot' | 'location';
type DialogMode = 'confirm' | 'merge' | 'remove' | 'leave' | 'analyze';
type Frame = { at: number; photo: Blob | null };
type Budget = NonNullable<InspectionDetail['aiBudget']>;

// Older viewers counted video launches. Never convert that count to neurons.
function availableBudget(value: InspectionDetail['aiBudget']) {
  if (!value || !Number.isFinite(value.used) || value.used < 0 ||
      !Number.isFinite(value.limit) || value.limit <= 0 ||
      !Number.isFinite(value.remaining) || value.remaining < 0 || value.remaining > value.limit ||
      typeof value.blocked !== 'boolean') return null;
  return value;
}

function budgetBlock(budget: Budget | null) {
  if (!budget) return 'unmeasured';
  if (budget.used >= budget.limit) return 'quota';
  if (budget.blocked || budget.remaining === 0) return 'insufficient';
  return null;
}

function BudgetMeter({ budget, language }: { budget: Budget; language: InspectionLanguage }) {
  const m = reviewModeCopy(language);
  const format = new Intl.NumberFormat(language, { maximumFractionDigits: 2 });
  const value = format.format(budget.used) + ' / ' + format.format(budget.limit) + ' ' + m.neurons;
  const when = budget.measuredAt ? new Date(budget.measuredAt) : null;
  const timestamp = when && Number.isFinite(when.getTime()) ? when : null;
  return (
    <div className={styles.budget} data-testid="review-ai-budget" data-estimated={!!budget.estimated}>
      <div>
        <strong>{m.dailyBudget}</strong>
        <span>{value}</span>
      </div>
      <div>
        <progress value={Math.min(budget.used, budget.limit)} max={budget.limit} aria-label={m.dailyBudget}
          aria-valuetext={value} />
        {(budget.estimated || timestamp) && <small>
          {budget.estimated ? m.estimated : m.measured}
          {timestamp && <time dateTime={timestamp.toISOString()}> · {timestamp.toLocaleTimeString(language, {
            hour: '2-digit', minute: '2-digit',
          })}</time>}
        </small>}
      </div>
    </div>
  );
}

const paths = {
  close: 'M6 6l12 12M6 18 18 6',
  check: 'm4 12 5 5L20 6',
  previous: 'm14 6-6 6 6 6',
  next: 'm10 6 6 6-6 6',
  add: 'M12 5v14M5 12h14',
  camera: 'M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  video: 'M3 6h12v12H3z M15 10l6-3v10l-6-3',
  snapshot: 'M3 4h18v16H3z M3 17l5-5 3 3 5-6 5 6 M8 8h1',
  location: 'M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0 M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  merge: 'M5 19v-3c0-5 7-3 7-8V3m7 16v-3c0-5-7-3-7-8M8 7l4-4 4 4',
  remove: 'M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15 M10 10v7m4-7v7',
  warning: 'M12 3 2 21h20L12 3z M12 10v4m0 3v.2',
  manual: 'm4 16 12-12 4 4L8 20l-5 1z M13 7l4 4',
  ai: 'M10 4l2.4 6.6L19 13l-6.6 2.4L10 22l-2.4-6.6L1 13l6.6-2.4z M19 2v6 M16 5h6',
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.85" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function Photo({ blob, alt }: { blob: Blob; alt: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  return url ? <img src={url} alt={alt} /> : null;
}

function Prompt({ title, children, busy, onCancel }: {
  title: string; children: ReactNode; busy: boolean; onCancel: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    node?.showModal();
    return () => { node?.close(); };
  }, []);
  return (
    <dialog className={styles.prompt} ref={ref} aria-label={title} onCancel={event => {
      event.preventDefault();
      if (!busy) onCancel();
    }}>
      <h3>{title}</h3>
      {children}
    </dialog>
  );
}

export default function InspectionReview(props: InspectionReviewProps) {
  return <ReviewSession key={props.detail.id} {...props} />;
}

function ReviewSession({ detail, language, onSave, onAnalyze, analysisPending, onResume, onCommit, onClose }: InspectionReviewProps) {
  const t = useMemo(() => reviewCopy(language), [language]);
  const m = useMemo(() => reviewModeCopy(language), [language]);
  const e = useMemo(() => evidenceCopy(language), [language]);
  const { context, videoUrl } = detail;
  const { plan, companies } = context;
  const [created, setCreated] = useState<CreatedInspectionReserve[] | null>(null);
  const [waiting, setWaiting] = useState(false);
  const committed = detail.status === 'committed' || created !== null;
  const readonly = committed || waiting;
  const numbers = created ?? detail.created;
  const [items, setItems] = useState<InspectionItem[]>(() => detail.items);
  const [lastSaved, setLastSaved] = useState(detail.items);
  const copy = useMemo(() => readerCopy(language), [language]);
  const firstAI = detail.status === 'review' && (
    detail.items.find(row => row.source === 'ai' && selectionOf(row) === 'pending')
    ?? detail.items.find(row => row.source === 'ai')
  );
  const [activeId, setActiveId] = useState((firstAI || detail.items[0])?.id ?? '');
  const [view, setView] = useState<'workspace' | 'reader' | 'editor' | 'media'>(firstAI ? 'reader' : 'workspace');
  const f = useMemo(() => findingCopy(language), [language]);
  const [initialIssue, setInitialIssue] = useState<FieldIssue | null>(null);
  const [snapshotAtOpen, setSnapshotAtOpen] = useState<{ row: InspectionItem; dirty: boolean; notice: string } | null>(null);
  const [pointsAccepted, setPointsAccepted] = useState(false);
  const [panel, setPanel] = useState<ReaderPanel | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [tab, setTab] = useState<MediaTab>('video');
  const [showPlan, setShowPlan] = useState(false);
  const [prompt, setPrompt] = useState<DialogMode | null>(null);
  const [mergeId, setMergeId] = useState('');
  const [busy, setBusy] = useState<'save' | 'commit' | 'analyze' | 'frame' | null>(null);
  const [aiMode, setAiMode] = useState(!!firstAI);
  const [analysis, setAnalysis] = useState<InspectionDetail | null>(null);
  const [analysisError, setAnalysisError] = useState(() => detail.error === 'ai_failed' ? m.analysisError :
    detail.error === 'ai_timeout' ? m.timeout : '');
  const [added, setAdded] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [dirty, setDirty] = useState(false);
  const [videoFailed, setVideoFailed] = useState(!videoUrl);
  const [frames, setFrames] = useState(new Map<string, Frame>());
  const [clipReady, setClipReady] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const decoder = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const warnings = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const initialTime = useRef((firstAI || detail.items[0])?.at ?? 0);
  const frameCache = useRef(frames);
  const current = items.find(row => row.id === activeId);
  const activeIndex = items.findIndex(row => row.id === activeId);
  const selected = items.filter(row => row.selected);
  const activeFrame = current ? frameOf(current) : undefined;
  const other = items.find(item => item.id === mergeId && item.id !== current?.id);
  const combined = current && other ? mergeFindings(current, other) : null;
  const proposals = items.filter(row => row.source === 'ai');
  const counts = { pending: 0, accepted: 0, edited: 0, rejected: 0 };
  for (const proposal of proposals) {
    counts[selectionOf(proposal)]++;
    if (proposal.wasEdited || decisionOf(proposal) === 'edited') counts.edited++;
  }
  const selectable = items.length - counts.rejected;
  const decision = current?.source === 'ai' ? decisionOf(current) : null;
  const reading = view === 'reader' && !!decision && !readonly && busy !== 'analyze';
  const sheetOpen = view === 'editor' && !!current && !readonly;
  const editing = sheetOpen || (view === 'media' && !!current && !readonly);
  const checkPoints = selected.some(row=>!row.pointVerified);
  const evidence = current?.source === 'ai' ? current.evidence : undefined;
  const speechAt = evidence?.speechAt;
  const recordedZone = evidence ? detail.zones.reduce((active, z, i) => z.at <= evidence.at ? i : active, -1) : -1;
  // The chosen report photo can change. Reuse it until then, and keep at most
  // one additional original frame in memory, even on a long list of proposals.
  const preview = evidence && [...frames.values()].find(frame => frame.at === evidence.at && frame.photo);
  const ai = analysis ?? detail;
  const safeToLeave = busy === 'analyze' && !!analysisPending;
  const budget = availableBudget(ai.aiBudget);
  const blocked = items.length >= 20 ? 'limit' : ai.aiAttemptsRemaining === 0 ? 'attempts' :
    budgetBlock(budget) ?? (!ai.aiAvailable || !videoUrl ? 'video' : null);
  const sourceLabel = (item: InspectionItem) => m[item.source ?? 'legacy'];
  const failureMessage = (error: unknown, fallback: string) => {
    if (error instanceof TypeError) return m.network;
    switch (error instanceof Error ? error.message : '') {
      case 'CONFLICT': return m.conflict;
      case 'NETWORK': return m.network;
      case 'SESSION': return m.session;
      case 'FORBIDDEN': return m.forbidden;
      case 'SAVE': return t.saveError;
      case 'TIMEOUT': return fallback === m.analysisError ? m.timeout : fallback;
      case 'LIMIT': return m.limit;
      default: return fallback;
    }
  };

  // Use one separate decoder for all thumbnails. User playback must not jump
  // as the next card is prepared. Only the timestamps drive this work.
  const signature = JSON.stringify([
    ...items.map(item => [item.id, item.at]),
    ...(evidence && evidence.at !== current?.at ? [['original', evidence.at]] : []),
  ]);
  useEffect(() => {
    const video = decoder.current;
    if (!video || !videoUrl) return;
    const pending = JSON.parse(signature) as [string, number][];
    const controller = new AbortController();
    const { signal } = controller;
    async function run(target: HTMLVideoElement) {
      for (const [id, at] of pending) {
        if (signal.aborted) return;
        const cached = frameCache.current.get(id);
        if (cached?.at === at && cached.photo) continue;
        if (id === 'original' && [...frameCache.current.values()].some(frame => frame.at === at && frame.photo)) continue;
        const photo = await inspectFrame(target, at, signal).catch(() => null);
        if (signal.aborted) return;
        const latest = frameCache.current.get(id);
        if (latest?.at !== at || !latest.photo) remember(id, { at, photo });
      }
    }
    void run(video);
    return () => controller.abort();
  }, [signature, videoUrl]);

  useEffect(() => {
    if (safeToLeave || (!dirty && !busy)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, busy, safeToLeave]);

  const close = useCallback(() => {
    if (safeToLeave) { onClose(); return; }
    if (inFlight.current) return;
    if (prompt) setPrompt(null);
    else if (panel) setPanel(null);
    else if (editing) {
      player.current?.pause();
      setProblem('');
      setSnapshotAtOpen(null);
      setView(decision && aiMode ? 'reader' : 'workspace');
    } else if (dirty) { setProblem(''); setPrompt('leave'); }
    else onClose();
  }, [safeToLeave, prompt, panel, editing, dirty, onClose, decision, aiMode]);

  // The Android back button and Escape follow the same rules as the close button.
  // Consume the event even when locked so the host cannot unmount an active save.
  useEffect(() => {
    function back(event: Event) {
      if (document.querySelector('dialog[data-testid="finding-company-picker"][open]')) return;
      if (event instanceof KeyboardEvent && (event.key !== 'Escape' || event.isComposing || document.fullscreenElement)) return;
      event.preventDefault();
      if (!(event instanceof KeyboardEvent && event.repeat)) close();
    }
    window.addEventListener('inspection.back', back);
    window.addEventListener('keydown', back);
    return () => {
      window.removeEventListener('inspection.back', back);
      window.removeEventListener('keydown', back);
    };
  }, [close]);

  useEffect(() => {
    if (reading || editing) return;
    const target = rail.current?.querySelector<HTMLElement>('[data-current="true"]');
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    editor.current?.scrollTo({ top: 0 });
  }, [activeId, editing, reading]);

  function remember(id: string, frame: Frame) {
    const next = new Map(frameCache.current);
    next.set(id, frame);
    frameCache.current = next;
    setFrames(next);
  }

  function frameOf(item: InspectionItem) {
    const frame = frames.get(item.id);
    return frame?.at === item.at ? frame : undefined;
  }

  const matched = useMemo(() => new Map(items.map(item => {
    const result = reviewMatch(item, context, language);
    // Compare draft findings separately so their IDs never become persisted
    // plan reserve references. All merges remain explicit.
    const peers = items.filter(peer => peer.id !== item.id && decisionOf(peer) !== 'rejected');
    const nearby = matchInspection(item, { ...context, existing: peers }, language).duplicateIds;
    const changed = Boolean(result.companyId && result.companyId !== item.companyId);
    const sourceWarnings = inspectionSourceWarnings(item.warnings).filter(message =>
      !item.pointVerified || message !== t.locationCheck);
    return [item.id, {
      warnings: [...new Set([...sourceWarnings, ...result.warnings, ...(changed ? [t.otherChoice] : [])])],
      duplicates: result.duplicateIds,
      peers: peers.filter(peer => nearby.includes(peer.id)),
    }] as const;
  })), [items, context, language, t]);

  const alerts = current && matched.get(current.id);
  const hasWarnings = (item: InspectionItem) => {
    const match = matched.get(item.id);
    return !!match?.warnings.length || !!match?.duplicates.length || !!match?.peers.length;
  };
  function blocker(item: InspectionItem) {
    const issue = findingIssue(item, detail, language);
    if (issue) return issue.message;
    if (hasWarnings(item) && !item.confirmed) return t.checkWarning;
    if (!frameOf(item)?.photo) return t.checkFrame;
    return '';
  }

  function markChanged() {
    setNotice('');
    setProblem('');
    setDirty(true);
  }

  function markSaved() {
    setLastSaved(items);
    setDirty(false);
    setNotice(t.saved);
  }

  function updated(row: InspectionItem, changes: Partial<InspectionItem>) {
    return recordEdit(row, revise(row, changes, context, language), lastSaved.find(saved => saved.id === row.id));
  }

  function edit(changes: Partial<InspectionItem>) {
    if (readonly || !current || inFlight.current) return;
    const id = current.id;
    setItems(rows => rows.map(row => row.id === id ? updated(row, changes) : row));
    markChanged();
  }

  function flag(id: string | null, change: Pick<InspectionItem, 'selected'> | Pick<InspectionItem, 'confirmed'>) {
    if (readonly || inFlight.current) return;
    setItems(rows => rows.map(row => {
      if (id ? row.id !== id : decisionOf(row) === 'rejected') return row;
      return 'selected' in change ? chooseSuggestion(row, change.selected) : { ...row, ...change };
    }));
    markChanged();
  }

  function rejectSuggestion() {
    if (readonly || !current || current.source !== 'ai' || inFlight.current) return;
    setItems(rows => rows.map(row => row.id === current.id ? chooseSuggestion(row, false, decision !== 'rejected') : row));
    markChanged();
  }

  function seek(time: number, play = false) {
    initialTime.current = time;
    const video = player.current;
    setTab('video');
    if (!video || video.readyState < 1) return;
    video.pause();
    video.currentTime = clipTime(video, time);
    if (play) void video.play().catch(() => undefined);
  }

  function activate(row: InspectionItem) {
    setProblem('');
    setActiveId(row.id);
    seek(row.at);
    scroll.current?.scrollTo({ top: 0 });
  }

  function replayEvidence(at: number, play: boolean) {
    seek(at, play);
    if (reading || editing) setView('media');
    requestAnimationFrame(() => {
      player.current?.focus({ preventScroll: true });
      player.current?.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
  }

  function showItem(row: InspectionItem) {
    if (inFlight.current) return;
    setPanel(null);
    setAiMode(row.source === 'ai');
    setView(row.source === 'ai' ? 'reader' : 'workspace');
    activate(row);
  }

  function showProposal() {
    const next = current?.source === 'ai' ? current :
      proposals.find(row => selectionOf(row) === 'pending') ?? proposals[0];
    if (next) showItem(next);
  }

  function openEditor(row: InspectionItem, issue: FieldIssue | null = null) {
    if (readonly || inFlight.current) return;
    player.current?.pause();
    setPanel(null);
    setProblem('');
    setInitialIssue(issue);
    setSnapshotAtOpen({row, dirty, notice});
    setView('editor');
  }

  function undoEditor() {
    if (!snapshotAtOpen || inFlight.current || snapshotAtOpen.row.id !== activeId) return;
    const {row, dirty: wasDirty, notice: previous} = snapshotAtOpen;
    setItems(rows => rows.map(existing => existing.id === row.id ? row : existing));
    setNotice(previous);
    setDirty(wasDirty);
    close();
  }

  function readerAction(action: ReaderAction) {
    if (!current || inFlight.current) return;
    switch (action) {
      case 'close': close(); break;
      case 'save': void save(); break;
      case 'edit': openEditor(current); break;
      case 'location':
        player.current?.pause();
        setShowPlan(true);
        setTab('location');
        setView('media');
        requestAnimationFrame(() => {
          stage.current?.scrollTo({ top: 0 });
          scroll.current?.scrollTo({ top: 0 });
          stage.current?.focus({ preventScroll: true });
        });
        break;
      case 'video': replayEvidence(current.at, true); break;
      case 'reject': rejectSuggestion(); break;
      case 'accept':
        if (selectionOf(current) === 'rejected') return;
        if (!current.selected && !current.confirmed && (alerts?.duplicates.length || alerts?.peers.length)) {
          setAcknowledged(false);
          setPanel('verify');
        } else flag(current.id, { selected: !current.selected });
        break;
      default: setPanel(action);
    }
  }

  function keepReviewed() {
    if (panel !== 'verify' || !acknowledged || !current || inFlight.current) return;
    setItems(rows => rows.map(row => row.id === current.id
      ? { ...chooseSuggestion(row, true), confirmed: true } : row));
    markChanged();
    setPanel(null);
  }

  function add() {
    if (items.length >= 20 || inFlight.current || readonly) return;
    if (editing) { setView('workspace'); setAiMode(false); }
    const row = newFinding(detail, player.current?.currentTime ?? 0);
    setItems(rows => [...rows, row]);
    activate(row);
    markChanged();
  }

  async function takePhoto() {
    const video = player.current;
    if (!video || !current || readonly || inFlight.current) return;
    inFlight.current = true;
    setBusy('frame');
    video.pause();
    const at = Math.min(detail.duration, Math.round(video.currentTime * 100) / 100);
    try {
      const photo = await snapshot(video);
      if (evidence && preview && evidence.at !== at) remember('original', preview);
      remember(current.id, { at, photo });
      const zoneFor = (at: number) => detail.zones.reduce((active, z, i) => z.at <= at ? i : active, 0);
      const changes = zoneFor(at) === zoneFor(current.at) ? { at } : {
        at, warnings: [...new Set([...current.warnings, t.locationCheck])],
      };
      setItems(rows => rows.map(row => row.id === current.id ? updated(row, changes) : row));
      markChanged();
      setTab('snapshot');
    } catch { setProblem(t.frameFailed); }
    finally { inFlight.current = false; setBusy(null); }
  }

  function resolveRemoval() {
    if (readonly || !current || inFlight.current) return;
    if (prompt === 'merge' && (!other || !combined)) return;
    const removeId = prompt === 'merge' ? mergeId : current.id;
    const rows = items.filter(row => row.id !== removeId).map(row =>
      row.id === current.id && combined ? updated(row, combined) : row);
    setItems(rows);
    const next = rows.find(row => row.id === current.id) ?? rows[Math.min(activeIndex, rows.length - 1)];
    if (editing) {
      setSnapshotAtOpen(null);
      setView(next?.source === 'ai' && aiMode ? 'reader' : 'workspace');
      if (next?.source !== 'ai') setAiMode(false);
    }
    if (next) activate(next);
    else { setActiveId(''); setTab('video'); }
    const cache = new Map(frameCache.current);
    cache.delete(removeId);
    frameCache.current = cache;
    setFrames(cache);
    markChanged();
    setPrompt(null);
  }

  async function save(leave = false, finishEditor = false) {
    if (readonly || inFlight.current) return;
    inFlight.current = true;
    setBusy('save');
    setProblem('');
    try {
      await onSave(items);
      markSaved();
      if (sheetOpen && current) {
        setSnapshotAtOpen(finishEditor ? null : {row:current,dirty:false,notice:t.saved});
        if (finishEditor) setView(decision && aiMode ? 'reader' : 'workspace');
      }
      if (leave) { setPrompt(null); onClose(); }
    } catch (error) { setProblem(failureMessage(error, t.saveError)); }
    finally { inFlight.current = false; setBusy(null); }
  }

  async function analyze() {
    if (readonly || !aiMode || prompt !== 'analyze' || blocked || inFlight.current) return;
    inFlight.current = true;
    setView('workspace');
    setBusy('analyze');
    setPrompt(null);
    setProblem('');
    setAnalysisError('');
    setAdded(null);
    try {
      const result = await onAnalyze(items, dirty);
      // Never replace an in-progress field, a previously amended suggestion or
      // its cached photo with a normalized server copy. Only append new IDs.
      const previous = new Set(items.map(item => item.id));
      if (result.id !== detail.id || !['review', 'failed'].includes(result.status)) throw Error('CONFLICT');
      setAnalysis(result);
      if (!items.every(item => result.items.some(row => row.id === item.id))) throw Error('CONFLICT');
      setLastSaved(result.items);
      if (result.status === 'failed' || result.error) {
        // A provider rate limit can also return ai_quota while the day's budget is positive.
        if (!budgetBlock(availableBudget(result.aiBudget))) {
          setAnalysisError(result.error === 'ai_timeout' ? m.timeout : m.analysisError);
        }
      } else {
        const appended = result.items.filter(item => !previous.has(item.id));
        setItems([...items, ...appended]);
        setAdded(appended.length);
        const firstNew = appended.find(item => item.source === 'ai');
        if (firstNew) {
          activate(firstNew);
          setView('reader');
        }
        else if (!current && appended.length) activate(appended[0]);
      }
      setDirty(false);
      setNotice(t.saved);
    } catch (error) {
      if (error instanceof Error && error.message === 'PENDING') {
        // The draft is saved but the server may have claimed this version.
        // Read its current status before permitting another write.
        setDirty(false);
        setWaiting(true);
      } else setAnalysisError(failureMessage(error, m.analysisError));
    } finally { inFlight.current = false; setBusy(null); }
  }

  function checkSelection() {
    if (!selected.length || inFlight.current || readonly) return;
    setPanel(null);
    const incomplete = selected.find(row => blocker(row));
    if (incomplete) {
      activate(incomplete);
      const message = blocker(incomplete);
      if (message === t.checkFrame) {
        setView('media');
        setProblem(message);
      } else {
        const issue = findingIssue(incomplete, detail, language);
        openEditor(incomplete, issue ?? {step:'check',field:'ack',message});
      }
      return;
    }
    player.current?.pause();
    setProblem('');
    setPointsAccepted(false);
    setPrompt('confirm');
  }

  async function submit() {
    if (inFlight.current || readonly || !selected.length || prompt !== 'confirm' || (checkPoints && !pointsAccepted)) return;
    const photos = new Map<string, Blob>();
    for (const row of selected) {
      const blob = frameOf(row)?.photo;
      if (!blob || blocker(row)) { setPrompt(null); checkSelection(); return; }
      photos.set(row.id, blob);
    }
    inFlight.current = true;
    setBusy('commit');
    setProblem('');
    try {
      const approved = selected.map(row => ({
        ...row, confirmed: true, pointVerified: true, title: row.title.trim(), description: row.description.trim(),
      }));
      const result = await onCommit(approved, photos, items, markSaved);
      setItems(approved);
      setCreated(result);
      setDirty(false);
      setNotice('');
      setPrompt(null);
      activate(approved.find(row => row.id === activeId) ?? approved[0]);
    } catch (error) { setProblem(failureMessage(error, t.commitError)); }
    finally { inFlight.current = false; setBusy(null); }
  }

  const companyName = (item: InspectionItem) => companies.find(c => c.id === item.companyId)?.name;
  const numberOf = (item: InspectionItem) => numbers.find(r => r.itemId === item.id)?.number;
  const currentNumber = current && numberOf(current);
  const zoneIndex = detail.zones.reduce((active, z, i) => z.at <= elapsed ? i : active, 0);
  const modalTitle = prompt === 'remove' ? t.removeInfo : prompt === 'merge' ? t.merge :
    prompt === 'confirm' ? t.confirmTitle : prompt === 'analyze' ? m.consentTitle : m.leave;

  const analysisControls = (
    <section className={styles.analysis} aria-label={m.aiMode}>
      <div>
        {budget && <BudgetMeter budget={budget} language={language} />}
        <div role="status">
          {busy === 'analyze' ? (safeToLeave ? m.pending : m.analyzing) : added != null && (
            <span data-testid="review-ai-result">{added ? m.proposed + ' · ' + added : m.empty}</span>
          )}
        </div>
        {proposals.length > 0 && (
          <div className={styles.reviewCounts} data-testid="review-decisions" role="group" aria-label={e.review}>
            <span>{e.pendingCount} <b>{counts.pending}</b></span>
            <span>{e.acceptedCount} <b>{counts.accepted}</b></span>
            <span>{e.editedCount} <b>{counts.edited}</b></span>
            <span>{e.rejectedCount} <b>{counts.rejected}</b></span>
          </div>
        )}
        {analysisError && <p role="alert" data-testid="review-ai-error">{analysisError}</p>}
        {blocked && <p data-testid="review-ai-blocked" data-reason={blocked}>{m[blocked]}</p>}
      </div>
      {!reading && !!proposals.length && <button type="button" className={styles.primary} data-testid="review-proposals" onClick={showProposal} disabled={!!busy}>
        {m.proposals} ({proposals.length})
      </button>}
      {!blocked && <button type="button" data-testid="review-analyze" className={proposals.length ? undefined : styles.primary} disabled={!!busy}
        onClick={() => {
          player.current?.pause();
          setPanel(null);
          setPrompt('analyze');
        }}>
        <Icon name="ai" />{busy === 'analyze' ? t.processing : analysisError ? m.retry : proposals.length || added != null ? m.again : m.analyze}
      </button>}
    </section>
  );
  const evidenceControls = evidence && (
      <>
        <button type="button" className={styles.replay} data-testid="review-replay" disabled={!!busy || videoFailed}
          onClick={() => replayEvidence(evidence.at, evidence.source === 'speech')}>
          <span className={styles.preview}>
            {preview?.photo ? <Photo key={evidence.at} blob={preview.photo} alt="" /> : <Icon name="snapshot" />}
          </span>
          <span>
            <strong>{e[evidence.source]}{evidence.checked && <small>{e.checked}</small>}</strong>
            {recordedZone >= 0 && <small>{e.recorded} · {detail.zones[recordedZone].label || t.location + ' ' + (recordedZone + 1)}</small>}
            <span>{evidence.source === 'speech' ? e.listen : e.replay} · <time>{clock(evidence.at)}</time></span>
          </span>
        </button>
        {evidence.source === 'both' && speechAt != null && (
          <button type="button" className={styles.listen} data-testid="review-listen" disabled={!!busy || videoFailed}
            onClick={() => replayEvidence(speechAt, true)}>
            <Icon name="video" />{e.listen} · {clock(speechAt)}
          </button>
        )}
      </>
    );
  const warningList = current && alerts && hasWarnings(current) ? (
    <ul>
      {alerts.duplicates.map(id => {
        const match = context.existing.find(item => item.id === id);
        return <li key={id}>{t.duplicates} {match?.number != null ? '#' + match.number : ''} {match?.title}</li>;
      })}
      {alerts.peers.map(peer => (
        <li key={peer.id} data-testid="review-draft-duplicate">
          {m.inDraft} · {sourceLabel(peer)} · {clock(peer.at)} · {peer.title}
          {!reading && <button type="button" className={styles.link} disabled={!!busy} onClick={() => {
            setMergeId(peer.id);
            setPrompt('merge');
          }}><Icon name="merge" />{t.merge}</button>}
        </li>
      ))}
      {alerts.warnings.map(message => <li key={message}>{message}</li>)}
    </ul>
  ) : null;
  const actions = current && !readonly && (
    <div className={styles.editActions}>
      {items.length > 1 && <button type="button" disabled={!!busy} onClick={() => {
        setMergeId(items.find(row => row.id !== current.id)?.id ?? '');
        setPrompt('merge');
      }}><Icon name="merge" />{t.merge}</button>}
      <button type="button" disabled={!!busy} className={styles.danger} onClick={() => setPrompt('remove')}>
        <Icon name="remove" />{f.remove}
      </button>
    </div>
  );
  const summaryOf = (item: InspectionItem) => {
    const shot = frameOf(item)?.photo;
    return <FindingSummary detail={detail} item={item} language={language}
      shared={items.some(row=>row.id!==item.id && row.x===item.x && row.y===item.y)}
      image={shot && <Photo blob={shot} alt={item.title || t.snapshot}/>} />;
  };
  const panelTitle = panel === 'options' ? copy.options : panel === 'recap' ? copy.selection :
    panel === 'verify' ? copy.confirm : panel === 'zoom' ? copy.picked : copy.toList;

  return (
    <div className={styles.review} lang={language} data-bt-i18n-skip="true">
      {reading && current && (
        <ProposalReader language={language} proposals={proposals} item={current} selectedCount={selected.length}
          context={[plan.name, plan.building, plan.level, detail.revision ? t.revision + ' ' + detail.revision : ''].filter(Boolean).join(' · ')}
          disabled={!!busy} canSave={dirty} status={busy === 'save' ? t.saving : notice} problem={problem}
          company={companyName(current)} videoFailed={videoFailed} loading={activeFrame ? t.frameFailed : t.taking}
          photo={activeFrame?.photo && <Photo key={current.id} blob={activeFrame.photo} alt={current.title || t.snapshot} />}
          warnings={warningList} evidence={evidenceControls && <div className={styles.evidence}>{evidenceControls}</div>}
          onAction={readerAction} onSelect={showItem} />
      )}
      {reading && current && panel && (
        <Prompt key={panel} title={panelTitle} busy={!!busy} onCancel={() => setPanel(null)}>
          {panel === 'options' && (
            <div className={styles.options}>
              {analysisControls}
              <button type="button" data-testid="review-mode-manual" onClick={() => {
                setPanel(null); setAiMode(false); setView('workspace');
              }}><Icon name="manual" />{m.manualMode}</button>
            </div>
          )}
          {(panel === 'list' || panel === 'recap') && (
            <div className={styles.catalog}>
              <p>{t.selected} · {selected.length}/{items.length} · {e.pendingCount} {counts.pending}</p>
              {(panel === 'list' ? items : selected).map(row => {
                const state = selectionOf(row);
                const issue = blocker(row);
                return (
                  <button key={row.id} type="button" aria-current={row.id === current.id} onClick={() => showItem(row)}>
                    <span>
                      <strong>{row.title || t.item}</strong>
                      <small>{[sourceLabel(row), clock(row.at), row.zone, companyName(row)].filter(Boolean).join(' · ')}</small>
                      <small>{[row.source === 'ai' ? copy[state] : row.selected ? t.selected : '',
                        row.wasEdited || row.decision === 'edited' ? e.edited : '',
                        issue && row.selected ? issue === t.checkWarning ? t.warnings : t.incomplete : ''].filter(Boolean).join(' · ')}</small>
                    </span>
                    <Icon name="next" />
                  </button>
                );
              })}
              {panel === 'recap' && <p>{selected.length ? copy.keepInfo : copy.none}</p>}
            </div>
          )}
          {panel === 'zoom' && activeFrame?.photo && (
            <figure className={styles.enlarged}>
              <Photo blob={activeFrame.photo} alt={current.title || t.snapshot} />
              <figcaption>{[clock(current.at), current.zone, current.title].filter(Boolean).join(' · ')}</figcaption>
            </figure>
          )}
          {panel === 'verify' && (
            <>
              <p><strong>{current.title}</strong></p><p>{current.description}</p>
              <div className={styles.warnings}>{warningList}</div>
              <label className={styles.ack}>
                <input type="checkbox" data-testid="review-ack" checked={acknowledged}
                  onChange={event => setAcknowledged(event.target.checked)} />
                {copy.reviewed}
              </label>
            </>
          )}
          <div className={styles.panelButtons}>
            <button type="button" data-testid="review-cancel" onClick={() => setPanel(null)}>
              {panel === 'verify' ? t.cancel : copy.back}
            </button>
            {panel === 'verify' && <button type="button" data-testid="review-keep" className={styles.primary}
              onClick={keepReviewed} disabled={!acknowledged}>{copy.keep}</button>}
            {panel === 'list' && <button type="button" className={styles.primary}
              onClick={() => setPanel('recap')}>{copy.selection} ({selected.length})</button>}
            {panel === 'recap' && <button type="button" data-testid="review-verify" className={styles.primary}
              disabled={!selected.length} onClick={checkSelection}>{t.confirm} ({selected.length})</button>}
          </div>
        </Prompt>
      )}
      {!reading && !editing && <header className={styles.head}>
        <div>
          <h2>{committed ? t.done : t.review}</h2>
          <div className={styles.context}>{[plan.name, plan.building, plan.level,
            detail.revision ? t.revision + ' ' + detail.revision : ''].filter(Boolean).join(' · ')}</div>
        </div>
        {!readonly && (
          <div className={styles.modes} role="group" aria-label={m.mode}>
            <button type="button" data-testid="review-mode-manual" aria-pressed={!aiMode} disabled={!!busy}
              onClick={() => setAiMode(false)}><Icon name="manual" />{m.manualMode}</button>
            <button type="button" data-testid="review-mode-ai" aria-pressed={aiMode} disabled={!!busy}
              onClick={() => setAiMode(true)}><Icon name="ai" />{m.aiMode}</button>
          </div>
        )}
        <button type="button" data-testid="review-close" aria-label={t.close} title={t.close} onClick={close}
          disabled={!!busy && !safeToLeave}><Icon name="close" /></button>
      </header>}

      {committed && <div role="status" className={styles.success}><Icon name="check" />{t.doneDetail}</div>}

      {waiting && (
        <div className={styles.analysis} data-testid="review-ai-waiting">
          <div role="status">{m.waiting}</div>
          {onResume && <button type="button" className={styles.primary} data-testid="review-resume" onClick={onResume}>
            {m.resume}
          </button>}
          <button type="button" onClick={close}>{t.close}</button>
        </div>
      )}

      {aiMode && !readonly && !reading && !editing && (
        analysisControls
      )}

      {sheetOpen && current && <FindingEditor key={current.id} language={language} detail={detail}
        item={current} items={items} dirty={dirty} disabled={!!busy} saved={notice} problem={problem}
        initialIssue={initialIssue} modified={snapshotAtOpen?.row !== current}
        image={activeFrame?.photo && <Photo blob={activeFrame.photo} alt={current.title || t.snapshot} />}
        onChange={edit} onReturn={close} onUndo={undoEditor} onSave={finish=>void save(false,finish)}
        onConfirm={confirmed=>flag(current.id,{confirmed})} warnings={warningList} actions={actions} />}

      {/* Keep one mounted player and decoder when moving between review and editing. */}
      <div className={styles.workspace} ref={scroll} hidden={reading || sheetOpen} data-view={editing && !sheetOpen ? 'media' : undefined}>
        {items.length > 0 && (
          <section aria-label={t.list} className={styles.library} hidden={editing}>
            <div className={styles.counts}>
              <strong>{committed ? t.done : t.selected} · {committed ? numbers.length : selected.length + '/' + items.length}</strong>
              {!readonly && <button type="button" className={styles.link} disabled={!!busy || !selectable}
                onClick={() => flag(null, { selected: selected.length !== selectable })}>
                {selectable && selected.length === selectable ? t.deselectAll : counts.rejected ? e.exceptRejected : t.selectAll}
              </button>}
            </div>
            {!readonly && current && <button type="button" data-testid="finding-open"
              className={styles.openEditor} disabled={!!busy} onClick={()=>openEditor(current)}>
              {f.open} · {activeIndex+1}/{items.length} <Icon name="next"/>
            </button>}
            <div className={styles.rail} ref={rail}>
              {items.map((item, index) => {
                const frame = frameOf(item);
                const number = numberOf(item);
                const pending = !readonly && blocker(item);
                const label = item.title || t.item + ' ' + (index + 1);
                return (
                  <div className={styles.card} key={item.id} data-current={item.id === activeId}>
                    {!readonly && (
                      <label className={styles.pick}>
                        <input type="checkbox" checked={item.selected} disabled={!!busy}
                          aria-label={t.select + ' ' + label} onChange={e => flag(item.id, { selected: e.target.checked })} />
                      </label>
                    )}
                    <button className={styles.cardBody} type="button" data-testid="review-card"
                      data-source={item.source ?? 'legacy'} data-id={item.id} aria-current={item.id === activeId}
                      disabled={!!busy} onClick={() => activate(item)}>
                      <span className={styles.thumb}>
                        {frame?.photo ? <Photo blob={frame.photo} alt="" /> : <Icon name="snapshot" />}
                        <time>{clock(item.at)}</time>
                      </span>
                      <span className={styles.details}>
                        <strong>{number != null ? '#' + number + ' · ' : ''}{label}</strong>
                        <small><b className={styles.origin} data-ai={item.source === 'ai'}>{sourceLabel(item)}</b>
                          {companyName(item) || item.trade || item.zone || t.unassigned}</small>
                        {!readonly && <span data-attention={!!pending} data-decision={item.source === 'ai' ? decisionOf(item) : undefined}>
                          {item.source === 'ai' && e[decisionOf(item)]}
                          {item.source === 'ai' && item.selected && ' · '}
                          {(item.source !== 'ai' || item.selected) && (pending ? pending === t.checkWarning ? t.warnings : pending === t.checkFrame && !frame ? t.taking : t.incomplete : item.confirmed ? t.checked : t.ready)}
                        </span>}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div ref={stage} tabIndex={-1} className={styles.stage} data-empty={!current}>
          <div className={styles.switch}>
            {(['video', 'snapshot', 'location'] as const).map(key => (
              <button type="button" key={key} aria-pressed={tab === key}
                disabled={!current && key !== 'video'} onClick={() => {
                  player.current?.pause();
                  if (key === 'location') setShowPlan(true);
                  setTab(key);
                }}>
                <Icon name={key} />{t[key]}
              </button>
            ))}
          </div>
          <video ref={decoder} className={styles.decoder} playsInline muted crossOrigin="anonymous" preload="auto"
            src={videoUrl || undefined} aria-hidden="true" tabIndex={-1} />
          <div className={styles.playback} hidden={tab !== 'video'}>
            <video ref={player} src={videoUrl || undefined} crossOrigin="anonymous" controls playsInline
              aria-label={t.video} preload="auto"
              onLoadedMetadata={event => {
                const video = event.currentTarget;
                setVideoFailed(false);
                video.currentTime = clipTime(video, initialTime.current);
              }}
              onLoadedData={() => setClipReady(true)}
              onTimeUpdate={event => setElapsed(event.currentTarget.currentTime)}
              onError={() => { setVideoFailed(true); setClipReady(false); }} />
            {videoFailed && <p role="alert">{t.badVideo}</p>}
            {current && (
              <div className={styles.videoButtons}>
                <button type="button" title={t.jump} onClick={() => seek(current.at, true)}>
                  <Icon name="video" />{clock(current.at)}
                </button>
                {!readonly && <button type="button" onClick={takePhoto} disabled={!clipReady || !!busy}>
                  <Icon name="camera" />{t.snap}
                </button>}
              </div>
            )}
          </div>
          {current && tab === 'snapshot' && (
            <figure className={styles.still}>
              {activeFrame?.photo ? <Photo blob={activeFrame.photo} alt={current.title || t.snapshot} />
                : <p>{activeFrame ? t.frameFailed : t.taking}</p>}
              <figcaption>
                <button type="button" onClick={() => seek(current.at, true)}><Icon name="video" />{t.jump} · {clock(current.at)}</button>
              </figcaption>
            </figure>
          )}
          {current && showPlan && (
            <div hidden={tab !== 'location'}>
              <PlanLocator language={language} planUrl={detail.planUrl} fileType={plan.fileType}
                readOnly={readonly || !!busy} value={current} onChange={point => edit(point)}
                label={readonly ? t.location : t.setPoint} />
            </div>
          )}
          {detail.zones.length > 0 && (
            <div className={styles.timeline} aria-label={t.zones}>
              {detail.zones.map((zone, i) => {
                const setZone = tab === 'location' && !readonly && current;
                const same = current?.x === zone.x && current.y === zone.y
                  && detail.zones.filter(z=>z.x===zone.x && z.y===zone.y).length===1;
                return <button type="button" key={i} disabled={!!busy} title={setZone ? t.moveZone : t.jump}
                  aria-pressed={tab === 'location' ? same : zoneIndex === i}
                  onClick={() => setZone ? edit({ ...(zone.label.trim() ? { zone: zone.label } : {}), x: zone.x, y: zone.y }) : seek(zone.at, true)}>
                  {setZone ? t.moveZone : t.jump}<time>{clock(zone.at)}</time>{zone.label || t.location + ' ' + (i + 1)}
                </button>;
              })}
            </div>
          )}
          {!readonly && items.length < 20 && <button type="button" className={styles.add} data-testid="review-add"
            onClick={add} disabled={!!busy || !clipReady}><Icon name="add" />{t.add} · {clock(elapsed)}</button>}
          {!readonly && !aiMode && items.length >= 20 && <p className={styles.empty}>{m.limit}</p>}
          {!current && !readonly && <p className={styles.empty}><strong>{t.empty}</strong>{t.emptyAction}</p>}
        </div>

        {current && (
          <div className={styles.form} ref={editor} tabIndex={-1}>
            <div className={styles.pager} hidden={editing}>
              <strong><b className={styles.origin} data-ai={current.source === 'ai'}>{sourceLabel(current)}</b>
                {currentNumber != null ? '#' + currentNumber : t.item + ' ' + (activeIndex + 1) + '/' + items.length}</strong>
              <button type="button" aria-label={t.previous} disabled={!!busy || !activeIndex} onClick={() => activate(items[activeIndex - 1])}>
                <Icon name="previous" />
              </button>
              <button type="button" aria-label={t.next} disabled={!!busy || activeIndex === items.length - 1} onClick={() => activate(items[activeIndex + 1])}>
                <Icon name="next" />
              </button>
            </div>
            {decision && !reading && !editing && (
              <section className={styles.evidence} aria-label={e.review} data-testid="review-evidence" data-decision={decision}>
                {evidenceControls}
                <div className={styles.verdict}>
                  <strong role="status">{e[decision]}</strong>
                  {!readonly && (
                    <>
                      {decision !== 'rejected' && (
                        <button type="button" data-testid="review-accept" disabled={!!busy}
                          onClick={() => flag(current.id, { selected: !current.selected })}>
                          {!current.selected && <Icon name="check" />}{current.selected ? e.unselect : e.accept}
                        </button>
                      )}
                      <button type="button" data-testid="review-reject" className={decision === 'rejected' ? undefined : styles.danger}
                        disabled={!!busy} onClick={rejectSuggestion}>
                        {decision === 'rejected' ? e.reopen : e.reject}
                      </button>
                    </>
                  )}
                </div>
              </section>
            )}
            <fieldset className={styles.fields} disabled={readonly || !!busy}>
              <label className={styles.wide}>{t.title} *
                <input required data-testid="review-title" value={current.title} maxLength={150} onChange={event => edit({ title: event.target.value })} />
              </label>
            </fieldset>
            {readonly ? summaryOf(current) : !reading && !editing && <>
              <button type="button" className={styles.openEditor} disabled={!!busy} onClick={()=>openEditor(current)}>
                {f.open}<Icon name="next" /></button>
              {warningList && <div className={styles.warnings} ref={warnings} data-confirmed={current.confirmed}>
                <strong><Icon name={current.confirmed ? 'check' : 'warning'} />{current.confirmed ? t.checked : t.warnings}</strong>
                {warningList}
                <label className={styles.ack}>
                  <input type="checkbox" checked={current.confirmed} disabled={!!busy}
                    onChange={event => flag(current.id, { confirmed: event.target.checked })} />
                  {t.verify}
                </label>
              </div>}
              <details className={styles.secondary}><summary>{f.more}</summary>{actions}</details>
            </>}
          </div>
        )}
      </div>
      {!readonly && !reading && !sheetOpen && (
        <footer className={styles.foot}>
          {problem && !prompt && <p role="alert">{problem}</p>}
          <span role="status">{notice || (dirty ? t.pending : t.draft)}</span>
          <button type="button" data-testid="review-save" onClick={() => void save()} disabled={!dirty || !!busy}>{busy === 'save' ? t.saving : notice || t.save}</button>
          {editing ? <button type="button" data-testid="review-return" className={styles.primary}
            disabled={!!busy} onClick={close}><Icon name="previous" />{copy.back}</button> :
          <button type="button" className={styles.primary} onClick={checkSelection} disabled={!selected.length || !!busy}>
            <Icon name="check" />{t.confirm} ({selected.length})
          </button>}
        </footer>
      )}

      {prompt && (
        <Prompt title={modalTitle} busy={!!busy} onCancel={() => setPrompt(null)}>
          {prompt === 'analyze' && (
            <>
              <p>{m.consent}</p>
              <p>{m.keep}</p>
              {dirty && <p>{m.saveFirst}</p>}
              {budget && <BudgetMeter budget={budget} language={language} />}
            </>
          )}
          {prompt === 'leave' && problem && <p role="alert">{problem}</p>}
          {prompt === 'confirm' && (
            <>
              <ol className={styles.summary}>
                {selected.map(item => (
                  <li key={item.id}>
                    {summaryOf(item)}
                    {matched.get(item.id)?.duplicates.map(id => {
                      const match = context.existing.find(x=>x.id===id);
                      return <p key={id}>{t.duplicates} {match?.number != null ? '#' + match.number : ''} {match?.title}</p>;
                    })}
                    {matched.get(item.id)?.peers.map(row=><p key={row.id}>{m.inDraft} · {row.title}</p>)}
                    <button type="button" disabled={!!busy} onClick={()=>{
                      setPrompt(null);activate(item);openEditor(item);
                    }}>{f.open}</button>
                  </li>
                ))}
              </ol>
              {checkPoints && <label className={styles.ack}>
                <input type="checkbox" data-testid="finding-confirm-points" checked={pointsAccepted} disabled={!!busy}
                  onChange={event=>setPointsAccepted(event.target.checked)} />{f.verifyPins}</label>}
              <p>{t.confirmInfo}</p>
              {problem && <p role="alert">{problem}</p>}
            </>
          )}
          {prompt === 'merge' && (
            <>
              <p>{t.mergeInfo}</p><p>{f.merge}</p>
              <select aria-label={t.merge} value={mergeId} onChange={event => setMergeId(event.target.value)}>
                {items.filter(row => row.id !== current?.id).map(row =>
                  <option key={row.id} value={row.id}>{sourceLabel(row)} · {clock(row.at)} · {row.title || t.item}</option>)}
              </select>
              {other && summaryOf(other)}
              {!combined && <p role="alert">{t.tooLong}</p>}
            </>
          )}
          {prompt === 'remove' && current && <p>{clock(current.at)} · {current.title || t.item}</p>}
          <div className={styles.promptActions} data-mode={prompt}>
            {prompt === 'leave' && (
              <button type="button" data-testid="review-save-leave" className={styles.primary}
                onClick={() => void save(true)} disabled={!!busy}>{busy === 'save' ? t.saving : m.saveLeave}</button>
            )}
            <button type="button" data-testid="review-cancel" onClick={() => setPrompt(null)} disabled={!!busy}>
              {prompt === 'leave' ? m.stay : t.cancel}
            </button>
            {prompt === 'confirm' ? (
              <button type="button" className={styles.primary} onClick={submit} disabled={!!busy || (checkPoints && !pointsAccepted)}>
                {busy === 'commit' ? t.creating : t.create + ' (' + selected.length + ')'}
              </button>
            ) : prompt === 'analyze' ? (
              <button type="button" data-testid="review-ai-consent" className={styles.primary} onClick={analyze} disabled={!!busy || !!blocked}>
                {m.authorize}
              </button>
            ) : prompt === 'leave' ? (
              <button type="button" data-testid="review-discard-leave" className={styles.danger} onClick={onClose} disabled={!!busy}>{t.exit}</button>
            ) : (
              <button type="button" className={prompt === 'remove' ? styles.danger : styles.primary}
                onClick={resolveRemoval} disabled={prompt === 'merge' && !combined}>{t[prompt]}</button>
            )}
          </div>
        </Prompt>
      )}
    </div>
  );
}
