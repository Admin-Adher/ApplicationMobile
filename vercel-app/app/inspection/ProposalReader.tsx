import { findingCopy } from './finding-copy';
import { useEffect, useRef, type ReactNode } from 'react';
import type { InspectionItem, InspectionLanguage } from '../../lib/inspection-types';
import { decisionOf, evidenceCopy } from './review-evidence';
import { reviewCopy } from './review-copy';
import { clock } from './review-model';
import { readerCopy, selectionOf } from './review-reader-copy';
import s from './ProposalReader.module.css';

export type ReaderPanel = 'options' | 'list' | 'recap' | 'zoom' | 'verify';
export type ReaderAction = ReaderPanel | 'save' | 'close' | 'edit' | 'location' | 'accept' | 'reject' | 'video';

const icons = {
  list: 'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  recap: 'M9 5H5v16h14V5h-4M9 2h6v5H9zM8 14l3 3 5-6',
  options: 'M4 12h.2M12 12h.2M20 12h.2',
  save: 'M4 3h12l5 5v13H3V3zM8 3v6h8V3M8 21v-7h8v7',
  close: 'M6 6l12 12M6 18 18 6',
  edit: 'M15 4l5 5M3 21l5-1L21 7a2 2 0 0 0-4-4L4 16ZM11 21h10',
  check: 'M4 13l5 5L20 6',
  previous: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  zoom: 'M4 10V4h6M20 14v6h-6M4 14v6h6M20 10V4h-6',
  pin: 'M12 22S4 14 4 9a8 8 0 1 1 16 0c0 5-8 13-8 13ZM9 9a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  video: 'M3 6h12v12H3z M15 10l6-3v10l-6-3',
  undo: 'M9 4L3 10l6 6M4 10h10a7 7 0 0 1 7 7v2',
  warning: 'M12 3 2 21h20L12 3z M12 10v4m0 3v.2',
};

function Glyph({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth={name === 'options' ? 4 : 1.9}>
    <path d={icons[name]} />
  </svg>;
}

type Props = {
  language: InspectionLanguage;
  context: string;
  item: InspectionItem;
  proposals: InspectionItem[];
  selectedCount: number;
  disabled: boolean;
  canSave: boolean;
  company?: string;
  videoFailed: boolean;
  status: string;
  problem: string;
  photo: ReactNode;
  loading: string;
  warnings: ReactNode;
  evidence: ReactNode;
  onAction: (action: ReaderAction) => void;
  onSelect: (item: InspectionItem) => void;
};

export default function ProposalReader({
  language, context, item, proposals, selectedCount, disabled, canSave, company, status,
  problem, videoFailed, photo, loading, warnings, evidence, onAction, onSelect,
}: Props) {
  const t = reviewCopy(language);
  const c = readerCopy(language);
  const e = evidenceCopy(language);
  const index = proposals.findIndex(row => row.id === item.id);
  const state = selectionOf(item);
  const edited = item.wasEdited || decisionOf(item) === 'edited';
  const position = [c.proposal, index + 1, c.of, proposals.length].join(' ');
  const location = item.zone.trim() || findingCopy(language).newZone;
  const body = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const at = item.evidence?.at;
  const fullTitle = item.title.trim() || position;

  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
    title.current?.focus({ preventScroll: true });
  }, [item.id]);

  return (
    <section className={s.reader} data-testid="review-reader" aria-label={e.review}>
      <div className={s.body} ref={body} data-testid="review-body">
        <header className={s.bar}>
          <button type="button" aria-label={c.toList} title={c.toList} data-testid="review-list"
            disabled={disabled} onClick={() => onAction('list')}><Glyph name="list" /></button>
          <div className={s.heading}>
            <strong>{e.review}</strong>
            <small title={context}>{context}</small>
          </div>
          <nav className={s.pager} aria-label={e.review}>
            <strong aria-live="polite" aria-label={position}>
              <span className={s.prefix}>{c.proposal} </span>{index + 1}
              <span className={s.separator}> {c.of} </span>{proposals.length}
            </strong>
            <div className={s.steps} aria-hidden="true">
              {proposals.map(p => <i key={p.id} data-state={selectionOf(p)} data-active={p.id === item.id} />)}
            </div>
            <button type="button" data-testid="review-prev" aria-label={t.previous} disabled={disabled || index <= 0}
              onClick={() => onSelect(proposals[index - 1])}><Glyph name="previous" /></button>
            <button type="button" data-testid="review-next" aria-label={t.next}
              disabled={disabled || index >= proposals.length - 1} onClick={() => onSelect(proposals[index + 1])}>
              <Glyph name="next" /></button>
          </nav>
          <button type="button" className={s.save} data-testid="review-save" title={status || t.save}
            aria-label={t.save} disabled={!canSave || disabled} onClick={() => onAction('save')}>
            <Glyph name={status === t.saved ? 'check' : 'save'} /><span>{status || t.save}</span>
          </button>
          <button type="button" className={s.recap} data-testid="review-recap" title={c.selection}
            aria-label={c.selection + ' · ' + selectedCount} disabled={disabled} onClick={() => onAction('recap')}>
            <Glyph name="recap" /><span>{c.selection}</span><b>{selectedCount}</b>
          </button>
          <button type="button" data-testid="review-options" title={c.options} aria-label={c.options}
            disabled={disabled} onClick={() => onAction('options')}><Glyph name="options" /></button>
          <button type="button" data-testid="review-close" aria-label={t.close} title={t.close}
            className={s.close} disabled={disabled} onClick={() => onAction('close')}><Glyph name="close" /></button>
        </header>
        <div className={s.content}>
          <article className={s.main} data-testid="review-evidence" data-decision={decisionOf(item)} data-selection={state}>
            <div className={s.media}>
              <button type="button" data-testid="review-zoom" className={s.photo}
                aria-label={photo ? c.enlarge : t.video} disabled={disabled || (!photo && videoFailed)}
                onClick={() => onAction(photo ? 'zoom' : 'video')}>
                {photo || <span>{videoFailed ? t.badVideo : loading}</span>}
                {photo && <span className={s.expand}><Glyph name="zoom" /></span>}
                <time>{at != null && item.at !== at && c.picked + ' · '}{clock(item.at)}</time>
              </button>
            </div>
            <div className={s.finding}>
              <div className={s.meta}>
                <span className={s.loc}><Glyph name="pin" />{location || t.location}</span>
                {edited && <span className={s.edited}>{e.edited}</span>}
                <span className={s.state} data-state={state} role="status">{c[state]}</span>
              </div>
              {item.trade && <small>{t.trade} · {item.trade}</small>}
              <h3 ref={title} tabIndex={-1}>{fullTitle}</h3>
              <p className={s.observation}>{item.description || t.missing}</p>
              {warnings && <div className={s.warnings} data-confirmed={item.confirmed}>
                <Glyph name={item.confirmed ? 'check' : 'warning'} />
                <div><strong>{item.confirmed ? t.checked : t.warnings}</strong>{warnings}</div>
              </div>}
              {!company && <button type="button" className={s.incomplete} disabled={disabled}
                onClick={() => onAction('edit')}><Glyph name="warning" />{c.missingCompany}<Glyph name="next" /></button>}
              <div className={s.tools}>
                <button type="button" disabled={disabled || videoFailed} data-testid="review-video"
                  onClick={() => onAction('video')}><Glyph name="video" />{t.video} · {clock(item.at)}</button>
                <button type="button" disabled={disabled} data-testid="review-plan"
                  onClick={() => onAction('location')}><Glyph name="pin" />{t.location}</button>
              </div>
              {evidence}
              <details key={item.id} className={s.more}>
                <summary>{c.details}</summary>
                {item.action && <p><b>{t.action}</b>{item.action}</p>}
                <p><b>{t.company}</b>{company || c.missingCompany}</p>
                {item.responsible && <p><b>{t.responsible}</b>{item.responsible}</p>}
                <p><b>{t.priority}</b>{t[item.priority]}</p>
                {item.deadline && <p><b>{t.deadline}</b>{item.deadline}</p>}
              </details>
            </div>
          </article>
        </div>
      </div>
      <span className={s.notice} role="status">{status}</span>
      {problem && <p role="alert" className={s.problem}>{problem}</p>}
      <footer className={s.actions} data-testid="review-actions">
        <button type="button" data-testid="review-reject" className={s.reject} disabled={disabled}
          onClick={() => onAction('reject')}><Glyph name={state === 'rejected' ? 'undo' : 'close'} />
          {state === 'rejected' ? c.reopen : c.exclude}</button>
        <button type="button" data-testid="review-edit" disabled={disabled}
          onClick={() => onAction('edit')}><Glyph name="edit" />{c.edit}</button>
        <button type="button" data-testid="review-accept" disabled={disabled || state === 'rejected'}
          className={s.keep} aria-pressed={item.selected} aria-label={item.selected ? e.unselect : c.keep}
          onClick={() => onAction('accept')}><Glyph name={item.selected ? 'undo' : 'check'} />
          {item.selected ? c.undo : c.keep}</button>
      </footer>
    </section>
  );
}
