import React, { useEffect, useRef, useState } from 'react';
import type { Lang, Result, Source } from '../../../../lib/copilot/contracts';
import type { SummaryReport } from '../../../../lib/copilot/summary';
import { useSummaryThread } from '../../../../lib/copilot/useSummaryThread';
import { callCopilot } from './client';
import { errorLabel, translate, type Label } from './copy';
import type { Form } from './model';
import ResultCard from './ResultCard';
import SpeechButton from './SpeechButton';
import panels from './Copilot.module.css';
import styles from './SummaryThread.module.css';

type Props = {
  userId: string; projectId: string; project: string; form: Form; lang: Lang; report: SummaryReport;
  onNavigate: (source: Source) => boolean; onDenied: (reason: Error) => void; onRefresh: () => void;
};

function Icon({ path }: { path: string }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={path} />
  </svg>;
}

function Deadline({ date, lang }: { date: string; lang: Lang }) {
  const day = new Date(date + 'T00:00:00');
  return <time dateTime={date} title={translate(lang)('deadline') + ' · ' + date}>
    {day.toLocaleDateString(lang, { day:'numeric', month:'short', year:day.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })}
  </time>;
}

// Mounted for one authorized site and one revision only. A spoken question
// always goes into the editable field, never straight into the conversation.
export default function SummaryThread({ userId, projectId, project, lang, report, form, onNavigate, onRefresh, onDenied }: Props) {
  const t = translate(lang);
  const { draft, setDraft, turns, busy, error, send, cancel, view } = useSummaryThread({
    report, projectId, lang, onDenied,
    request: (input, control) => callCopilot<Result>(userId, input, control.signal),
  }, React);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState<Label>();
  const transcript = useRef('');
  const question = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLDivElement>(null);
  const last = turns[turns.length - 1];
  const locked = busy || listening;
  const ready = !locked && !!draft.trim() && draft.length <= 4000;
  const errorText = notice || (error ? errorLabel(error) : draft.length > 4000 ? 'shorten' : undefined);
  const sendLabel = t(error ? 'retry' : 'summarySend');
  const onSource = (source: Source) => {
    if (!locked && !onNavigate(source)) setNotice('stale');
  };
  const common = { lang, project, form, canExport: !!report.canExport, onSource, patch: () => undefined };

  useEffect(() => {
    const row = latest.current;
    if (!row || error) return;
    // On small screens a long question must not push the start of the reply out of view.
    if (busy) row.scrollIntoView({ block: 'end' });
    else if (last) {
      const area = scroll.current;
      const reply = row.querySelector('article');
      const target = reply && area && reply.offsetTop - row.offsetTop > area.clientHeight / 2 ? reply : row;
      target.scrollIntoView({ block: 'start' });
    }
  }, [busy, last, error]);

  useEffect(() => {
    const field = question.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = (field.scrollHeight + 2) + 'px';
  }, [draft, busy, listening]);

  function submit() {
    if (!ready) return;
    setNotice(undefined);
    question.current?.blur();
    void send();
  }

  return <div className={panels.main + ' ' + styles.main}>
    <div ref={scroll} className={panels.scroll + ' ' + styles.scroll}>
      <section className={styles.overview}>
        <div className={styles.heading}>
          <div>
            <h3>{view.heading}</h3>
            {report.stats && (view.total
              ? <span>{report.stats.closed} / {view.total} {t('summaryClosed')}</span>
              : <span>{t('summaryEmpty')}</span>)}
          </div>
          {view.percent != null && <strong>{view.percent} %</strong>}
          <button type="button" disabled={locked} title={t('summaryRefresh')} aria-label={t('summaryRefresh')}
            onClick={() => { if ((!turns.length && !draft.trim()) || window.confirm(t('summaryClear'))) onRefresh(); }}>
            <Icon path="M21 4v6h-6M21 10a9 9 0 1 0-2 8"/>
          </button>
        </div>
        {view.total > 0 && <>
          <div className={styles.bar} aria-hidden="true">
            {view.segments.map(item => <span key={item.key}
              style={{ width: (100 * item.count / view.total) + '%', backgroundColor: item.color }}/>)}
          </div>
          <div className={styles.legend}>
            {view.segments.map(item => <div key={item.key}>
              <b><i style={{ backgroundColor:item.color }}/>{item.count}</b>
              <span>{item.label}</span>
            </div>)}
          </div>
        </>}
        {!!report.stats?.lateTasks && <span className={styles.late}>{t('lateTasks')} · {report.stats.lateTasks}</span>}
        {(view.highlight || report.mode === 'rules') && <p className={styles.highlight}>
          <strong>{t(report.mode === 'model' ? 'mode' : 'rules')}</strong> {view.highlight}
        </p>}
      </section>
      {report.warning && <p className={panels.warning}>{report.warning}</p>}
      {view.priorities.length > 0 && <section className={styles.actions}>
        <h3>{t('summaryPriorities')}</h3>
        {view.priorities.map(({ label, source, date, location }, i) =>
          <button type="button" key={source.kind + source.id} disabled={locked} onClick={() => onSource(source)}>
            <span className={styles.number}>{i + 1}</span>
            <span className={styles.action}>
              <span><b>{label}</b>{date && <Deadline date={date} lang={lang}/>}</span>
              <span>{source.label}</span>
              {location && <small>{location}</small>}
            </span>
            <Icon path="m9 6 6 6-6 6"/>
          </button>)}
      </section>}
      <details className={styles.details}>
        <summary>{t('summaryMore')}</summary>
        <ResultCard {...common} result={{...report, stats:undefined, warning:undefined}} task="summary"/>
      </details>
      {!turns.length && !draft && !locked && <div className={styles.suggestions}>
        {view.suggestions.map(text => <button key={text} type="button" onClick={() => {
          setNotice(undefined);
          setDraft(text);
          question.current?.focus();
        }}>{text.replace(/ [?!]$/, suffix => '\u00a0' + suffix[1])}</button>)}
      </div>}
      <div role="log" className={styles.thread} aria-live="polite">
        {turns.map(({question: asked, result}, i) =>
          <div key={i} ref={i === turns.length-1 && !busy ? latest : null}>
            <p className={panels.bubble}>{asked}</p>
            <ResultCard {...common} result={result} task="chat" collapseSources/>
          </div>)}
        {busy && <div ref={latest}>
          <p className={panels.bubble}>{draft}</p>
          <span role="status">{t('pending')}</span>
        </div>}
      </div>
    </div>
    <footer className={styles.footer}>
      {errorText && <div className={panels.error} role="alert">{t(errorText)}</div>}
      <div className={styles.composer}>
        <textarea rows={1} value={busy ? '' : draft} ref={question} maxLength={4000} readOnly={locked}
          placeholder={t(busy ? 'pending' : listening ? 'summaryListening' : 'summaryFollow')}
          aria-label={t('summaryFollow')} onChange={event => {
            setNotice(undefined);
            setDraft(event.currentTarget.value);
          }} onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault(); submit();
            }
          }}/>
        <SpeechButton compact lang={lang} disabled={busy} listening={listening}
          onListening={value => {
            if (value) { setNotice(undefined); transcript.current = draft; }
            setListening(value);
          }}
          onFailure={() => { setNotice('voiceFallback'); question.current?.focus(); }}
          onText={text => {
            transcript.current = [transcript.current.trimEnd(), text].filter(Boolean).join(' ');
            setDraft(transcript.current);
          }}/>
        {busy ? <button type="button" className={styles.send} title={t('stop')} aria-label={t('stop')} onClick={cancel}>
          <Icon path="M6 6h12v12H6z"/>
        </button> : <button type="button" className={styles.send} title={sendLabel}
          aria-label={sendLabel} disabled={!ready} onClick={submit}>
          <Icon path={error ? 'M21 4v6h-6M21 10a9 9 0 1 0-2 8' : 'M12 20V4m-7 7 7-7 7 7'}/>
        </button>}
      </div>
      <small role="status">{listening ? t('summaryListening') : t('followNotice')}</small>
    </footer>
  </div>;
}
