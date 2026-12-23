'use client';

import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Choice, Lang, PlanPin, Result } from '../../../../lib/copilot/contracts';
import { comparePlans, featureName, matchesPlanFeature, roomTranslation, type FeatureKind, type MemoryRequest, type PlanFeature,
  type PlanScope, type PlanTools, type ReviewAction } from '../../../../lib/copilot/plan-intelligence';
import { usePlanTools } from '../../../../lib/copilot/usePlanTools';
import { pinLabels, pinsForPage } from '../../../../lib/copilot/planPinView';
import { loadPlanDocument } from './client';
import { errorLabel, local, translate, type Label } from './copy';
import type { PlanDocument, PlanPreview } from './read-file';
import { categories, moveDraft, onPage, reviewFeature, searchText, type DraftFeature } from './plan-layer';
import styles from './PlanReader.module.css';

export function planLabels(lang:Lang) {
  const l = (fr:string,en:string,es:string) => local(lang,[fr,en,es]);
  return {
    zone: l('Zone à vérifier', 'Area to check', 'Zona por verificar'),
    nameZone: l('Nommer la zone', 'Name this area', 'Nombrar la zona'),
    axis: l('Axe', 'Grid line', 'Eje'),
    axes: l('Axes', 'Grid lines', 'Ejes'),
    projected: l('Calage sur le plan', 'Projected from sheet', 'Proyección del plano'),
    outline: l('Contour indicatif. Vérifiez les limites avant de valider.', 'Approximate outline. Check the boundaries before confirming.', 'Contorno aproximado. Comprueba los límites antes de confirmar.'),
    elements:l('Éléments','Elements','Elementos'),
    compare:l('Comparer','Compare','Comparar'),
    place:l('Touchez le plan pour placer le repère.','Tap the plan to place the marker.','Toca el plano para colocar el marcador.'),
    anchored:l('Repère retrouvé sur la page','Matched on this page','Coincidencia en esta página'),
    ambiguous:l('Plusieurs correspondances possibles','Multiple possible matches','Varias coincidencias posibles'),
    review:l('À vérifier sur le plan','Check on the plan','Verificar en el plano'),
    partial:l('Lecture partielle de la page.','Partial page reading.','Lectura parcial de la página.'),
    memoryError:l('Corrections indisponibles.','Corrections unavailable.','Correcciones no disponibles.'),
    project:l('Modifications enregistrées pour vous sur cette page.','Changes saved for you on this page.','Cambios guardados para ti en esta página.'),
    consent:l('Les éléments détectés et vos corrections pertinentes seront inclus.','Detected elements and your relevant corrections will be included.','Se incluirán los elementos detectados y tus correcciones pertinentes.'),
    saved:l('Modifications enregistrées.','Changes saved.','Cambios guardados.'),
    add:l('Ajouter','Add','Añadir'), confirm:l('Valider','Confirm','Validar'), reject:l('Ignorer','Ignore','Ignorar'),
    edit:l('Corriger','Edit','Corregir'), undo:l('Annuler la dernière modification','Undo last change','Deshacer el último cambio'),
    save:l('Enregistrer','Save','Guardar'), cancel:l('Annuler','Cancel','Cancelar'),
    kind:l('Catégorie','Category','Categoría'), name:l('Libellé','Label','Nombre'),
    all:l('Tous','All','Todos'), list:l('Liste','List','Lista'),
    confirmed:l('Validé','Confirmed','Validado'), detected:l('Détecté','Detected','Detectado'),
    search:l('Rechercher sur cette page','Search this page','Buscar en esta página'),
    none:l('Aucun élément identifié sur cette page.','No elements identified on this page.','No se han identificado elementos en esta página.'),
    empty:l('Aucun résultat','No matches','Sin resultados'),
    linked:l('Réserves dans la zone','Issues in the area','Incidencias en la zona'),
    ask:l('Expliquer cet élément','Explain this element','Explicar este elemento'),
    trace:l('Tracer sur le plan','Draw on the plan','Dibujar en el plano'),
    points:l('Placez les points dans l’ordre','Place the points in order','Marca los puntos en orden'),
    last:l('Retirer le dernier point','Remove last point','Quitar el último punto'),
    point:l('Placer un repère','Place a marker','Colocar un marcador'),
    estimate:l('Estimation selon l’étalonnage','Estimate using plan calibration','Estimación según la calibración'),
    missingScale:l('Étalonnez le plan dans le suivi pour obtenir une mesure.','Calibrate the plan in progress tracking to measure.','Calibra el plano en el seguimiento para medir.'),
    choose:l('Choisir un deuxième plan','Select a second plan','Elegir otro plano'),
    shared:l('En commun','In common','En común'), moved:l('Position différente','Different position','Posición distinta'),
    added:l('Sur le deuxième uniquement','Second plan only','Solo en el segundo'),
    removed:l('Sur le premier uniquement','First plan only','Solo en el primero'),
    caution:l('Comparaison des éléments identifiés, à vérifier si les cadrages diffèrent.','Compares identified elements. Check for differences in framing.','Se comparan los elementos identificados. Comprueba los encuadres.'),
    noCompare:l('Impossible de comparer sans éléments identifiés sur chaque page.','Both pages need identified elements for comparison.','La comparación requiere elementos identificados en ambas páginas.'),
  };
}

export function Evidence({result,lang,disabled,locate}: {
  result:Result; lang:Lang; disabled:boolean; locate(item:PlanFeature):void;
}) {
  const words = planLabels(lang);
  const hits = result.evidence?.filter(item => item && onPage(item) && item.label);
  if (!result.reliability && !hits?.length) return null;
  return <div className={styles.evidence} data-status={result.reliability}>
    <strong>{words[result.reliability || 'review']}</strong>
    {hits?.map((item,i) => <button key={i} type="button" disabled={disabled}
      onClick={() => locate({...item,id:'evidence-'+i,kind:'label'})}>⌖ {item.label}</button>)}
  </div>;
}

function MemoryStatus({tools,lang}:{tools:PlanTools;lang:Lang}) {
  const t = translate(lang);
  if (tools.error) return <div role="alert" className={styles.actions}>
    {tools.error === 'CONFLICT' ? local(lang,['Page modifiée. Rechargez les corrections.','Page changed. Reload your corrections.','Página modificada. Vuelve a cargar las correcciones.']) : planLabels(lang).memoryError}
    <button type="button" onClick={tools.reload} disabled={tools.busy}>{t('retry')}</button></div>;
  if (!tools.ready || tools.busy) return <small role="status">{t('loading')}</small>;
  return null;
}

type ExplorerProps = {
  lang:Lang; tools:PlanTools; writable:boolean; pins:PlanPin[]; focusPin(pin:PlanPin):void; partial?:boolean;
  target?:PlanFeature; show(value?:PlanFeature):void; draft?:DraftFeature; edit(value?:DraftFeature):void;
  ask?:(question:string)=>void;
};

function Editor({lang,draft,edit,save,disabled}:{
  lang:Lang; draft:DraftFeature; edit(value?:DraftFeature):void; save():void; disabled:boolean;
}) {
  const words = planLabels(lang);
  const {feature, tracing, placed} = draft;
  const vertices = feature.polygon || [];
  const reset = (kind:FeatureKind,trace:boolean) =>
    edit({...draft,tracing:trace,placed:false,feature:{...feature,kind,polygon:undefined}});
  return <fieldset className={styles.editor} disabled={disabled}>
    <legend>{draft.action === 'add' ? words.add : words.edit}</legend>
    <div className={styles.actions}>
      <select aria-label={words.kind} value={feature.kind} onChange={event => {
        const kind = event.target.value as FeatureKind;
        if (tracing || vertices.length) reset(kind,false);
        else edit({...draft,feature:{...feature,kind}});
      }}>{categories.map(kind => <option value={kind} key={kind}>{featureName(kind,lang)}</option>)}</select>
      <input placeholder={words.name} aria-label={words.name} maxLength={140} value={feature.label}
        onChange={event => edit({...draft,feature:{...feature,label:event.target.value}})}/>
    </div>
    {(feature.kind === 'room' || feature.kind === 'network') && <div className={styles.actions}>
      <button type="button" onClick={() => reset(feature.kind,!tracing)}>{tracing ? words.point : words.trace}</button>
      {tracing && <button type="button" disabled={!vertices.length} onClick={() => {
        const empty:DraftFeature = {...draft,placed:false,feature:{...feature,polygon:undefined}};
        edit(vertices.slice(0,-1).reduce(moveDraft,empty));
      }}>↶ {words.last}</button>}
    </div>}
    <small role="status">{tracing ? words.points+' · '+vertices.length+' / '+(feature.kind === 'room' ? 3 : 2)+' min.' : words.place}</small>
    <div className={styles.actions}>
      <button type="button" onClick={() => edit()}>{words.cancel}</button>
      <button type="button" className={styles.commit} disabled={!placed || !feature.label.trim()} onClick={save}>{words.save}</button>
    </div>
    <small>{words.project}</small>
  </fieldset>;
}

export function Explorer({lang,tools,writable,pins,focusPin,partial,target,show,draft,edit,ask}:ExplorerProps) {
  const words = planLabels(lang);
  const labels = pinLabels(lang);
  const [kind,setKind] = useState<FeatureKind|''|'axis'|'zone'>('');
  const [query,setQuery] = useState('');
  const [saved,setSaved] = useState(false);
  const features = [...tools.features,...(tools.suggestions ?? [])];
  const group = (f:typeof features[number]) => f.candidate ? 'zone' : f.axis ? 'axis' : f.kind;
  const typeName = (f:typeof features[number]) => f.candidate ? words.zone : f.axis ? words.axis : featureName(f.kind,lang);
  const selected = features.find(item => item.id === target?.id);
  const needle = searchText(query);
  const matches = features.filter(item => (!kind || group(item) === kind) && (!needle || matchesPlanFeature(item,lang,needle)))
    .sort((a,b) => categories.indexOf(a.kind)-categories.indexOf(b.kind) || a.y-b.y || a.x-b.x);
  const disabled = !tools.ready || tools.busy;
  const save = async (action:ReviewAction,value:PlanFeature) => {
    setSaved(false);
    if (!await tools.save({action,feature:reviewFeature(value)})) return;
    edit();
    show(action === 'reject' || action === 'undo' ? undefined : value);
    setSaved(true);
  };
  return <section className={styles.explorer}>
    <MemoryStatus tools={tools} lang={lang}/>
    {saved && !draft && <small role="status">{words.saved}</small>}
    {partial && <small>{words.partial}</small>}
    {draft ? <Editor draft={draft} edit={edit} lang={lang} disabled={disabled}
      save={() => void save(draft.action,draft.feature)}/> : selected ? <>
      <div className={styles.actions}>
        <button type="button" disabled={tools.busy} onClick={() => {setSaved(false);show();}}>‹ {words.list}</button>
        <small>{typeName(selected)} · {selected.confirmed ? '✓ '+words.confirmed : selected.reference || selected.candidate ? words.review : words.detected}</small>
      </div>
      <h3>{selected.label}</h3>
      {roomTranslation(selected,lang) && <strong>{roomTranslation(selected,lang)}</strong>}
      {selected.reference && !selected.candidate && <strong>{words.projected} {selected.reference}</strong>}
      {(selected.reference || selected.candidate) && <small>{words.outline}</small>}
      {selected.room && <p>{featureName('room',lang)} · {selected.room}</p>}
      {!selected.reference && !selected.candidate && selected.polygon?.length && (selected.kind === 'network' || selected.kind === 'room') ?
        <small>{!tools.calibrated ? words.missingScale :
          typeof selected.area === 'number' || typeof selected.length === 'number' ?
          <>{words.estimate} · <strong>{[
            selected.area !== undefined && selected.area.toLocaleString(lang,{maximumFractionDigits:2})+' m²',
            selected.length !== undefined && selected.length.toLocaleString(lang,{maximumFractionDigits:2})+' m',
          ].filter(Boolean).join(' · ')}</strong></> : words.review}</small> : null}
      {writable && <div className={styles.actions}>
        {!selected.confirmed && !selected.candidate && <button type="button" disabled={disabled} className={styles.commit}
          onClick={() => void save('confirm',selected)}>{words.confirm}</button>}
        <button type="button" disabled={disabled}
          onClick={() => edit({action:'correct',feature:reviewFeature(selected.candidate ? {...selected,label:''} : selected),placed:true})}>{selected.candidate ? words.nameZone : words.edit}</button>
        <button type="button" disabled={disabled} onClick={() => void save('reject',selected)}>{words.reject}</button>
      </div>}
      {!!selected.pins.length && <>
        <strong>{words.linked}</strong>
        {pins.filter(pin => selected.pins.includes(pin.number)).map(pin =>
          <button type="button" key={pin.number} className={styles.item} disabled={tools.busy}
            onClick={() => focusPin(pin)}>#{pin.number} · {pin.title} · {labels.status(pin)}</button>)}
      </>}
      {!selected.candidate && <button type="button" disabled={!ask || tools.busy} onClick={() => ask?.(words.ask+' · '+selected.label+
        ' ('+selected.x.toFixed(1)+' %, '+selected.y.toFixed(1)+' %)')}>{words.ask}</button>}
    </> : <>
      <div className={styles.actions}>
        <select aria-label={words.kind} value={kind} onChange={event => setKind(event.target.value as typeof kind)}>
          <option value="">{words.all} · {features.length}</option>
          {(['zone','axis'] as const).map(k => features.some(f=>group(f)===k) &&
            <option key={k} value={k}>{k==='axis'?words.axes:words.zone} · {features.filter(f=>group(f)===k).length}</option>)}
          {categories.map(k => <option key={k} value={k}>{featureName(k,lang)} · {features.filter(f => group(f) === k).length}</option>)}
        </select>
        {writable && <button type="button" disabled={disabled} onClick={() => {
          edit({action:'add',placed:false,feature:{id:crypto.randomUUID(),kind:kind==='axis'?'symbol':kind==='zone'?'room':kind || 'room',label:'',x:50,y:50}});
        }}>+ {words.add}</button>}
      </div>
      {!!features.length && <input type="search" aria-label={words.search} placeholder={words.search}
        value={query} onChange={event => setQuery(event.target.value)}/>}
      {tools.ready && !matches.length && <p>{features.length ? words.empty : words.none}</p>}
    </>}
    {writable && !draft && <>
      {tools.canUndo && <button type="button" disabled={disabled} onClick={() => void save('undo',{
        id:'undo',label:'undo',kind:'label',x:0,y:0,
      })}>↶ {words.undo}</button>}
      {selected && <small>{words.project}</small>}
    </>}
    {!draft && !selected && matches.map(item => <button type="button" key={item.id} className={styles.item}
      disabled={tools.busy} onClick={() => {setSaved(false);show(item);}}>
      <span>{item.confirmed && '✓ '}{item.label}
        <small>{[typeName(item),roomTranslation(item,lang),item.reference && !item.candidate && words.projected+' '+item.reference,item.room,item.pins.length && labels.count(item.pins.length),
          item.kind === 'symbol' && Math.round(item.x)+' %, '+Math.round(item.y)+' %'].filter(Boolean).join(' · ')}</small>
      </span>›</button>)}
  </section>;
}

type ComparisonProps = {
  userId:string; scope:PlanScope; request:MemoryRequest; alternatives:Choice[]; tools:PlanTools; partial?:boolean;
  highlight(item?:PlanFeature):void; onDenied(key:Label):void;
  render(other:PlanPreview,caption:string,point:PlanFeature|undefined,scale:number):ReactNode;
};

export function Comparison({userId,scope,request,alternatives,tools,partial,highlight,onDenied,render}:ComparisonProps) {
  const {projectId,lang} = scope;
  const words = planLabels(lang);
  const t = translate(lang);
  const [planId,setPlanId] = useState('');
  const [page,setPage] = useState(1);
  const [count,setCount] = useState(0);
  const [preview,setPreview] = useState<PlanPreview>();
  const [failure,setFailure] = useState<Label>();
  const [retry,setRetry] = useState(0);
  const [target,setTarget] = useState<PlanFeature>();
  const [scale,setScale] = useState(1);
  const doc = useRef<PlanDocument | null>(null);
  const otherScope = preview && {planId,projectId,lang,assetId:preview.assetId,page};
  const pins = useMemo(() => pinsForPage(preview,page,count).items,[preview,page,count]);
  const other = usePlanTools(otherScope,preview?.analysis,pins,request,React);
  const diff = useMemo(() => comparePlans(tools.features,other.features),[tools.features,other.features]);
  const name = alternatives.find(choice => choice.id === planId)?.label || '';
  function select(id:string, next:number) {
    if (id !== planId) { doc.current = null; setCount(0); }
    setTarget(undefined); setScale(1); highlight();
    setPlanId(id); setPage(next); setFailure(undefined); setPreview(undefined);
  }
  useEffect(() => {
    if (!planId) return;
    const controller = new AbortController();
    const {signal} = controller;
    let active = true;
    const timeout = setTimeout(() => controller.abort(),45000);
    async function read() {
      try {
        const load = doc.current || await loadPlanDocument(userId,{projectId,planId,task:'plan',lang},signal);
        signal.throwIfAborted();
        doc.current = load;
        const item = await load(page,signal,n => { if (active && n <= 9999) setCount(n); });
        signal.throwIfAborted();
        if (active) setPreview(item);
      } catch (reason) {
        if (!active) return;
        const code = errorLabel(reason);
        if (code === 'SESSION' || code === 'FORBIDDEN') onDenied(code);
        else setFailure(code);
      } finally { clearTimeout(timeout); }
    }
    void read();
    return () => {active = false; clearTimeout(timeout); controller.abort();};
    // Parent callbacks change on each render without changing the selected document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[userId,projectId,planId,lang,page,retry]);
  const groups = [
    {heading:words.moved,items:diff.moved},
    {heading:words.added,items:diff.added.map(to => ({to,from:undefined}))},
    {heading:words.removed,items:diff.removed.map(from => ({from,to:undefined}))},
  ];
  return <section className={styles.explorer}>
    <div className={styles.actions}>
      <select aria-label={words.choose} value={planId} onChange={event => select(event.target.value,1)}>
        <option value="">{words.choose}</option>
        {alternatives.map(item => <option value={item.id} key={item.id}>{[item.label,item.detail].filter(Boolean).join(' · ')}</option>)}
      </select>
      {count > 1 && <select aria-label={t('page')+' · '+name} value={page} className={styles.secondaryPage}
        onChange={event => select(planId,Number(event.target.value))}>
        {Array.from({length:count},(_,i) => <option key={i} value={i+1}>{t('page')} {i+1}</option>)}
      </select>}
    </div>
    {!preview ? failure ? <div role="alert">{t(failure)}
      <button type="button" onClick={() => {doc.current=null; setFailure(undefined); setRetry(n => n+1);}}>{t('retry')}</button>
    </div> : planId && <small role="status">{t('loading')}</small> : <>
      <div className={styles.secondPlan}>
        {render(preview,name+' · '+t('page')+' '+page,target,scale)}
        <button type="button" aria-label={t(scale===1?'zoom':'fit')} onClick={() => setScale(scale===1?4:1)}>{scale===1?'＋':'−'}</button>
      </div>
      <MemoryStatus tools={tools} lang={lang}/>
      <MemoryStatus tools={other} lang={lang}/>
      {(partial || preview.analysis?.partial) && <small>{words.partial}</small>}
      {tools.features.length && other.features.length ? <>
        <strong>{words.shared} · {diff.common}</strong>
        <small>{words.caution}</small>
        {groups.map(({heading,items}) => <details key={heading} className={styles.differences}>
          <summary>{heading} · {items.length}</summary>
          {items.map(({from,to}) => {
            const item = (from || to)!;
            return <button type="button" className={styles.item} key={item.id} onClick={() => {
              setTarget(to); setScale(to ? 2 : 1); highlight(from);
            }}>{item.label} · {featureName(item.kind,lang)} ›</button>;
          })}
        </details>)}
      </> : !(tools.busy || other.busy) && <p>{words.noCompare}</p>}
    </>}
  </section>;
}
