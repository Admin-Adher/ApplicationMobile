import { useState, useMemo, useRef, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  initialPicker, reportItems, pickerModel, reportLanguage, todayStamp, localize, emptyFilters, toggleFilter,
  type PickerProps, type ReportSource, type ReportSnapshot, type Filters, type Item,
} from '../../../lib/reportPicker';
import css from './ReportPicker.module.css';

const icons = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6',
  filters: 'M3 7h3m5 0h10M3 17h10m5 0h3M11 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  eye: 'M2 12Q12 -4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  down: 'M6 9l6 6 6-6', close: 'M5 5l14 14m-14 0L19 5',
  expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
  shrink:'M9 3v6H3m18 0h-6V3m0 18v-6h6M3 15h6v6',
  file:'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h6',
  back:'M20 12H4m7-7-7 7 7 7', download:'M4 16v5h16v-5M12 3v13m-5-5 5 5 5-5',
};
function Icon({name}:{name:keyof typeof icons}) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85"
    aria-hidden="true" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

function Overlay({children, label, close, sheet=false}:{
  children:ReactNode; label:string; close:()=>void; sheet?:boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog = ref.current!;
    const old = document.body.style.overflow;
    if (!sheet) document.body.style.overflow = 'hidden';
    dialog.showModal();
    return ()=>{ dialog.close(); if (!sheet) document.body.style.overflow=old; };
  },[sheet]);
  return createPortal(<dialog ref={ref} aria-label={label} className={css.modal+' '+(sheet?css.sheet:'')}
    onCancel={e=>{ e.preventDefault(); e.stopPropagation(); close(); }}
    onClick={e=>{
      if (e.currentTarget!==e.target) return;
      const r=e.currentTarget.getBoundingClientRect();
      if(e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom)close();
    }}>{children}</dialog>,document.body);
}

export default function ReportPicker<T extends ReportSource>(props:PickerProps<T>) {
  const saved = useRef<ReportSnapshot | null>(null);
  if(props.open===false || typeof document==='undefined') return null;
  return <PickerBody {...props} selectionRef={props.selectionRef ?? saved}/>;
}

// The two apps resolve React from separate packages. Keep state in the host,
// while sharing the selection and submit logic in the platform-neutral model.
function useReportPicker<T extends ReportSource>(props: PickerProps<T>) {
  const [state, update] = useState(() => initialPicker(props));
  const lock = useRef(false);
  const day = todayStamp();
  const labels = state.previewIds ? props.language : reportLanguage(props.uiLanguage);
  const rows = useMemo(() => reportItems(props, state.scope, labels, day),
    [props.rows, props.plans, props.planId, props.planName, props.hasPhoto, props.includeArchived, state.scope, labels, day]);
  useEffect(() => {
    if (props.selectionRef) props.selectionRef.current = state.snapshot;
  }, [props.selectionRef, state.snapshot]);
  return pickerModel(props, state, update, lock, rows);
}

function PickerBody<T extends ReportSource>(props:PickerProps<T>) {
  const p = useReportPicker(props);
  const t = (fr:string,en:string,es:string)=>localize(p.lang,fr,en,es);
  const [draft,setDraft] = useState<Filters|null>(null);
  const [choosing,setChoosing] = useState(false);
  const [expanded,expand] = useState(false);
  const [search,showSearch] = useState(false);
  const [failed,setFailed] = useState(false);
  const [limit,setLimit] = useState(100);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const previousScroll = useRef(0);
  const selected = p.selected.length;
  const total = p.items.length;
  const plan = t('Ce plan','This plan','Este plano');
  const global = t('Tout le chantier','Entire site','Toda la obra');
  const scope = p.scope==='plan' ? props.planName || plan : p.scope==='global' ? global : t('Réserves','Issues','Incidencias');
  const label = t('Préparer le rapport PDF','Prepare PDF report','Preparar el informe PDF');
  const previewLabel = t('Aperçu du PDF','PDF preview','Vista previa del PDF');
  const filterLabel = t('Filtres','Filters','Filtros')+(p.chips.length?' ('+p.chips.length+')':'');
  const queryLabel = t('N°, titre, zone ou entreprise','Number, title, area or company','N.º, título, zona o empresa');
  const scopeLabel = t('Périmètre du rapport','Report scope','Alcance del informe');
  const closeLabel = t('Fermer','Close','Cerrar');
  const close = ()=>{
    if(p.busy) return;
    if(expanded)expand(false);
    else if(p.preview) {setFailed(false);p.endPreview()}
    else props.onClose();
  };
  useEffect(()=>{
    if (all.current) all.current.indeterminate=selected>0&&!p.all;
  },[p.all,selected,p.preview]);
  useEffect(()=>{
    if(list.current)list.current.scrollTop=0;
    previousScroll.current=0;
    setLimit(100);
  },[p.scope,p.query,p.filters]);
  useEffect(()=>{
    if(list.current)list.current.scrollTop=p.preview?0:previousScroll.current;
  },[p.preview]);
  useEffect(()=>{ if(search)input.current?.focus(); },[search]);

  const filterButton=<button type="button" className={css.filtersButton} aria-haspopup="dialog"
    onClick={()=>setDraft(p.filters)}><Icon name="filters"/>{filterLabel}</button>;
  const presets=(model:Filters,apply:(f:Filters)=>void) => <div className={css.presets}>
    {p.presets(model).map(option=><button type="button" key={option.key} aria-pressed={option.active}
      onClick={()=>apply(option.filters)}>{option.label}<span>{option.count}</span></button>)}
  </div>;
  const changeScope = (next:'plan'|'global')=>{p.setScope(next);setChoosing(false)};
  const scopeButtons=<div className={css.scopes}>
    <button type="button" aria-pressed={p.scope==='plan'} onClick={()=>changeScope('plan')}>{plan}
      {choosing && <small>{props.planName}</small>}</button>
    <button type="button" aria-pressed={p.scope==='global'} onClick={()=>changeScope('global')}>{global}
      {choosing && <small>{props.projectName}</small>}</button>
  </div>;
  function renderRow(item:Item<T>){
    const checked=p.isChecked(item.id);
    const pin=item.number!==null?'#'+item.number:'';
    const details=<>
      {pin && <span className={css.pin}>{pin}</span>}
      <span className={css.copy}><strong>{pin && <span className={css.inlinePin}>{pin} </span>}{item.title}</strong>
        <small>{item.subtitle}</small></span>
      <span className={css.badge} style={{color:item.color,background:item.background}}>{item.statusLabel}</span>
      <span className={item.overdue?css.late:css.date}>{item.deadline}</span>
    </>;
    return p.preview ? <div className={css.row} key={item.id}>{details}</div> :
      <label className={css.row+' '+(checked?'':css.unchecked)} key={item.id}>
        <input type="checkbox" checked={checked} aria-label={[pin,item.title,item.subtitle].filter(Boolean).join(' ')}
          onChange={()=>p.toggle(item.id)} />{details}
      </label>;
  }
  const visible = p.preview ? p.selected : p.items;
  const count = selected+' '+t('sur','of','de')+' '+total;
  const prepare = t('Préparation…','Preparing…','Preparando…');
  const closeButton = <button type="button" className={css.icon} onClick={close}
    aria-label={closeLabel} disabled={p.busy}><Icon name="close"/></button>;
  return <Overlay label={p.preview?previewLabel:label} close={close}>
    <div className={css.frame+' '+(expanded?css.expanded:'')+' '+(p.preview?css.review:'')}>
      <header className={css.header}>
        <span className={css.doc}><Icon name="file"/></span>
        <div className={css.heading}>
          <small>{props.projectName || 'BuildTrack'}</small>
          <strong>{p.preview?previewLabel:label}</strong>
        </div>
        {closeButton}
      </header>
      {!p.preview && <>
        <div className={css.tools}>
          <div className={css.phone}>
            {closeButton}
            <button type="button" className={css.where} onClick={()=>setChoosing(true)}
              disabled={p.scope==='list'} aria-haspopup="dialog" aria-label={p.scope==='list'?scope:scopeLabel}>
              <span><small>{props.projectName||'BuildTrack'}</small><strong>{scope}</strong></span>
              {p.scope!=='list'&&<Icon name="down"/>}
            </button>
            <button type="button" className={css.icon} aria-label={queryLabel} aria-expanded={search}
              onClick={()=>{if(search)p.setQuery('');showSearch(!search)}}><Icon name="search"/></button>
            {filterButton}
          </div>
          <div className={css.desktop}>
            <div className={css.scopeRow}><strong>{scope}</strong>{p.scope!=='list'&&scopeButtons}</div>
            {presets(p.filters,p.setFilters)}
          </div>
          <div className={css.searchBar+' '+(search||p.query?css.searching:'')}>
            <label className={css.search}><Icon name="search"/>
              <input ref={input} type="search" aria-label={queryLabel} value={p.query} placeholder={queryLabel}
                onChange={e=>p.setQuery(e.target.value)}
                onKeyDown={e=>{if(e.key==='Enter')e.currentTarget.blur();}}/>
            </label>
            {filterButton}
            <button type="button" className={css.clear} aria-label={closeLabel}
              onClick={()=>{showSearch(false);p.setQuery('')}}><Icon name="close"/></button>
          </div>
          {p.chips.length>0&&<div className={css.chips}>
            {p.chips.map(chip=><button type="button" key={chip.key}
              onClick={()=>p.setFilters({...p.filters,[chip.key]:null})}>{chip.label} <Icon name="close"/></button>)}
          </div>}
        </div>
        <div className={css.check}>
          <label><input ref={all} type="checkbox" checked={p.all} disabled={!total}
            onChange={()=>p.selectVisible(!p.all)}/><b aria-live="polite">{count}</b></label>
          <button type="button" disabled={!total} onClick={()=>p.selectVisible(!p.all)}>
            {p.all?t('Tout décocher','Deselect all','Desmarcar todo'):t('Tout cocher','Select all','Marcar todo')}</button>
          <button type="button" className={css.grow} aria-pressed={expanded} onClick={()=>expand(!expanded)}>
            <Icon name={expanded?'shrink':'expand'}/>{expanded?t('Réduire','Collapse','Reducir'):t('Agrandir','Expand','Ampliar')}</button>
        </div>
      </>}
      {p.preview && <div className={css.previewHead}>
        <strong>{scope}</strong>
        <span>{selected} · {props.language.toUpperCase()}</span>
      </div>}
      {p.stale && <div role="alert" className={css.warning}>{t('La sélection a changé. Revenez à la liste pour la vérifier.',
        'The selection changed. Go back to review it.','La selección cambió. Vuelve a la lista para revisarla.')}</div>}
      {failed && <div role="alert" className={css.warning}>{t('Échec du téléchargement. Réessayez.','Download failed. Try again.','Error de descarga. Inténtalo de nuevo.')}</div>}
      <div className={css.list} ref={list} data-report-list onScroll={e=>{
        const el=e.currentTarget;
        if(el.scrollHeight-el.scrollTop-el.clientHeight<240&&limit<visible.length)setLimit(n=>n+100);
      }}>
        {visible.slice(0,limit).map(renderRow)}
        {limit<visible.length && <button className={css.more} type="button" onClick={()=>setLimit(n=>n+100)}>{t('Afficher la suite','Show more','Ver más')}</button>}
        {!visible.length && <div className={css.empty}>
          <strong>{t('Aucune réserve trouvée','No matching issues','No hay incidencias')}</strong>
          {!p.preview&&(p.chips.length>0||p.query)&&<button type="button" onClick={()=>{p.setFilters(emptyFilters());p.setQuery('')}}>
            {t('Effacer les filtres et la recherche','Clear search and filters','Borrar búsqueda y filtros')}</button>}
        </div>}
      </div>
      <footer className={css.footer}>
        {!p.preview ? <>
          <div className={css.footCount}><strong>{count}</strong><small>{t('Sélection du PDF','PDF selection','Selección del PDF')}</small></div>
          <select aria-label={t('Langue du PDF','PDF language','Idioma del PDF')} value={props.language}
            onChange={e=>props.onLanguage(e.target.value as PickerProps<T>['language'])}>
            <option value="fr">Français</option><option value="es">Español</option><option value="en">English</option>
          </select>
          <button type="button" disabled={!selected||p.busy} className={css.primary}
            onClick={()=>{ previousScroll.current=list.current?.scrollTop??0;p.beginPreview(); }}>
            <Icon name="eye"/>{previewLabel}<b>{selected}</b></button>
        </> : <>
          <button type="button" onClick={close} disabled={p.busy}><Icon name="back"/>{t('Retour','Back','Volver')}</button>
          <button type="button" className={css.primary} disabled={p.busy||!selected||p.stale}
            onClick={()=>{setFailed(false);void p.submit('download').catch(()=>setFailed(true))}}>
            <Icon name="download"/>{p.busy?prepare:t('Télécharger PDF','Download PDF','Descargar PDF')}</button>
        </>}
      </footer>
    </div>
    {choosing && <Overlay label={scopeLabel} sheet close={()=>setChoosing(false)}>
      <header className={css.sheetHeader}><strong>{scopeLabel}</strong>
        <button type="button" aria-label={closeLabel} className={css.icon} onClick={()=>setChoosing(false)}><Icon name="close"/></button></header>
      {scopeButtons}
    </Overlay>}
    {draft && <Overlay label={filterLabel} sheet close={()=>setDraft(null)}>
      <header className={css.sheetHeader}><strong>{t('Filtrer les réserves','Filter issues','Filtrar incidencias')}</strong>
        <button type="button" aria-label={closeLabel} className={css.icon} onClick={()=>setDraft(null)}><Icon name="close"/></button></header>
      <div className={css.groups}>
        {presets(draft,setDraft)}
        {p.groups.map(({key,label,options})=><fieldset key={key}>
          <legend><span>{label}
            <button type="button" onClick={()=>setDraft({...draft,[key]:null})} aria-pressed={draft[key]===null}>
              {draft[key]===null?'✓ ':''}{t('Tout inclure','Include all','Incluir todo')}</button></span></legend>
          <div>{options.map(option=><label key={option.key}>
            <input type="checkbox" checked={draft[key]?.includes(option.key)??false}
              onChange={()=>setDraft(toggleFilter(draft,key,option.key))}/>{option.label}</label>)}</div>
        </fieldset>)}
      </div>
      <footer className={css.footer}>
        <button type="button" onClick={()=>setDraft(emptyFilters())}>{t('Réinitialiser','Reset','Restablecer')}</button>
        <button type="button" className={css.primary} onClick={()=>{p.setFilters(draft);setDraft(null)}}>
          {t('Afficher','Show','Mostrar')} ({p.count(draft)})</button>
      </footer>
    </Overlay>}
  </Overlay>;
}
