'use client';

import { recentPages } from '../../../../lib/copilot/plan-page-cache';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Catalog, Choice, Draft, Input, Lang, Result, Source, Task } from '../../../../lib/copilot/contracts';
import { catalogInput, openingPlan } from '../../../../lib/copilot/catalog';
import { loadSummary, summaryInput, type SummaryReport } from '../../../../lib/copilot/summary';
import SummaryThread from './SummaryThread';
import PlanReader from './PlanReader';
import { callCopilot, preparePhoto } from './client';
import { errorLabel, hints, local, toolNames, translate, type Label } from './copy';
import {
  acceptsQuestion, beginForm, canRun, changeTone, makeInput, mayUseModel, selection,
  type Form, type WebContext,
} from './model';
import { ActionIcon } from './Launcher';
import ResultCard, { selectedFields } from './ResultCard';
import SpeechButton from './SpeechButton';
import { Comparison, MarkedImage } from './VisualEvidence';
import styles from './Copilot.module.css';

type Props = {
  userId: string; projectId: string; projects: Choice[]; lang: Lang; task: Task; open: boolean;
  onClose: () => void; onSelect: (id: string) => void; context?: WebContext;
  onNavigate: (source: Source) => boolean;
  onDraft: (draft?: Draft, file?: File, selected?: (keyof Draft)[], marker?: Result['marker']) => boolean;
  evidence: (reserveId: string, index: 0 | 1) => string | undefined;
  readPhoto: (ref: string, signal: AbortSignal) => Promise<Blob>;
};

// One action in the originating page. The parent remounts this owner when
// the account, permissions or site change. Drafts never go to local storage.
export default function ContextAction(props: Props) {
  const { open, projects, projectId, lang, task, context, onClose, onSelect } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const project = projects.find(p => p.id === projectId);
  const t = translate(lang);
  const [forms, setForms] = useState<Record<string,Form>>({});
  const scope = JSON.stringify([props.userId, projectId, lang, task, context?.scopeKey, context?.choice,
    context?.reserveId, context?.focus, context?.page, context?.photoRef, context?.matchText]);
  const initial = () => beginForm(task,context);
  const form = forms[scope] ?? initial();
  // Reopen a new snapshot when these read-only site views are requested again.
  useEffect(() => {
    if (!open && (task === 'delays' || task === 'duplicates')) {
      setForms(previous => {
        if (!previous[scope]?.result) return previous;
        return { ...previous, [scope]:{...previous[scope],result:undefined} };
      });
    }
  },[open,scope,task]);
  useEffect(() => {
    const node = dialog.current;
    if (!node || !open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    node.showModal();
    // Android Chrome and iOS can resize just the visual viewport for the keyboard.
    const viewport = window.visualViewport;
    const position = () => {
      if (!viewport) return;
      const input = node.querySelector<HTMLElement>('textarea:focus, input:focus');
      const reduced = viewport.height + 70 < window.innerHeight && viewport.scale === 1;
      node.toggleAttribute('data-keyboard', reduced);
      node.style.setProperty('--visible-height', viewport.height + 'px');
      node.style.setProperty('--visible-top', viewport.offsetTop + 'px');
      if (reduced && input) requestAnimationFrame(() => {
        if (input === document.activeElement) input.scrollIntoView({ block: 'nearest' });
      });
    };
    position();
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      node.close();
      document.body.style.overflow = previous;
    };
  },[open]);

  function update(change: (f: Form) => Form) {
    setForms(previous => {
      const current = change(previous[scope] ?? initial());
      const keep = Object.entries(previous).filter(([key]) => key !== scope);
      // Bound the in-memory session. Prefer retaining edited drafts to media
      // previews or queries which can be reproduced from the active page.
      const hasDraft = (state: Form) => state.edited || state.subject || state.changed || state.versions || state.planDraft;
      const disposable = keep.filter(([,state]) => !hasDraft(state));
      const edited = keep.filter(([,state]) => hasDraft(state));
      return { ...Object.fromEntries([...disposable.slice(-5), ...edited]), [scope]:current };
    });
  }

  function apply(...args: Parameters<Props['onDraft']>) {
    if (!props.onDraft(...args)) return false;
    // The form now contains the reviewed fields and any chosen attachment.
    // Reopening this action must not silently reselect them for replacement.
    setForms(previous => {
      const remaining = { ...previous };
      delete remaining[scope];
      return remaining;
    });
    return true;
  }

  return createPortal(
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="bt-context-title" lang={lang}
      data-bt-i18n-skip="true" data-action={task}
      onKeyDown={event => event.stopPropagation()}
      onCancel={e => { e.preventDefault(); e.stopPropagation(); onClose(); }}>
      <header className={styles.header}>
        {task === 'plan' ? <button type="button" aria-label={t('back')} onClick={onClose}>
          <svg width="22" height="22" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 4l-8 8 8 8"/></svg>
        </button> : <ActionIcon task={task}/>}
        <div><h2 id="bt-context-title">{local(lang,toolNames[task])}</h2>
          {project && <p>{[project.label,task === 'chat' ? undefined : context?.label].filter(Boolean).join(' · ')}</p>}
        </div>
        {task !== 'plan' && <button type="button" aria-label={t('close')} onClick={onClose}>×</button>}
      </header>
      {open && (!project ? <div className={styles.pick}>
        <h3>{t('chooseSite')}</h3>
        {projects.map(p => <button key={p.id} type="button" onClick={() => onSelect(p.id)}>{p.label}<span>→</span></button>)}
      </div> : task === 'summary' ? <SiteSummary key={scope} {...props} project={project.label} form={form} />
        : <Panel {...props} onDraft={apply} key={scope} form={form} update={update} clear={() => setForms({})} />)}
    </dialog>,document.body,
  );
}

function SiteSummary({ userId, projectId, project, lang, form, onNavigate, onClose }: Props & { project: string; form: Form }) {
  const [report, setReport] = useState<SummaryReport>();
  const [error, setError] = useState<Label>();
  const [revision, setRevision] = useState(0);
  const t = translate(lang);
  useEffect(() => {
    setReport(undefined);
    setError(undefined);
    return loadSummary(
      control => callCopilot<SummaryReport>(userId, summaryInput(projectId, lang), control.signal),
      setReport, reason => setError(errorLabel(reason)),
    );
  }, [userId, projectId, lang, revision]);
  const reload = () => setRevision(n => n + 1);
  if (report) return <SummaryThread key={revision} userId={userId} projectId={projectId}
    project={report.siteName || project} form={form} lang={lang} report={report}
    onRefresh={reload} onNavigate={onNavigate}
    onDenied={reason => { setReport(undefined); setError(errorLabel(reason)); }} />;
  return <div className={styles.main}>
    <div className={styles.scroll}>
      {error ? <div role="alert" className={styles.error}>{t(error)}</div> :
        <div className={styles.summaryWait} role="status">{t('summaryWait')}</div>}
    </div>
    {error && <footer className={styles.footer}>
      <button type="button" onClick={reload}>{t('retry')}</button>
      <button type="button" className={styles.primary} onClick={onClose}>{t('close')}</button>
    </footer>}
  </div>;
}

function Panel({ userId, projectId, lang, task, onClose, onDraft, onNavigate, evidence, readPhoto,
  context, form, update, clear }: Props & {
    form: Form; update: (change: (f: Form) => Form) => void; clear: () => void;
  }) {
  const [loaded,setCatalog] = useState<Catalog>();
  const [denied,setDenied] = useState(false);
  const [legacy,setLegacy] = useState(false);
  const combined = task === 'plan' && !!context?.choice && !legacy;
  const pendingCatalog = useRef<AbortController | null>(null);
  const catalog = denied ? undefined : loaded ?? openingPlan(task,form.choice,context?.label);
  const [reload,setReload] = useState(0);
  const [busy,setBusy] = useState(false);
  const [listening,setListening] = useState(false);
  const [editRequest,setEditRequest] = useState(false);
  const [error,setError] = useState<Label>();
  const [loadingError,setLoadingError] = useState<Label>();
  const [filter,setFilter] = useState('');
  const pending = useRef<AbortController | null>(null);
  const consent = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const t = translate(lang);
  const taskNote = local(lang,hints[task]);
  const isLocal = task === 'duplicates' && !!context?.matches?.length;

  function denyAccess(code: Label) {
    if (task === 'plan') { recentPages.clear(); context?.onPlanAccess?.(false); }
    const request = pendingCatalog.current;
    pendingCatalog.current = null;
    request?.abort();
    setDenied(true);
    clear();
    setCatalog(undefined);
    setLoadingError(code);
  }

  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
  }
  useEffect(() => {
    if (isLocal) return;
    if (combined) {
      setDenied(false);
      setLoadingError(undefined);
      return () => { pending.current?.abort(); pending.current=null; };
    }
    const control = new AbortController();
    pendingCatalog.current = control;
    const timeout = setTimeout(() => control.abort(),task === 'plan' ? 125000 : 25000);
    setDenied(false);
    setCatalog(undefined);
    setLoadingError(undefined);
    callCopilot<Catalog>(userId,catalogInput(projectId,lang,task),control.signal)
      .then(data => {
        if (pendingCatalog.current !== control) return;
        setCatalog(data);
        if (!canRun(task,data)) return;
        // Only retrieve photos that are already attached to this record.
        // They are sent for analysis only by the explicit confirmation below.
        const refs: (File|string|undefined)[] = task === 'verify' && context?.choice &&
          data.reserves.some(item => item.id === context.choice)
          ? [evidence(context.choice,0),evidence(context.choice,1)]
          : task === 'photo' ? [context?.file || context?.photoRef] : [];
        if (refs.some((src,i) => src && !form.images[i])) {
          void perform(async ctrl => {
            for (const [i,src] of refs.entries()) {
              if (!src || form.images[i]) continue;
              const image = await loadImage(src,ctrl);
              update(old => {
                const images: Form['images'] = [...old.images];
                images[i] = { ...image, attached:true };
                return { ...old, images };
              });
            }
          });
        }
      })
      .catch(cause => {
        if (pendingCatalog.current !== control) return;
        const code = control.signal.aborted ? 'TIMEOUT' : errorLabel(cause);
        if (code === 'SESSION' || code === 'FORBIDDEN') denyAccess(code);
        else setLoadingError(code);
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      pendingCatalog.current = null;
      clearTimeout(timeout);
      control.abort();
      pending.current?.abort();
      pending.current = null;
    };
    // Parent keys this panel on all resource identities. Do not fetch again
    // because of in-progress input or ref changes in the underlying workspace.
  },[reload,combined]);

  function patch(changes: Partial<Form>) {
    update(old => ({
      ...old, ...changes,
      ...(task === 'plan' && changes.question !== undefined ? {planDraft: !!changes.question.trim()} : {}),
    }));
  }
  function change(changes: Partial<Form>) {
    setError(undefined);
    patch({ ...changes,result:undefined,edited:undefined,subject:undefined,sections:undefined,versions:task === 'reminder' && !('choice' in changes) ? form.versions : undefined,
      markAccepted:false,marker:undefined,changed:undefined,include:undefined,preview:undefined });
  }
  async function perform(action: (control: AbortController) => Promise<void>) {
    if (pending.current) return;
    const control = new AbortController();
    pending.current = control;
    setBusy(true);
    setError(undefined);
    const timeout = setTimeout(() => control.abort(),90000);
    try { await action(control); }
    catch (e) {
      if (pending.current !== control) return;
      const code = errorLabel(e);
      if (code === 'SESSION' || code === 'FORBIDDEN') denyAccess(code);
      else setError(code);
    } finally {
      clearTimeout(timeout);
      if (pending.current === control) { pending.current = null; setBusy(false); }
    }
  }

  function run(input: Input) {
    if (catalog && mayUseModel(task,form,catalog) && !consent.current) {
      if (!window.confirm(t('privacy') + '\n\n' + t('consent'))) return;
      consent.current = true;
    }
    void perform(async control => {
      let preview: string|undefined;
      const result = await callCopilot<Result>(userId,input,control.signal,image => { preview=image; });
      control.signal.throwIfAborted();
      setCatalog(prev => prev && { ...prev,remaining:result.remaining ?? prev.remaining });
      update(previous => ({ ...previous,result,preview,changed:undefined,include:undefined,
        edited:undefined,subject:undefined,sections:undefined,marker:undefined,markAccepted:false }));
      setEditRequest(false);
      requestAnimationFrame(() => {
        if (control.signal.aborted || !output.current || !container.current) return;
        container.current.scrollTop = 0;
        output.current.focus({preventScroll:true});
      });
    });
  }

  async function loadImage(source: File|string, control: AbortController) {
    const file = typeof source === 'string' ? await readPhoto(source,control.signal) : source;
    control.signal.throwIfAborted();
    const image = await preparePhoto(file);
    control.signal.throwIfAborted();
    return image;
  }
  function upload(index: 0|1, source: File|string) {
    void perform(async control => {
      const photo = await loadImage(source,control);
      const images: Form['images'] = [...form.images];
      images[index] = { ...photo,attached:typeof source === 'string' || source === context?.file };
      change({images});
    });
  }

  // The inline warning already comes from authorized records on this page.
  // Inspect it without fetching a catalogue or sending any unsaved text.
  if (isLocal) return <div className={styles.main}>
    <div className={styles.scroll}>
      <p className={styles.bubble}>{form.question}</p>
      <ResultCard lang={lang} result={{ mode:'rules',text:'',sources:context!.matches! }}
        task={task} canExport={false} project="" form={form} patch={patch}
        onSource={source => { if (!onNavigate(source)) setError('stale'); }}/>
    </div>
    <footer className={styles.footer}>
      {error && <div role="alert" className={styles.error}>{t(error)}</div>}
      <button type="button" className={styles.primary} onClick={onClose}>{t('back')}</button>
    </footer>
  </div>;

  if (!catalog) return <div className={styles.pick}>
    {loadingError ? <>
      <p role="alert">{t(loadingError)}</p>
      <button type="button" onClick={() => setReload(value => value + 1)}>{t('retry')}</button>
      <button type="button" onClick={onClose}>{t('back')}</button>
    </> : <p role="status">{t('loading')}</p>}
  </div>;

  // Reading saved exchanges does not consume the AI quota.
  if (task === 'chat') return <SummaryThread userId={userId} projectId={projectId}
    project={catalog.project} catalog={catalog} form={form} lang={lang} context={context}
    onNavigate={onNavigate} onDenied={reason => {
      clear(); setCatalog(undefined); setLoadingError(errorLabel(reason));
    }} />;

  if (task === 'plan') {
    const plan = catalog.plans.find(item => item.id === form.choice);
    if (!plan) return <div className={styles.pick}>
      {form.choice || !catalog.plans.length ? <p role="alert">{t(form.choice ? 'stale' : 'empty')}</p> : <>
        <h3>{t('plans')}</h3>
        {catalog.plans.map(item => <button key={item.id} type="button"
          onClick={() => patch({ choice:item.id, page:'1' })}>{[item.label,item.detail].filter(Boolean).join(' · ')}</button>)}
      </>}
      <button type="button" onClick={onClose}>{t('back')}</button>
    </div>;
    return <PlanReader key={plan.id} userId={userId} projectId={projectId} lang={lang}
      currentPage={context?.choice === plan.id ? context.currentPage : undefined}
      currentPdf={context?.choice === plan.id ? context.currentPdf : undefined}
      onAuthorized={() => { if (context?.choice === plan.id) context.onPlanAccess?.(true); }}
      catalog={catalog} form={form} patch={patch} busy={busy} perform={perform} cancel={cancel}
      error={error} setError={setError} onSource={source => { if (!onNavigate(source)) setError('stale'); }}
      onCatalog={combined && !loaded ? data => {
        if (data) setCatalog(data);
        else setLegacy(true);
      } : undefined}
      loadingCatalog={!loaded} catalogError={loadingError} retryCatalog={() => setReload(value => value + 1)}
      onDenied={denyAccess}
      onBudget={remaining => setCatalog(old => old && { ...old,remaining })} />;
  }

  const kind = selection(task);
  const options = task === 'reminder' && context?.companyIds
    ? catalog.companies.filter(company => context.companyIds!.includes(company.id))
    : kind ? catalog[kind] : [];
  const selected = options.find(item => item.id === form.choice);
  const stale = (kind && form.choice && !selected) || (task === 'reminder' && context?.reserveId &&
    !catalog.reserves.some(r => r.id === context.reserveId));
  const possible = canRun(task,catalog);
  if (stale || !possible) return <div className={styles.pick}>
    <p role="alert">{t(stale ? 'stale' : 'restricted')}</p><button type="button" onClick={onClose}>{t('back')}</button>
  </div>;
  const input = makeInput(task,form,projectId,lang,catalog,context);
  const matches = options.filter(item => item.id === form.choice || [item.label,item.detail,item.id].join(' ').toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const locked = busy || listening;
  const answer = form.result;
  const showSpeech = task === 'dictate';
  const needQuestion = showSpeech || task === 'search';
  const hasImages = task === 'photo' || task === 'verify';
  const isDraft = task === 'dictate' || task === 'photo';
  const page = task === 'search' && !!form.choice;
  const review = !!answer && !editRequest;
  const photo = form.images[0];
  const preview = task === 'photo' ? photo?.data : form.preview;
  const confirmed = review && task === 'photo' && form.markAccepted
    ? (form.marker === undefined ? answer.marker : form.marker ?? undefined) : undefined;
  const isComparison = task === 'verify' && !!photo && !!form.images[1];
  const selectedKeys = selectedFields(form,context);
  const budget = typeof catalog.remaining === 'number' && <small className={styles.budget}>
    {catalog.remaining.toLocaleString(lang,{maximumFractionDigits:1})} {t('available')}
  </small>;
  const navigate = (source: Source) => {
    if (locked) return;
    if (!onNavigate(source)) setError('stale');
  };
  const hasEdits = form.changed || form.edited !== undefined || form.subject !== undefined || Object.values(form.versions || {}).some(v => v?.edited !== undefined || v?.subject !== undefined);
  const special = task === 'reminder' || task === 'visit' || isDraft;
  const hasVisual = isComparison || (review && !!preview);
  const contextualLabel = selected && <div className={styles.context}>
    <strong>{selected.label}</strong>{selected.detail && <small>{selected.detail}</small>}
  </div>;
  return <div className={styles.main}>
    <div ref={container} className={styles.scroll}>
      <div className={review && hasVisual ? styles.reviewPair : styles.stack}>
        {review && hasVisual && <div className={styles.pinned}>
          {isComparison ? <Comparison lang={lang} before={photo!.data} after={form.images[1]!.data}/> :
            <MarkedImage src={preview!} lang={lang} plan={false} suggested={answer.marker}
              marker={form.marker} onMark={marker => patch({marker,markAccepted:false})}
              accepted={form.markAccepted} onAccept={task === 'photo' && answer.draft
                ? markAccepted => patch({markAccepted}) : undefined}/>}
        </div>}
        <div className={styles.stack}>
          {kind && (context?.choice || review) && contextualLabel}
          {task === 'reminder' && <div className={styles.stack}>
            <div role="group" aria-label={t('tone')} className={styles.segment}>
              {(['warm','brief','firm'] as const).map(item =>
                <button key={item} type="button" disabled={locked} aria-pressed={form.tone === item}
                  onClick={() => {
                    update(previous => changeTone(previous,item)); setError(undefined); setEditRequest(false);
                  }}>{t(item)}</button>)}
            </div><small>{t('variant')}</small>
          </div>}
          {review ? <div ref={output} tabIndex={-1} aria-live="polite" className={styles.stack}>
            {form.question && <p className={styles.bubble}>{form.question}</p>}
            <ResultCard key={form.tone ?? task} result={answer} task={task} lang={lang} project={catalog.project}
              context={context} form={form} patch={patch} canExport={catalog.canExport} onSource={navigate} company={selected?.label}/>
          </div> : <fieldset className={styles.entry} disabled={busy}>
            <p className={styles.hint}>{taskNote}</p>
            {kind && !context?.choice && options.length > 12 && <label>{t('filter')}
              <input type="search" placeholder={t(kind) + '…'} value={filter} onChange={e => setFilter(e.target.value)}/>
              {!matches.length && <small>{t('noMatch')}</small>}
            </label>}
            {kind && !context?.choice && <label>{t(kind)}
              <select aria-label={t(kind)} value={form.choice} onChange={e => {
                change({choice:e.target.value, images:[], page:'1'}); setFilter('');
              }}>
                <option value="">{t(task === 'search' ? 'allDocs' : task === 'duplicates' ? 'allSnags' : 'choose')}</option>
                {matches.map(item => <option key={item.id} value={item.id}>{[item.label,item.detail].filter(Boolean).join(' · ')}</option>)}
              </select>
              {!options.length && <small>{t('empty')}</small>}
            </label>}
            {page && <label>{t('page')}
              <input type="number" inputMode="numeric" min={1} max={9999} value={form.page} onChange={e => change({page:e.target.value})}/>
              {task === 'search' && <small>{t('pages')}</small>}
            </label>}
            {hasImages && <div className={styles.photos}>
              {isComparison && <Comparison lang={lang} before={photo!.data} after={form.images[1]!.data}/>}
              {([0,1] as const).slice(0,task === 'verify' ? 2 : 1).map(i => {
                const image = form.images[i];
                const existing = task === 'verify' ? form.choice && evidence(form.choice,i) : context?.file || context?.photoRef;
                const caption = task === 'photo' ? t(image ? 'chooseFile' : 'add') : t(i === 0 ? 'before' : 'after');
                return <div key={i} className={styles.photoSingle}>
                  <label className={styles.file} data-change={isComparison}>
                    {image && !isComparison && <img src={image.data} alt=""/>}
                    <span>{image ? '' : '+ '}{caption}</span>
                    <input type="file" aria-label={caption} accept="image/jpeg,image/webp,image/png,image/avif,image/heic,image/heif"
                      onChange={e => { const f=e.target.files?.[0]; e.target.value=''; if (f) upload(i,f); }}/>
                  </label>
                  {existing && !image && <button type="button" onClick={() => upload(i,existing)}>{t('attached')}</button>}
                  {image && <button type="button" onClick={() => {
                    const images: Form['images'] = [...form.images]; images[i] = undefined; change({images});
                  }}>{t('remove')}</button>}
                </div>;
              })}
              {photo && photo.data === form.images[1]?.data && <small role="alert">{t('same')}</small>}
            </div>}
            {acceptsQuestion(task,form) && <>
              <label>
                {t(task === 'dictate' ? 'transcription' : needQuestion ? 'question' : 'notes')}
                <textarea maxLength={4000} value={form.question} rows={task==='dictate' ? 4 : 3}
                  placeholder={task === 'dictate' ? t('example3') : needQuestion ? t('prompt') : ''}
                  onChange={e => change({question:e.target.value})}
                  onKeyDown={e => { if (input && !locked && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(input); } }}
                />
              </label>
              <div className={styles.tools}>
                {showSpeech && <SpeechButton lang={lang} listening={listening} onListening={setListening}
                  onFailure={() => setError('voiceFallback')} onText={text => {
                    setError(undefined);
                    update(f => ({...f,question:(f.question+' '+text).trim(),result:undefined}));
                  }}/>}
                {form.question.length > 3500 && <small>{form.question.length > 4000 ? t('shorten') : form.question.length+' / 4 000'}</small>}
              </div>
            </>}
            {mayUseModel(task,form,catalog) && <small>{t('privacy')}</small>}
            {form.question && <button type="button" className={styles.reset} disabled={locked}
              onClick={() => {
                if (window.confirm(t('confirmClear'))) {
                  update(() => ({...beginForm(task,context),question:'',result:undefined}));setError(undefined);setFilter('');
                }
              }}>{t('reset')}</button>}
          </fieldset>}
        </div>
      </div>
    </div>
    <footer className={styles.footer}>
      {error ? <div className={styles.error} role="alert">{t(error)}</div> : budget}
      {busy ? <><span role="status">{t('pending')}</span><button type="button" onClick={cancel}>{t('stop')}</button></> :
        review ? <>
          <button type="button" onClick={() => {
            if (input && task === 'delays') { run(input); return; }
            if (hasEdits && !window.confirm(t('replace'))) return;
            setEditRequest(true); setError(undefined); if (container.current) container.current.scrollTop = 0;
          }}>{t(task === 'delays' ? 'repeat' : 'change')}</button>
          {answer.draft && catalog.canCreate ? <button className={styles.primary} type="button"
            disabled={!selectedKeys.length && (!photo || photo.attached) && !confirmed}
            onClick={() => {
              if (!onDraft(form.changed ?? answer.draft,photo?.attached ? undefined : photo?.file,selectedKeys,confirmed)) setError('stale');
            }}>{t('apply')}</button> :
            <button type="button" className={styles.primary} onClick={onClose}>{t('back')}</button>}
        </> : <>
          {editRequest && answer && <button type="button" onClick={() => setEditRequest(false)}>{t('seeDraft')}</button>}
          <button type="button" className={styles.primary} disabled={!input || locked} onClick={() => { if (input) run(input); }}>
            {t(special ? 'prepare' : 'go')}<span aria-hidden="true">→</span>
          </button>
        </>}
    </footer>
  </div>;
}
