import { useState, type ReactNode } from 'react';
import type { Draft, Lang, Result, Source, Task } from '../../../../lib/copilot/contracts';
import { summarySections } from '../../../../lib/copilot/summary';
import { fold, terms } from '../../../../lib/copilot/retrieval';
import { local, toolNames, translate, type Label } from './copy';
import { printText } from './client';
import { proposalFields, reminderParts, suggestedSelection, type Form, type WebContext } from './model';
import styles from './Copilot.module.css';

type Props = {
  result: Result; task: Task; lang: Lang; canExport: boolean; project: string;
  onSource: (source: Source) => void; form: Form; context?: WebContext;
  patch: (change: Partial<Form>) => void; company?: string; collapseSources?: boolean;
  planTools?: ReactNode;
};

const fieldNames: Record<keyof Draft, Label> = {
  title:'newTitle', description:'description', zone:'zone', level:'level', company:'company',
  building:'building', deadline:'deadline', lotId:'lot', priority:'priority',
};

export function selectedFields(form: Form, context?: WebContext) {
  const draft = form.changed || form.result?.draft;
  if (!draft) return [];
  return (form.include || suggestedSelection(draft, context?.current)).filter(key => !!draft[key]?.trim());
}

function Fields({ result, form, patch, lang, context }: Props) {
  const t = translate(lang);
  const draft = form.changed ?? result.draft!;
  const selected = form.include ?? suggestedSelection(draft,context?.current);
  const toggle = (key: keyof Draft, add: boolean) => add
    ? [...selected.filter(k => k !== key), key] : selected.filter(k => k !== key);
  return <section className={styles.fields}>
    <small>{t('fieldHelp')}</small>
    {proposalFields.map(key => {
      const current = context?.current?.[key];
      const choices = context?.lots || [];
      const value = draft[key] || '';
      const name = t(fieldNames[key]);
      const update = (v: string) => patch({
        changed: { ...draft, [key]: v }, include: toggle(key, !!v && (!current || selected.includes(key))),
      });
      if (key === 'lotId' && !choices.length && !value) return null;
      const previous = key === 'lotId' ? choices.find(c => c.id === current)?.label :
        key === 'priority' && context?.current?.priority ? t(context.current.priority) : current;
      return <div key={key} className={styles.fieldRow}>
        <label className={styles.check}>
          <input type="checkbox" aria-label={t('apply')+' · '+name} checked={selected.includes(key)}
            disabled={!value} onChange={e => patch({include: toggle(key,e.target.checked)})}/>
        </label>
        <label>{name}
          {key === 'priority' ? <select value={value} onChange={e => update(e.target.value)}>
            {(['low','medium','high','critical'] as const).map(p => <option key={p} value={p}>{t(p)}</option>)}
          </select> : key === 'lotId' ? <select value={value} onChange={e => update(e.target.value)}>
            <option value="">{t('unspecified')}</option>
            {choices.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
            {value && !choices.some(c => c.id === value) && <option value={value}>{t('lot')} · {t('review')}</option>}
          </select> : key === 'description'
            ? <textarea maxLength={4000} value={value} rows={3} onChange={e => update(e.target.value)} />
            : <input type={key === 'deadline' ? 'date':'text'} placeholder={t('unspecified')} maxLength={160} value={value} onChange={e => update(e.target.value)} />}
          {previous && <small>{t('preserved')} · {previous}</small>}
        </label>
      </div>;
    })}
  </section>;
}

function Excerpt({ text, question }: { text: string; question: string }) {
  const query = new Set(terms(question));
  return <blockquote>{text.split(/([A-Za-zÀ-öø-ÿ0-9]+)/g).map((token,i) =>
    i % 2 && terms(token).some(x => query.has(x)) ? <mark key={i}>{token}</mark> : token)}</blockquote>;
}

function Stats({ result, lang }: Pick<Props, 'result' | 'lang'>) {
  const t = translate(lang);
  const s = result.stats;
  if (!s) return null;
  const total = s.closed + s.active;
  return <div className={styles.totals}>
    <div className={styles.gauge} style={{ background: total ? 'conic-gradient(#0b826b '+100*s.closed/total+'%, #3579cb 0 '+100*(total-s.overdue)/total+'%, #d05b36 0)' : undefined }}>
      <div><b>{total}</b>{t('total')}</div>
    </div>
    <div>{(['closed','active','overdue','verification','lateTasks'] as const).map(key =>
      <div key={key}><span>{t(key)}</span><b>{s[key]}</b></div>)}</div>
  </div>;
}

function SourceList({ result, lang, onSource, task, form, collapseSources }: Props) {
  const t = translate(lang);
  const [all,setAll] = useState(false);
  const [dismissed,setDismissed] = useState<string[]>([]);
  const list = result.sources;
  const query = new Set(terms(form.question));
  if (!list.length) return null;
  const max = task === 'search' ? 1 : 5;
  return <div className={styles.sources}>
    {!collapseSources && <strong>{result.draft || task === 'duplicates' ? t('similar') : t('source')}</strong>}
    {list.slice(0,all?list.length:max).map((source,i) => {
      const excerpt = task === 'search' && source.page && source.detail;
      const shared = task === 'duplicates' ? source.label.split(/\s+/).filter(word => query.has(terms(fold(word))[0])) : [];
      const skip = dismissed.includes(source.id);
      return <div key={i} className={styles.source}>
        {skip ? <button type="button" onClick={() => setDismissed(dismissed.filter(id => id !== source.id))}>{t('undo')} · {source.label}</button> : <>
          <button type="button" onClick={() => onSource(source)}>
            <span>{source.label}{source.page ? ' · ' + t('page') + ' ' + source.page : ''}
              {typeof source.score === 'number' && ' · ' + source.score + ' / 100'}
              {source.detail && !excerpt && <small>{source.detail}</small>}
            </span><span aria-hidden="true">→</span>
          </button>
          {excerpt && <><strong>{t('excerpt')}</strong><Excerpt text={excerpt} question={form.question}/></>}
          {shared.length > 0 && <small>{t('match')} · {shared.join(', ')}</small>}
          {task === 'duplicates' && !!form.question && <button type="button" onClick={() => setDismissed([...dismissed,source.id])}>{t('distinct')}</button>}
          {typeof source.progress === 'number' && typeof source.expected === 'number' &&
            <div className={styles.bars}>
              <b>{source.progress - source.expected} pts</b>
              <span>{t('real')} · {source.progress} %</span><progress aria-label={t('real')} max="100" value={source.progress}/>
              <span>{t('expected')} · {source.expected} %</span><progress aria-label={t('expected')} max="100" value={source.expected}/>
              <small>{t('basis')}</small>
            </div>}
        </>}
      </div>;
    })}
    {list.length > max && !all && <button type="button" onClick={() => setAll(true)}>{t('cited')} (+{list.length-max})</button>}
  </div>;
}

export default function ResultCard(props: Props) {
  const { result, task, lang, canExport, project, form, patch, company } = props;
  const t = translate(lang);
  const [message,setMessage] = useState<Label>();
  const [preview,setPreview] = useState(false);
  const editable = task === 'visit' || task === 'reminder';
  const mail = task === 'reminder' && !!result.sources.length;
  const parts = mail ? reminderParts(result.text,[project,company].filter(Boolean).join(' · ')) : undefined;
  const body = form.edited ?? parts?.body ?? result.text;
  const subject = form.subject ?? parts?.subject;
  const text = mail ? [subject,body].join('\n\n') : body;
  const sectionTexts = result.text.split(/\n{2,}/);
  const sections = form.sections ?? sectionTexts;
  const reason = task === 'duplicates' && !body ? t('localMatch') : body;
  const contents = task === 'delays' && result.stats && reason.includes('\n\n') && reason.split('\n\n')[0].split('\n').length === 4
    ? reason.slice(reason.indexOf('\n\n')+2) : reason;
  const change = (patches: Partial<Form>) => { setMessage(undefined); patch(patches); };
  const exportsAndStatus = <>
    {canExport && !result.draft && !!text && <div className={styles.tools}>
      <button type="button" disabled={!text.trim()} onClick={async () => {
        try { await navigator.clipboard.writeText(text); setMessage('copied'); }
        catch { setMessage('failedCopy'); }
      }}>{t('copy')}</button>
      {task !== 'chat' && <button type="button" disabled={!text.trim()} onClick={() => {
        try { printText([project, local(lang, toolNames[task])].join(' · '),text,lang); }
        catch { setMessage('UNAVAILABLE'); }
      }}>{t('pdf')}</button>}
    </div>}
    {message && <small role="status">{t(message)}</small>}
  </>;
  return <article className={styles.card}>
    <div className={styles.tools}>
      <div className={styles.tag}>{t(result.mode === 'model' ? (task === 'plan' ? 'planReply' : 'mode') : 'rules')}
        {task === 'plan' && ' · ' + t('page') + ' ' + form.page}</div>
      {editable && <button type="button" onClick={() => setPreview(!preview)}>{t(preview ? 'back' : 'preview')}</button>}
    </div>
    {result.verdict && <h3>{t(result.verdict)}</h3>}
    <Stats result={result} lang={lang}/>
    {editable && !preview ? <>
      {mail && <label>{t('subject')}
        <input value={subject ?? ''} maxLength={400} onChange={e => change({subject:e.target.value})} />
      </label>}
      {task === 'visit' && sections.length > 1 && sections.length <= 18 ? sections.map((section,i) =>
        <label key={i}>{t('section')} {i+1}
          <textarea value={section} rows={Math.min(11,Math.max(2,Math.ceil(section.length/45)+section.split('\n').length))}
            maxLength={30000} onChange={e => {
              const next = sections.map((v,n) => n === i ? e.target.value : v);
              change({ edited:next.join('\n\n'), sections:next });
            }}/>
        </label>) :
        <label>{t(mail ? 'body' : 'edit')}
          <textarea value={body} rows={11} maxLength={30000} onChange={e => change({edited:e.target.value})} />
        </label>}
    </> : task === 'summary' ? summarySections(contents).map(({title,body},i) =>
      <section key={i} className={styles.brief}>
        {title && <h3>{title}</h3>}<div className={styles.prose}>{body}</div>
      </section>
    ) : <div className={styles.prose}>{editable ? text : contents}</div>}
    {mail && <small>{t('noSave')}</small>}
    {result.verdict && <small>{t('keepOpen')}</small>}
    {result.warning && <p className={styles.warning}>{result.warning}</p>}
    {result.draft && <Fields {...props}/>}
    {task === 'plan' ? <>
      {result.mode === 'model' && <small>{t('planReview')}</small>}
      {props.planTools}
      {(!!result.sources.length || canExport) && <details>
        <summary>{t(canExport ? 'planActions' : 'source')}</summary>
        <SourceList {...props}/>
        {exportsAndStatus}
      </details>}
    </> : <>
      {props.collapseSources && result.sources.length > 0 ? <details>
        <summary>{t('source')} · {result.sources.length}</summary>
        <SourceList {...props}/>
      </details> : <SourceList {...props}/>}
      {result.mode === 'model' && <small>{t('review')}</small>}
      {exportsAndStatus}
    </>}
  </article>;
}
