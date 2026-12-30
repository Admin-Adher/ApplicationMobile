'use client';
import { useMemo, useState } from 'react';
import type { Lang, Source, Task } from '../../../../lib/copilot/contracts';
import { local, toolNames, translate } from './copy';
import { localSuggestions, visibleCandidates, type MatchProbe } from './model';
import styles from './Launcher.module.css';

const outlines: Record<Task,string> = {
  chat: 'M6.5 3.5h11a4 4 0 0 1 4 4v6a4 4 0 0 1-4 4H11l-5.5 4v-4.1a4 4 0 0 1-3-3.9v-6a4 4 0 0 1 4-4Z',
  summary: 'M6.5 2.5h11a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2ZM8.5 7h7m-7 10v-3m3.5 3v-6m3.5 6v-4',
  visit: 'M8 5H4v16h16V5h-4M9 3h6v4H9zM8 13l3 3 5-6',
  verify: 'M12 2v20M8 5H3v14h5M16 5h5v14h-5M8 10l-2 2 2 2m8-4 2 2-2 2',
  dictate: 'M9 5a3 3 0 1 1 6 0v7a3 3 0 1 1-6 0ZM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3',
  photo: 'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  duplicates: 'M8 8h13v13H8zM15 5V3H3v12h2M11.5 14l2 2 4-4',
  reminder: 'M3 5h18v14H3zM3 6l9 7 9-7',
  delays: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 6v6l4 2',
  plan: 'M3 6 9 3l6 3 6-3v15l-6 3-6-3-6 3ZM9 3v15m6-12v15',
  search: 'M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM15 15l6 6',
};

export function ActionIcon({ task }: { task: Task }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={outlines[task]} />
    {task === 'chat' && (
      <g fill="currentColor" stroke="none">
        <circle cx="8" cy="10.5" r="1.15" />
        <circle cx="12" cy="10.5" r="1.15" />
        <circle cx="16" cy="10.5" r="1.15" />
      </g>
    )}
  </svg>;
}

export function SmartAction({ lang, task, onClick, compact, label, disabled, siteShortcut }: {
  lang: Lang; task: Task; onClick: () => void; compact?: boolean; label?: string; disabled?: boolean; siteShortcut?: boolean;
}) {
  const title = label || local(lang, toolNames[task]);
  const notice = task === 'summary' ? translate(lang)('summaryNotice')
    : siteShortcut && task === 'chat' ? translate(lang)('siteChatNotice') : '';
  return <button type="button" className={styles.smart} data-bt-i18n-skip="true" data-icon={compact || undefined}
    data-task={task} data-site-shortcut={siteShortcut || undefined} title={title} aria-label={notice ? title + ' · ' + notice : title} disabled={disabled}
    onClick={e => { e.stopPropagation(); onClick(); }}>
    {siteShortcut ? <span className={styles.shortcutIcon}><ActionIcon task={task} /></span> : <ActionIcon task={task} />}
    {!compact && (notice ? <span>{title}<small className={styles.notice}>{notice}</small></span> : title)}
  </button>;
}

export function DuplicateHint({ lang, rows, onInspect, ...probe }: MatchProbe & {
  lang: Lang; rows: readonly Record<string,any>[];
  onInspect: (source: Source, question: string, matches: Source[]) => void;
}) {
  const { projectId, excludeId } = probe;
  const [ignored, setIgnored] = useState('');
  const candidates = useMemo(() => visibleCandidates(rows, projectId, excludeId), [rows, projectId, excludeId]);
  const matches = localSuggestions(candidates, probe);
  if (!matches.length) return null;
  const first = matches[0];
  const t = translate(lang);
  const scope = JSON.stringify([probe, matches.map(m => m.id)]);
  return <div className={styles.hint} role="status" data-bt-i18n-skip="true">
    {ignored === scope ? <button type="button" onClick={() => setIgnored('')}>{t('undo')}</button> : <>
      <button type="button" onClick={() => onInspect(first, probe.title.trim(), matches)}>
        <ActionIcon task="duplicates" />
        <span>{t('potential')} · {first.label}{matches.length > 1 && ' (+' + (matches.length - 1) + ')'}</span>
        <span aria-hidden="true">→</span>
      </button>
      <button type="button" onClick={() => setIgnored(scope)}>{t('distinct')}</button>
    </>}
  </div>;
}
