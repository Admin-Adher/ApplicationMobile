import { useState } from 'react';
import type { Lang, Result, Source, Task } from '../../../../lib/copilot/contracts';
import { local, toolNames, translate, type Label } from './copy';
import { printText } from './client';
import styles from './Copilot.module.css';

export default function ResultCard({ result, task, lang, canExport, project, onSource, onReview, edited, onEdit }: {
  result: Result; task: Task; lang: Lang; canExport: boolean; project: string;
  onSource: (source: Source) => void; onReview?: () => void;
  edited?: string; onEdit?: (v: string) => void;
}) {
  const t = translate(lang);
  const [message, setMessage] = useState<Label>();
  const text = edited ?? result.text;
  const draft = result.draft;
  const editable = (task === 'visit' || task === 'reminder') && !!onEdit;
  return (
    <article className={styles.card}>
      <div className={styles.tag}>{t(result.mode === 'model' ? 'mode' : 'rules')}</div>
      {result.verdict && <h3>{t(result.verdict)}</h3>}
      {editable ? <label>
        {t('edit')}
        <textarea value={text} rows={11} maxLength={30000} onChange={e => { setMessage(undefined); onEdit(e.target.value); }} />
      </label> : <div className={styles.prose}>{text}</div>}
      {result.warning && <p className={styles.warning}>{result.warning}</p>}
      {draft && <section className={styles.preview}>
        <strong>{draft.title}</strong>
        <div>{draft.description}</div>
        <div>{[draft.building, draft.level, draft.zone, draft.company, draft.deadline].filter(Boolean).join(' · ')}</div>
      </section>}
      {result.sources.length > 0 && <div className={styles.sources}>
        <strong>{draft ? t('similar') : t('source')}</strong>
        {result.sources.map((source, i) => <button type="button" key={i} onClick={() => onSource(source)}>
          <span>
            {source.label}{source.page ? ' · ' + t('page') + ' ' + source.page : ''}
            {typeof source.score === 'number' && ' · ' + source.score + ' / 100'}
            {source.detail && <small>{source.detail}</small>}
          </span><span aria-hidden="true">→</span>
        </button>)}
      </div>}
      {result.mode === 'model' && <small>{t('review')}</small>}
      <div className={styles.tools}>
        {draft && onReview && <button type="button" className={styles.primary} onClick={onReview}>{t('create')}</button>}
        {canExport && <>
          <button type="button" disabled={!text.trim()} onClick={async () => {
            try { await navigator.clipboard.writeText(text); setMessage('copied'); }
            catch { setMessage('failedCopy'); }
          }}>{t('copy')}</button>
          {task !== 'chat' && <button type="button" disabled={!text.trim()} onClick={() => {
            try { printText([project, local(lang, toolNames[task])].join(' · '), text, lang); }
            catch { setMessage('UNAVAILABLE'); }
          }}>{t('pdf')}</button>}
        </>}
      </div>
      {message && <small role="status">{t(message)}</small>}
    </article>
  );
}
