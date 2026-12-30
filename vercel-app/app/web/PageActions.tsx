'use client';

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Lang, Task } from '../../../lib/copilot/contracts';
import { baseline, risk } from '../../lib/copilot-evidence';
import { foregroundRead } from '../../lib/plan-read-priority';
import { viewerPdf } from './copilot/viewer-pdf';
import { SmartAction } from './copilot/Launcher';
import { todayLocal, type WebContext } from './copilot/model';
import styles from './PageActions.module.css';

type PageTools = {
  lang: Lang;
  canCreate: boolean;
  open: (task: Task, context?: WebContext, projectId?: string) => void;
};

export const Assistance = createContext<PageTools | null>(null);

export function PageAction({ task, context, projectId, compact, label }: {
  task: Task; context?: WebContext; projectId?: string; compact?: boolean; label?: string;
}) {
  const tools = useContext(Assistance);
  if (!tools || (!tools.canCreate && ['dictate','photo','verify','reminder'].includes(task))) return null;
  if (projectId !== undefined && !projectId) return null;
  if (task === 'plan' && context?.choice && projectId) {
    return <PlanAction tools={tools} context={context} projectId={projectId} compact={compact} label={label} />;
  }
  const siteShortcut = !compact && !context && projectId === undefined && (task === 'summary' || task === 'chat');
  return <SmartAction task={task} lang={tools.lang} compact={compact} label={label} siteShortcut={siteShortcut}
    onClick={() => tools.open(task, context, projectId)} />;
}

function PlanAction({tools,context,projectId,compact,label}:{
  tools: PageTools; context: WebContext; projectId: string; compact?: boolean; label?: string;
}) {
  const viewer = useMemo(viewerPdf,[projectId, context.choice, context.page]);
  // Warm only the public dialog chunk while this plan is selected. Never
  // access a session, sign a URL, fetch the PDF or start a model request.
  useEffect(() => {
    const network=(navigator as Navigator & {connection?:{saveData?:boolean}}).connection;
    if (!network?.saveData && navigator.onLine && document.visibilityState==='visible')
      void import('./copilot/Copilot').catch(() => undefined);
  }, []);
  useEffect(() => { viewer.update(context.currentPdf); }, [viewer,context.currentPdf]);
  useEffect(() => () => viewer.clear(), [viewer]);
  return <SmartAction task="plan" lang={tools.lang} compact={compact} label={label} onClick={() => {
    // On a slow connection the dialog can still be downloading at click.
    // Pause queued transfers during that interval as well as the file read.
    void foregroundRead(() => import('./copilot/Copilot')).catch(() => undefined);
    tools.open('plan', {...context,currentPdf:context.currentPdf ?? viewer.currentPdf}, projectId);
  }} />;
}

export function PageActions({ children, paired }: { children: ReactNode; paired?: boolean }) {
  const tools = useContext(Assistance);
  return tools ? <div data-bt-i18n-skip="true" className={paired ? styles.pair : styles.row}>{children}</div> : null;
}

type Row = Record<string, any>;

export function ScheduleReview({ tasks }: { tasks: Row[] }) {
  const lang = useContext(Assistance)?.lang;
  const day = todayLocal();
  const review = useMemo(() => {
    if (!lang) return;
    let first: { task: Row; weight: number; reason: string } | undefined;
    let count = 0;
    for (const task of tasks) {
      if (task.deleted_at || task.archived_at || !task.id || !(task.chantier_id || task.chantierId)) continue;
      const signal = risk(task, 'task', day, lang);
      if (!signal) continue;
      count++;
      if (!first || signal.weight > first.weight) first = { task, ...signal };
    }
    return first && { ...first, count, expected: baseline(first.task, day) };
  }, [tasks, day, lang]);
  if (!lang) return null;
  const task = review?.task;
  const projectId = task?.chantier_id || task?.chantierId;
  const focus = task && { kind: 'task' as const, id: task.id };
  const expected = { fr: 'Repère linéaire', en: 'Linear baseline', es: 'Referencia lineal' }[lang];
  const actual = { fr: 'Avancement', en: 'Progress', es: 'Avance' }[lang];
  const label = { fr: 'À surveiller', en: 'Watch list', es: 'En seguimiento' }[lang];
  return (
    <div className={review ? styles.schedule : styles.row} data-bt-i18n-skip="true">
      {review && task && <>
        <div className={styles.signal}>
          <small>{label} · {review.count}</small>
          <strong>{task.title || task.name}</strong>
          <span>{review.reason}</span>
        </div>
        {Number.isFinite(task.progress) && task.progress >= 0 && task.progress <= 100 && (
          <div className={styles.bars}>
            <span>{actual} · {task.progress} %</span>
            <progress aria-label={actual} value={task.progress} max={100} />
            {review.expected !== undefined && <>
              <span>{expected} · {review.expected} %</span>
              <progress aria-label={expected} value={review.expected} max={100} />
            </>}
          </div>
        )}
      </>}
      <PageActions>
        <PageAction task="delays" />
        <PageAction task="chat" projectId={projectId} context={{ focus, label: task?.title }} compact />
      </PageActions>
    </div>
  );
}

// Reading a match from an unsaved form should never navigate away from the editor.
export function ReservePreview({ title, reference, location, description, companies, lang, close }: {
  title: string; reference: string; location: string; description?: string; companies: string; lang: Lang; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog ref={dialog} className={styles.preview} data-bt-i18n-skip="true" aria-labelledby="match-preview"
      onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); close(); }}>
      <small>{reference}</small>
      <h2 id="match-preview">{title}</h2>
      <strong>{location}</strong>
      <p>{description}</p>
      <p>{companies}</p>
      <button type="button" onClick={close}>
        {{ fr: 'Revenir à ma saisie', en: 'Return to my draft', es: 'Volver a mi borrador' }[lang]}
      </button>
    </dialog>
  );
}
