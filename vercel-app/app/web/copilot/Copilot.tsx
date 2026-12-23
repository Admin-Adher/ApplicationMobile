'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Catalog, Choice, Draft, Input, Lang, Result, Source, Task } from '../../../../lib/copilot/contracts';
import { callCopilot, preparePhoto } from './client';
import { errorLabel, hints, local, toolNames, translate, type Label } from './copy';
import { acceptsQuestion, canRun, emptyForm, makeInput, mayUseModel, selection, tools, type Form } from './model';
import { CopilotIcon } from './Launcher';
import ResultCard from './ResultCard';
import SpeechButton from './SpeechButton';
import styles from './Copilot.module.css';

type Props = {
  userId: string; projectId: string; projects: Choice[]; lang: Lang; task: Task; open: boolean;
  onClose: () => void; onSelect: (id: string) => void; onTask: (task: Task) => void;
  onNavigate: (source: Source) => boolean;
  onDraft: (draft?: Draft, file?: File) => boolean;
  evidence: (reserveId: string, index: 0 | 1) => string | undefined;
  readPhoto: (ref: string, signal: AbortSignal) => Promise<Blob>;
};

export default function Copilot(props: Props) {
  const { open, projects, projectId, lang, onClose, onSelect } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const project = projects.find(p => p.id === projectId);
  const t = translate(lang);
  useEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    node.showModal();
    return () => { node.close(); document.body.style.overflow = previous; };
  }, [open]);

  return createPortal(
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="copilot-title" lang={lang}
      data-bt-i18n-skip="true" onCancel={e => { e.preventDefault(); onClose(); }}>
      <header className={styles.header}>
        <CopilotIcon />
        <div><h2 id="copilot-title">{t('brand')}</h2>{project && <p>{project.label}</p>}</div>
        <button type="button" aria-label={t('close')} onClick={onClose}>×</button>
      </header>
      {!project ? <div className={styles.pick}>
        <h3>{t('chooseSite')}</h3>
        {projects.map(p => <button key={p.id} type="button" onClick={() => onSelect(p.id)}>{p.label}<span>→</span></button>)}
      </div> : <Panel {...props} key={project.id} />}
    </dialog>,
    document.body,
  );
}

function Panel({ userId, projectId, lang, task, open, onTask, onDraft, onNavigate, evidence, readPhoto }: Props) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [reload, setReload] = useState(0);
  const [forms, setForms] = useState<Partial<Record<Task, Form>>>({});
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<Label>();
  const [loadingError, setLoadingError] = useState<Label>();
  const [filter, setFilter] = useState('');
  const pending = useRef<AbortController | null>(null);
  const consent = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLTextAreaElement>(null);
  const t = translate(lang);
  const form = forms[task] ?? emptyForm();

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
  }
  useEffect(() => {
    if (!open) return;
    let active = true;
    const control = new AbortController();
    const timeout = setTimeout(() => control.abort(), 25000);
    setCatalog(undefined);
    setLoadingError(undefined);
    setListening(false);
    setBusy(false);
    callCopilot<Catalog>(userId, { projectId, lang, task: 'catalog' }, control.signal)
      .then(data => { if (active) setCatalog(data); })
      .catch(cause => { if (active) setLoadingError(errorLabel(cause)); })
      .finally(() => clearTimeout(timeout));
    return () => {
      active = false;
      clearTimeout(timeout);
      control.abort();
      consent.current = false;
      pending.current?.abort();
      pending.current = null;
    };
  }, [open, lang, projectId, userId, reload]);

  useEffect(() => {
    setError(undefined);
    setFilter('');
    if (container.current) container.current.scrollTop = 0;
  }, [task, open]);

  function update(change: (f: Form) => Form) {
    setForms(previous => ({ ...previous, [task]: change(previous[task] ?? emptyForm()) }));
  }
  function change(patch: Partial<Form>) {
    if (form.edited !== undefined && form.result?.text !== form.edited && !window.confirm(t('replace'))) return;
    setError(undefined);
    update(previous => ({ ...previous, ...patch, result: undefined, edited: undefined }));
  }
  async function perform(action: (control: AbortController) => Promise<void>) {
    if (pending.current) return;
    const control = new AbortController();
    pending.current = control;
    setBusy(true);
    setError(undefined);
    const timeout = setTimeout(() => control.abort(), 90000);
    try { await action(control); }
    catch (e) {
      if (pending.current !== control) return;
      const code = errorLabel(e);
      if (code === 'SESSION' || code === 'FORBIDDEN') {
        setForms({}); setCatalog(undefined); setLoadingError(code);
      } else setError(code);
    } finally {
      clearTimeout(timeout);
      if (pending.current === control) { pending.current = null; setBusy(false); }
    }
  }

  function run(input: Input) {
    if (form.edited !== undefined && form.result?.text !== form.edited && !window.confirm(t('replace'))) return;
    if (catalog && mayUseModel(task, form, catalog) && !consent.current) {
      if (!window.confirm(t('privacy') + '\n\n' + t('consent'))) return;
      consent.current = true;
    }
    void perform(async control => {
      const result = await callCopilot<Result>(userId, input, control.signal);
      control.signal.throwIfAborted();
      setCatalog(prev => prev && { ...prev, remaining: result.remaining ?? prev.remaining });
      update(previous => task === 'chat' ? {
        ...previous, question: '', conversation: [
          ...previous.conversation, { question: input.question ?? '', result },
        ].slice(-24),
      } : { ...previous, result, edited: undefined });
      requestAnimationFrame(() => {
        if (control.signal.aborted || !output.current) return;
        const target = task === 'chat' ? output.current.lastElementChild : output.current;
        target?.scrollIntoView({ block: 'start' });
        output.current.focus({ preventScroll: true });
      });
    });
  }

  function upload(index: 0 | 1, source: File | string) {
    void perform(async control => {
      const file = typeof source === 'string' ? await readPhoto(source, control.signal) : source;
      control.signal.throwIfAborted();
      const photo = await preparePhoto(file);
      control.signal.throwIfAborted();
      const images: Form['images'] = [...form.images];
      images[index] = photo;
      change({ images });
    });
  }

  if (!open) return null;
  if (!catalog) return <div className={styles.pick}>
    {loadingError ? <>
      <p role="alert">{t(loadingError)}</p>
      <button type="button" onClick={() => setReload(value => value + 1)}>{t('retry')}</button>
      {loadingError === 'FORBIDDEN' && <button type="button" onClick={() => { if (!onDraft()) setLoadingError('stale'); }}>{t('manual')}</button>}
    </> : <p role="status">{t('loading')}</p>}
  </div>;

  const input = makeInput(task, form, projectId, lang, catalog);
  const kind = selection(task);
  const options = kind ? catalog[kind] : [];
  const matches = options.filter(item => item.id === form.choice || [item.label, item.detail, item.id].join(' ').toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const title = local(lang, toolNames[task]);
  const locked = busy || listening;
  const possible = canRun(task, catalog);
  const answer = form.result;
  const showSpeech = task === 'dictate' || task === 'chat';
  const needQuestion = showSpeech || task === 'search';
  const canEdit = task === 'visit' || task === 'reminder';
  const hasImages = task === 'photo' || task === 'verify';
  const isDraft = task === 'dictate' || task === 'photo';
  const page = task === 'plan' || (task === 'search' && !!form.choice);
  const resettable = !!(form.question || form.choice || form.conversation.length || form.images.some(Boolean) || answer);
  const budget = typeof catalog.remaining === 'number' && <small className={styles.budget}>
    {catalog.remaining.toLocaleString(lang, { maximumFractionDigits: 1 })} {t('available')}
  </small>;
  const navigate = (source: Source) => {
    if (locked) return;
    if (!onNavigate(source)) setError('stale');
  };
  return <div className={styles.layout}>
    <nav className={styles.nav} aria-label={t('actions')}>
      {tools.map((group, i) => <div key={i}>
        <strong>{t((['work', 'snags', 'resources'] as const)[i])}</strong>
        {group.map(item => <button key={item} type="button" disabled={locked || !canRun(item, catalog)}
          aria-current={item === task ? 'page' : undefined} onClick={() => onTask(item)}>{local(lang, toolNames[item])}</button>)}
      </div>)}
      {budget}
    </nav>
    <div className={styles.main}>
      <div className={styles.mobileTools}>
        <select aria-label={t('actions')} disabled={locked} value={task} onChange={e => onTask(e.target.value as Task)}>
          {tools.map((group, i) => <optgroup key={i} label={t((['work', 'snags', 'resources'] as const)[i])}>
            {group.map(item => <option key={item} disabled={!canRun(item, catalog)} value={item}>{local(lang, toolNames[item])}</option>)}
          </optgroup>)}
        </select>
      </div>
      <div ref={container} className={styles.scroll}>
        <h3 className={styles.title}>{title}</h3>
        <p className={styles.hint}>{local(lang, hints[task])}</p>
        {(!possible || !catalog.enabled || catalog.remaining === 0) && <p className={styles.warning}>{t('restricted')}</p>}
        {!possible && isDraft && catalog.canCreate && <button type="button" onClick={() => { if (!onDraft()) setError('stale'); }}>{t('manual')}</button>}
        {task === 'chat' && <div ref={output} tabIndex={-1} aria-live="polite" inert={locked}>
          {form.conversation.map((turn, i) => <div key={i}>
            <p className={styles.bubble}>{turn.question}</p>
            <ResultCard lang={lang} result={turn.result} task={task} canExport={catalog.canExport} project={catalog.project} onSource={navigate} />
          </div>)}
        </div>}
        {possible && <fieldset className={styles.entry} disabled={busy}>
          {task === 'chat' && form.conversation.length === 0 && <div className={styles.example}>
            {(['example', 'example2'] as const).map(item => <button type="button" key={item} disabled={listening}
              onClick={() => { change({ question: t(item) }); question.current?.focus(); }}>{t(item)}</button>)}
          </div>}
          {kind && options.length > 12 && <label>{t('filter')}
            <input type="search" placeholder={t(kind) + '…'} value={filter} onChange={e => setFilter(e.target.value)} />
            {!matches.length && <small>{t('noMatch')}</small>}
          </label>}
          {kind && <label>{t(kind)}
            <select aria-label={t(kind)} value={form.choice} onChange={e => {
              change({ choice: e.target.value, images: [], page: '1' });
              setFilter('');
            }}>
              <option value="">{t(task === 'search' ? 'allDocs' : task === 'duplicates' ? 'allSnags' : 'choose')}</option>
              {matches.map(item => <option key={item.id} value={item.id}>{[item.label, item.detail].filter(Boolean).join(' · ')}</option>)}
            </select>
            {!options.length && <small>{t('empty')}</small>}
          </label>}
          {page && <label>{t('page')}
            <input type="number" inputMode="numeric" min={1} max={9999} value={form.page} onChange={e => change({ page: e.target.value })} />
            {task === 'search' && <small>{t('pages')}</small>}
          </label>}
          {hasImages && <div className={styles.photos}>
            {([0,1] as const).slice(0, task === 'verify' ? 2 : 1).map(i => {
              const photo = form.images[i];
              const existing = task === 'verify' && form.choice && evidence(form.choice, i);
              const caption = task === 'photo' ? t('add') : t(i === 0 ? 'before' : 'after');
              return <div key={i}>
                <label className={styles.file}>
                  {photo && <img src={photo.data} alt="" />}
                  <span>{photo ? '' : '+ '}{caption}</span>
                  <input type="file" aria-label={caption} accept="image/jpeg,image/webp,image/png,image/avif,image/heic,image/heif"
                    onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(i, f); }} />
                </label>
                {existing && !photo && <button type="button" onClick={() => upload(i, existing)}>{t('attached')}</button>}
                {photo && <button type="button" onClick={() => {
                  const images: Form['images'] = [...form.images]; images[i] = undefined; change({ images });
                }}>{t('remove')}</button>}
              </div>;
            })}
            {form.images[0] && form.images[0].data === form.images[1]?.data && <small>{t('same')}</small>}
          </div>}
          {acceptsQuestion(task, form) && <>
            <label>
              {t(task === 'dictate' ? 'transcription' : needQuestion ? 'question' : 'notes')}
              <textarea ref={question} maxLength={4000} value={form.question} rows={showSpeech ? 3 : 2}
                placeholder={task === 'dictate' ? t('example3') : needQuestion ? t('prompt') : ''}
                onChange={e => change({ question: e.target.value })}
                onKeyDown={e => { if (input && !locked && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(input); } }}
              />
            </label>
            <div className={styles.tools}>
              {showSpeech && <SpeechButton lang={lang} listening={listening} onListening={setListening}
                onFailure={() => setError('voiceFallback')} onText={text => {
                  setError(undefined);
                  update(f => ({ ...f, question: (f.question + ' ' + text).trim(), result: undefined }));
                }} />}
              <small>{form.question.length > 4000 ? t('shorten') : form.question.length + ' / 4 000'}</small>
            </div>
          </>}
          {mayUseModel(task, form, catalog) && <small>{t('privacy')}</small>}
          {resettable && <button type="button" className={styles.reset} disabled={locked} onClick={() => {
            if (window.confirm(t('confirmClear'))) { update(emptyForm); setError(undefined); setFilter(''); }
          }}>{t(task === 'chat' ? 'newChat' : 'reset')}</button>}
        </fieldset>}
        {task !== 'chat' && answer && <div ref={output} tabIndex={-1} aria-live="polite" inert={locked}>
          <ResultCard key={answer.text.slice(0, 100)} result={answer} task={task} lang={lang} project={catalog.project}
            canExport={catalog.canExport} onSource={navigate} edited={form.edited}
            onEdit={value => update(old => ({ ...old, edited: value }))}
            onReview={isDraft && catalog.canCreate ? () => {
              if (!locked && !onDraft(answer.draft, form.images[0]?.file)) setError('stale');
            } : undefined} />
        </div>}
        <div className={styles.mobileBudget}>{budget}</div>
      </div>
      <footer className={styles.footer}>
        {error && <div className={styles.error} role="alert">{t(error)}</div>}
        {busy ? <><span role="status">{t('pending')}</span><button type="button" onClick={cancel}>{t('stop')}</button></> :
          possible ? <button className={styles.primary} type="button" disabled={!input || locked} onClick={() => { if (input) run(input); }}>
            {t(task === 'chat' ? 'ask' : answer ? 'repeat' : isDraft || canEdit ? 'prepare' : 'go')}<span aria-hidden="true">→</span>
          </button> : <button type="button" onClick={() => onTask('summary')}>{local(lang, toolNames.summary)}</button>}
      </footer>
    </div>
  </div>;
}
