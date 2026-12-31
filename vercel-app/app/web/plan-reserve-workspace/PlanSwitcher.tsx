import { useImperativeHandle, type Ref, useEffect, useId, useMemo, useRef, useState } from 'react';
import { WorkspaceIcon } from './WorkspaceChrome';
import { findSwitchPlans, planSequence, type SwitchPlan } from './plan-switcher-model';
import { readPlanPreview } from './plan-preview-cache';
import { loadPdfJs, createDedicatedPdfLoadingTask } from './pdfjs-client';
import { usePrivateMediaAccess } from './usePrivateMedia';
import { beginPlanChoice, stableThumbnail } from './plan-switch-priority';
import { pendingForegroundRead } from '../../../lib/plan-read-priority';
import css from './PlanSwitcher.module.css';

const copy = {
  fr: {
    split: 'Côte à côte', plan: 'Plan', choose: 'Choisir un plan', previous: 'Plan précédent', next: 'Plan suivant',
    floor: 'Ce niveau', all: 'Tout le chantier', search: 'Plan, bâtiment, niveau…',
    close: 'Fermer', empty: 'Aucun plan trouvé', issues: ['réserve ouverte', 'réserves ouvertes'],
  },
  en: {
    split: 'Side by side', plan: 'Plan', choose: 'Choose a plan', previous: 'Previous plan', next: 'Next plan',
    floor: 'This level', all: 'Entire site', search: 'Plan, building, level…',
    close: 'Close', empty: 'No matching plans', issues: ['open punch item', 'open punch items'],
  },
  es: {
    split: 'En paralelo', plan: 'Plano', choose: 'Elegir un plano', previous: 'Plano anterior', next: 'Plano siguiente',
    floor: 'Este nivel', all: 'Toda la obra', search: 'Plano, edificio, nivel…',
    close: 'Cerrar', empty: 'No se encontraron planos', issues: ['incidencia abierta', 'incidencias abiertas'],
  },
};

// Keep thumbnail workers independent of the full-size PDF, at most two at once.
const lanes = [Promise.resolve(), Promise.resolve()];
let lane = 0;
async function drawPreview(url: string, type: string, signal: AbortSignal) {
  const canvas = document.createElement('canvas');
  if (type === 'dxf') {
    const { readWebDxf, paintWebDxf, dxfCanvasHeight } = await import('./web-dxf');
    canvas.width = 224;
    canvas.height = dxfCanvasHeight(canvas.width);
    const drawing = await readWebDxf(url, signal);
    return paintWebDxf(canvas, drawing) ? canvas.toDataURL() : '';
  }
  const pdfjs = await loadPdfJs();
  signal.throwIfAborted();
  const session = createDedicatedPdfLoadingTask(pdfjs, {
    url, withCredentials: false, disableAutoFetch: true, disableStream: true,
    isEvalSupported: false, enableXfa: false, maxImageSize: 64_000_000, canvasMaxAreaInBytes: 16_000_000,
  });
  const cancel = () => { void session.destroy().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const file = await session.loadingTask.promise;
    const page = await file.getPage(1);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 224 / Math.max(size.width, size.height) });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const canvasContext = canvas.getContext('2d', { alpha: false });
    if (!canvasContext) return '';
    await page.render({ canvas, canvasContext, viewport }).promise;
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    signal.removeEventListener('abort', cancel);
    await session.destroy();
  }
}

function PlanThumbnail({ plan, owner }: { plan: SwitchPlan; owner: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  const { source, type, id, revision } = plan;
  const enabled = !!(owner && source && visible);
  const { url, status } = usePrivateMediaAccess(source, { enabled });
  useEffect(() => {
    if (!box.current || !source) return;
    const row = stableThumbnail(setVisible);
    if (typeof IntersectionObserver === 'undefined') { row.update(true); return row.close; }
    const observer = new IntersectionObserver(([entry]) => row.update(entry.isIntersecting), { rootMargin: '56px' });
    observer.observe(box.current);
    return () => { row.close(); observer.disconnect(); };
  }, [source]);

  useEffect(() => {
    if (!enabled || status !== 'ready' || !url || type === 'image' || image || failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const slot = lane++ % lanes.length;
    lanes[slot] = lanes[slot].then(async () => {
      if (signal.aborted) return;
      const timer = window.setTimeout(() => controller.abort(), 15000);
      try {
        const cached = type === 'pdf'
          ? await readPlanPreview({ userId: owner, planKey: [id, revision, source].join(':') })
          : null;
        if (signal.aborted) return;
        if (cached) {
          const reader = new FileReader();
          reader.onload = () => { if (!signal.aborted) setImage(String(reader.result)); };
          reader.readAsDataURL(cached.blob);
        } else {
          // A worker destroyed before PDF.js is ready can leave its load promise
          // pending. Always free this slot when a row leaves the viewport.
          const cancelled = new Promise<string>(resolve => {
            signal.addEventListener('abort', () => resolve(''), { once: true });
          });
          // A fresh filter may have changed while this row was queued or
          // checking its local preview. Leave already rendered rows alone.
          const wait = pendingForegroundRead();
          if (wait) await Promise.race([wait, cancelled]);
          if (signal.aborted) return;
          const data = await Promise.race([drawPreview(url, type, signal), cancelled]);
          if (!signal.aborted) setImage(data);
        }
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        window.clearTimeout(timer);
      }
    });
    return () => controller.abort();
  }, [enabled, status, url, type, image, failed, owner, id, revision, source]);

  const src = type === 'image' ? url : image;
  return <span className={css.preview} ref={box} aria-hidden="true">
    {enabled && status === 'ready' && src && !failed
      ? <img alt="" src={src} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <WorkspaceIcon name="plan" />}
  </span>;
}

function locationLabel(plan: SwitchPlan) {
  return [plan.building, plan.level, plan.revision].filter(Boolean).join(' · ');
}

type Props = {
  lang: keyof typeof copy;
  searchSheet?: Ref<() => void>;
  selectedId: string;
  plans: SwitchPlan[];
  owner: string;
  disabled: boolean;
  issuesPending?: boolean;
  allowSplit?: boolean;
  timingEnabled?: boolean;
  chooseFirst?: boolean;
  onChoiceEnd?: () => void;
  onSelect: (id: string, split?:boolean) => void;
};

export function PlanSwitcher({ searchSheet, lang, selectedId, plans, owner, disabled, issuesPending, allowSplit, timingEnabled, chooseFirst, onChoiceEnd, onSelect }: Props) {
  const strings = copy[lang];
  const sequence = useMemo(() => planSequence(plans, selectedId, lang), [plans, selectedId, lang]);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const choice = useRef<ReturnType<typeof beginPlanChoice> | null>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState('');
  const titleId = useId();

  useEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    node.showModal();
    const release = choice.current = beginPlanChoice();
    node.querySelector<HTMLInputElement>('input[type=search]')?.focus({preventScroll:true});
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'center' });
    return () => { choice.current = null; release(); node.close(); };
  }, [open]);
  useEffect(() => {
    choice.current?.refresh();
    if (list.current) list.current.scrollTop = 0;
  }, [query, all]);
  useEffect(() => {
    const start=!!chooseFirst && !disabled;
    if(start){setAll(true);setQuery('');}
    setOpen(start);
  }, [selectedId, disabled, owner, chooseFirst]);

  useImperativeHandle(searchSheet, () => () => {
    if (!disabled && sequence) { setAll(true); setQuery(''); setOpen(true); }
  }, [disabled, sequence]);
  if (!sequence) return null;
  const { selected, level, project, index, previous, next } = sequence;
  const rows = open ? findSwitchPlans(all ? project : level, query) : [];
  const title = strings.plan + ' ' + selected.name;
  const position = (index + 1) + '/' + level.length;
  const location = locationLabel(selected);
  function choose(plan: SwitchPlan | undefined,split=false) {
    if (disabled || !plan) return;
    setOpen(false);
    if (chooseFirst) onChoiceEnd?.();
    if (plan.id !== selectedId || split) onSelect(plan.id,split);
  }

  return <div className={css.nav} data-plan-switcher data-bt-i18n-skip="true">
    <button type="button" className={css.arrow} disabled={disabled || !previous} aria-label={strings.previous}
      title={previous ? strings.previous + ' · ' + previous.name : strings.previous} onClick={() => choose(previous)}>
      <WorkspaceIcon name="back" />
    </button>
    <h2 aria-live="polite">
      <button type="button" className={css.trigger} aria-haspopup="dialog" aria-expanded={open}
        title={title + ' · ' + location} disabled={disabled} onClick={() => { setAll(false); setQuery(''); setOpen(true); }}>
        <strong>{title}</strong><b>{position}</b><WorkspaceIcon name="chevron" size={16} />
        {location && <small>{location}</small>}
      </button>
    </h2>
    <button type="button" className={css.arrow} disabled={disabled || !next} aria-label={strings.next}
      title={next ? strings.next + ' · ' + next.name : strings.next} onClick={() => choose(next)}>
      <WorkspaceIcon name="chevron" />
    </button>

    <dialog ref={dialog} className={css.dialog} aria-labelledby={titleId}
      onClose={() => {setOpen(false); if(chooseFirst)onChoiceEnd?.();}} onClick={event => { if (event.target === dialog.current) setOpen(false); }}>
      {open && <div className={css.card}>
        <div className={css.heading}>
          <div><h3 id={titleId}>{strings.choose}</h3><small>{[selected.building, selected.level].filter(Boolean).join(' · ')}</small></div>
          <button type="button" aria-label={strings.close} onClick={() => setOpen(false)}><WorkspaceIcon name="close" /></button>
        </div>
        <div className={css.scope}>
          <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>{strings.floor} · {level.length}</button>
          <button type="button" aria-pressed={all} onClick={() => setAll(true)}>{strings.all} · {project.length}</button>
        </div>
        <label className={css.search}><WorkspaceIcon name="search" size={18} />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label={strings.search} placeholder={strings.search} />
        </label>
        <div ref={list} className={css.list} data-plan-options>
          {rows.map(plan => <div key={plan.id} className={css.row}>
            <button type="button" aria-current={plan.id === selected.id}
            onClick={() => choose(plan)} disabled={disabled}>
            {timingEnabled ? <span className={css.preview} aria-hidden="true"><WorkspaceIcon name="plan" /></span>
              : <PlanThumbnail key={JSON.stringify([owner, plan.id, plan.source, plan.revision])} owner={owner} plan={plan} />}
            <span className={css.description}>
              <strong>{plan.name}</strong>
              <small>{locationLabel(plan)}</small>
              <em>{issuesPending ? '…' : plan.count} {strings.issues[!issuesPending && plan.count === 1 ? 0 : 1]}</em>
            </span>
            {plan.id === selected.id && <WorkspaceIcon name="check" />}
            </button>
            {allowSplit && (chooseFirst || plan.id!==selectedId) && plan.type==='pdf' && plan.source &&
              <button type="button" className={css.split} disabled={disabled}
                aria-label={strings.split+' · '+plan.name+' · '+locationLabel(plan)}
                onClick={()=>choose(plan,true)}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>
                <span>{strings.split}</span>
              </button>}
          </div>)}
          {!rows.length && <p role="status">{strings.empty}</p>}
        </div>
      </div>}
    </dialog>
  </div>;
}
