'use client';

import type { Adjacent } from '../../../../lib/copilot/plan-connectivity';
import { technicalHint } from '../../../../lib/copilot/plan-technical-network';
import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Choice, Lang, PlanPin, Result } from '../../../../lib/copilot/contracts';
import { sectorSummary, comparePlans, featureName, matchesPlanFeature, roomTranslation, type FeatureKind, type LocatedFeature, type MemoryRequest, type PinRoom, type PlanFeature,
  type PlanScope, type PlanTools, type ReviewAction } from '../../../../lib/copilot/plan-intelligence';
import { withInitialReviews, type InitialReviews } from '../../../../lib/copilot/plan-initial-reviews';
import { usePlanTools } from '../../../../lib/copilot/usePlanTools';
import { axisKey, matchesAxisLabel } from '../../../../lib/copilot/plan-axis-view';
import { pinLabels } from '../../../../lib/copilot/planPinView';
import { loadPlanDocument } from './client';
import { errorLabel, local, translate, type Label } from './copy';
import type { PlanDocument, PlanFrame, PlanPreview } from './read-file';
import { indexElements } from './plan-explorer-index';
import { categories, moveDraft, onPage, reviewFeature, searchText, type DraftFeature } from './plan-layer';
import styles from './PlanReader.module.css';

export function planLabels(lang:Lang) {
  const l = (fr:string,en:string,es:string) => local(lang,[fr,en,es]);
  return {
    byRoom:l('Réserves par pièce','Issues by room','Incidencias por estancia'),
    pending:l('À vérifier','To check','Por verificar'),
    manual:l('Lien manuel','Manual link','Vínculo manual'),
    auto:l('Automatique','Automatic','Automático'),
    suggested:l('Suggestion','Suggestion','Sugerencia'),
    issueSearch:l('N° ou titre de la réserve','Issue number or title','Número o título de la incidencia'),
    privateLink:l('Vos liens sont personnels. Le repère et son numéro restent inchangés.',
      'Your links are private. The marker and its number stay unchanged.',
      'Tus vínculos son personales. El marcador y su número no cambian.'),
    margin:l('Le cadre bleu indique la marge d’incertitude du repère.',
      'The blue box shows the marker’s position uncertainty.',
      'El recuadro azul indica el margen de incertidumbre del marcador.'),
    orange:l('Contour orange','Orange outline','Contorno naranja'),
    sector:l('Zone indicative. Nommez cette zone dans « Éléments » avant de rattacher une réserve.',
      'Approximate area. Name this area in Elements before linking an issue.',
      'Zona orientativa. Nómbrala en Elementos antes de vincular una incidencia.'),
    nearby:l('Choisir une pièce voisine','Choose a nearby room','Elegir una estancia cercana'),
    bind:l('Rattacher à cette pièce','Link to this room','Vincular a esta estancia'),
    unbind:l('Retirer le lien manuel','Remove manual link','Quitar el vínculo manual'),
    skip:l('Laisser en attente','Leave pending','Dejar pendiente'),
    noRoom:l('Aucune pièce voisine avec un contour. Vérifiez ou nommez une zone dans les éléments du plan.',
      'No nearby room has an outline. Check or name an area in the plan elements.',
      'No hay estancias cercanas con contorno. Verifica o nombra una zona en los elementos del plano.'),
    viewOnly:l('Consultation uniquement pour cette réserve.','This issue is read-only.','Esta incidencia es de solo lectura.'),
    zone: l('Zone à vérifier', 'Area to check', 'Zona por verificar'),
    learned: l('D’après vos exemples · À vérifier', 'Based on your examples · To check', 'Según tus ejemplos · Por verificar'),
    teach: (name: string) => l('Utiliser « ' + name + ' » comme exemple sur mes autres plans de ce chantier',
      'Use “' + name + '” as an example on my other plans for this project',
      'Usar «' + name + '» como ejemplo en mis otros planos de esta obra'),
    exampleHint: l('Pour en faire un exemple, tracez la pièce et nommez-la Chambre, WC, Bureau…',
      'To use this room as an example, draw its outline and name it Bedroom, Toilet, Office…',
      'Para usarla como ejemplo, traza la estancia y llámala Dormitorio, Inodoro, Oficina…'),
    removeExample: l('Pour retirer cet exemple, décochez la case et enregistrez.',
      'To remove this example, clear the checkbox and save.',
      'Para retirar este ejemplo, desmarca la casilla y guarda los cambios.'),
    ineligible: l('Cette modification retirera l’exemple.', 'This change will remove the example.',
      'Este cambio retirará el ejemplo.'),
    inferredUse: l('Usage supposé', 'Inferred use', 'Uso supuesto'),
    pointOnly: l('Équipement repéré. Les limites de la pièce restent à tracer.',
      'Fixture located. The room still needs an outline.',
      'Equipamiento localizado. Falta trazar los límites de la estancia.'),
    nameZone: l('Nommer la zone', 'Name this area', 'Nombrar la zona'),
    axis: l('Axe', 'Grid line', 'Eje'),
    axes: l('Axes', 'Grid lines', 'Ejes'),
    outsideAxes: l('Hors axes', 'Excluding grid lines', 'Sin ejes'),
    axisSearch: l('Rechercher un axe…', 'Search grid lines…', 'Buscar un eje…'),
    wholeAxis: l('Axe entier', 'Whole line', 'Eje completo'),
    axisEnd: (n:number) => l('Extrémité ', 'End ', 'Extremo ')+n,
    twoEnds: l('2 extrémités', '2 ends', '2 extremos'),
    partialAxis: l('Segment repéré', 'Detected segment', 'Segmento detectado'),
    oneEnd: l('Repère seul', 'Single marker', 'Marcador individual'),
    addCallout: l('Ajouter une bulle', 'Add callout', 'Añadir burbuja'),
    endReview: l('Choisissez une extrémité pour vérifier son repère.', 'Select an end to review its marker.', 'Selecciona un extremo para revisar su marcador.'),
    printedAxes: l('Les axes imprimés restent visibles sur le PDF.', 'Printed grid lines remain visible on the PDF.', 'Los ejes impresos siguen visibles en el PDF.'),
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
    noCompare:l('La comparaison nécessite des éléments hors axes sur les deux pages.','Both pages need elements other than grid lines for comparison.','La comparación requiere elementos distintos de los ejes en ambas páginas.'),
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

// A pair is a display hint from the geometric grouping step. Never infer a
// line just because two symbols have the same name.
export function axisPair(feature?:PlanFeature) {
  const ends = feature?.axisEnds;
  if (!feature?.axis || feature.kind!=='symbol' || ends?.length!==2 || !ends.every(onPage)) return;
  if (ends[0].x===ends[1].x && ends[0].y===ends[1].y) return;
  return ends;
}

// A verified segment can have only one printed marker. The far tip is
// geometry, never a second marker, edit target or label.
export function axisTip(feature:PlanFeature) {
  const tip = feature.axisTip;
  if (!feature.axis || feature.kind!=='symbol' || feature.axisEnds || !tip || !onPage(tip)) return;
  if (tip.x!==feature.x || tip.y!==feature.y) return tip;
}

type ExplorerProps = {
  connections?:Adjacent[];
  lang:Lang; tools:PlanTools; writable:boolean; pins:PlanPin[]; focusPin(pin:PlanPin):void; partial?:boolean;
  view:{main:LocatedFeature[];axes:LocatedFeature[]}; startWithAxes:boolean;
  axisEnd?:0|1; focusAxis(end?:0|1):void;
  target?:LocatedFeature; show(value?:PlanFeature):void; draft?:DraftFeature; edit(value?:DraftFeature):void;
  ask?:(question:string)=>void;
  openRooms():void;
};

function Editor({lang,draft,edit,save,disabled,exampleName,wasExample}:{
  exampleName:PlanTools['exampleName']; wasExample?:boolean;
  lang:Lang; draft:DraftFeature; edit(value?:DraftFeature):void; save():void; disabled:boolean;
}) {
  const words = planLabels(lang);
  const {feature, tracing, placed} = draft;
  const vertices = feature.polygon || [];
  const example = feature.kind === 'room' && exampleName?.(feature);
  const reset = (kind:FeatureKind,trace:boolean) =>
    edit({...draft,tracing:trace,placed:false,feature:{...feature,kind,polygon:undefined}});
  return <fieldset className={styles.editor} disabled={disabled}>
    <legend>{draft.action === 'add' ? words.add : words.edit}</legend>
    <div className={styles.actions}>
      <select aria-label={words.kind} value={feature.kind} onChange={event => {
        const kind = event.target.value as FeatureKind;
        if (tracing || vertices.length) reset(kind,false);
        else edit({...draft,feature:{...feature,kind}});
      }}>{categories.map(kind => <option value={kind} key={kind}>{feature.axis && kind==='symbol' ? words.axis : featureName(kind,lang)}</option>)}</select>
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
    {example ? <>
      <label style={{display:'flex',alignItems:'center',gap:10,minHeight:44,cursor:'pointer'}}>
        <input type="checkbox" checked={!!feature.teach} style={{width:20,height:20,flexShrink:0,accentColor:'var(--blue)'}}
          onChange={event => edit({...draft,feature:{...feature,teach:event.target.checked ? true : undefined}})}/>
        {words.teach(example)}
      </label>
      {wasExample && <small>{words.removeExample}</small>}
    </> : <>
      {feature.kind === 'room' && exampleName && <small>{words.exampleHint}</small>}
      {wasExample && <small>{words.ineligible}</small>}
    </>}
    <div className={styles.actions}>
      <button type="button" onClick={() => edit()}>{words.cancel}</button>
      <button type="button" className={styles.commit} disabled={!placed || !feature.label.trim()} onClick={save}>{words.save}</button>
    </div>
    <small>{words.project}</small>
  </fieldset>;
}

export function Explorer({lang,connections,tools,writable,pins,focusPin,partial,target,show,draft,edit,ask,openRooms,
  view,startWithAxes,axisEnd,focusAxis}:ExplorerProps) {
  const words = useMemo(()=>planLabels(lang),[lang]);
  const labels = useMemo(()=>pinLabels(lang),[lang]);
  const [kind,setKind] = useState<FeatureKind|''|'axis'|'zone'>(startWithAxes ? 'axis' : '');
  const [query,setQuery] = useState('');
  const [saved,setSaved] = useState(false);
  const {main,axes}=view;
  const index = useMemo(() => indexElements(main),[main]);
  const typeName = React.useCallback((f:LocatedFeature) => f.learned ? words.learned : f.candidate ? (f.inferred ? words.inferredUse : words.zone) : f.axis ? words.axis : featureName(f.kind,lang),[lang,words]);
  const pair=axisPair(target);
  // Resolve the original marker for each operation. In particular, never
  // write the first id with the second end's coordinates or affect both.
  const originals = target && pair?.map(end=>{
    const matches = tools.features.filter(f=>f.axis && f.kind==='symbol' &&
      f.x===end.x && f.y===end.y && axisKey(f.label)===axisKey(target.label));
    return matches.length===1 ? matches[0] : undefined;
  });
  const source = axisEnd===undefined ? undefined : originals?.[axisEnd];
  const selected = source ?? target;
  const canReview = !pair || !!source;
  const filter = kind==='axis' && !axes.length ? '' : kind;
  const showingList = !selected && !draft;
  const matches = useMemo(() => {
    if (!showingList) return [];
    if (filter==='axis') return axes.filter(item=>matchesAxisLabel(item.label,query.trim()));
    const needle = searchText(query);
    const rows = filter ? index.groups.get(filter) ?? [] : index.all;
    return needle ? rows.filter(item => matchesPlanFeature(item,lang,needle)) : rows;
  },[showingList,index,filter,axes,query,lang]);
  const visibleRows = useMemo(() => matches.map(item => <button type="button" key={item.id} className={styles.item}
      disabled={tools.busy} onClick={() => {setSaved(false);show(item);}}>
      <span>{item.confirmed && !axisPair(item) && '✓ '}{item.label}
        <small>{[typeName(item),roomTranslation(item,lang),item.reference && !item.candidate && words.projected+' '+item.reference,item.room,item.pins.length && labels.count(item.pins.length),
          item.candidate && !item.reference && 'x '+Math.round(item.x)+' % · y '+Math.round(item.y)+' %',
          item.axis && (axisPair(item) ? words.twoEnds : axisTip(item) ? words.partialAxis : words.oneEnd),
          item.kind === 'symbol' && 'x '+Math.round(item.x)+' % · y '+Math.round(item.y)+' %'].filter(Boolean).join(' · ')}</small>
      </span>›</button>),[matches,tools.busy,show,typeName,lang,words,labels]);
  const disabled = !tools.ready || tools.busy;
  const save = async (action:ReviewAction,value:PlanFeature) => {
    setSaved(false);
    if (!await tools.save({action,feature:{
      ...reviewFeature(value),
      ...(value.teach && (action==='add' || action==='correct') ? {teach:true} : {}),
    }})) return;
    if (action==='add' || action==='correct') { setQuery(''); setKind(value.axis && value.kind==='symbol' ? 'axis' : ''); }
    if (filter==='axis' && (action==='reject' || action==='undo')) setQuery('');
    edit();
    show(action === 'reject' || action === 'undo' ? undefined : value);
    setSaved(true);
  };
  return <section className={styles.explorer}>
    <MemoryStatus tools={tools} lang={lang}/>
    {saved && !draft && <small role="status">{words.saved}</small>}
    {partial && <small>{words.partial}</small>}
    {draft ? <Editor draft={draft} edit={edit} lang={lang} disabled={disabled}
      exampleName={tools.exampleName} wasExample={selected?.teach}
      save={() => void save(draft.action,draft.feature)}/> : selected ? <>
      <div className={styles.actions}>
        <button type="button" disabled={tools.busy} onClick={() => {setSaved(false);show();}}>‹ {words.list}</button>
        <small>{typeName(selected)}{!selected.learned && canReview && ' · '+(selected.confirmed ? '✓ '+words.confirmed : selected.reference || selected.candidate ? words.review : words.detected)}</small>
      </div>
      <h3>{selected.label}</h3>
      {technicalHint(selected,lang) && <small>{technicalHint(selected,lang)}</small>}
      {!!connections?.length && <>
        <strong>{lang==='fr'?'Liaisons à vérifier':lang==='es'?'Conexiones por verificar':'Connections to check'}</strong>
        {connections.map(({item,caption})=><button type="button" className={styles.item} key={item.id} disabled={disabled}
          onClick={()=>{setSaved(false);show(item);}}><span>{caption} ›</span></button>)}
      </>}
      {pair && <>
        <div className={styles.actions} role="group" aria-label={words.axis+' '+selected.label}>
          <button type="button" aria-pressed={axisEnd===undefined} onClick={()=>focusAxis()}>{words.wholeAxis}</button>
          {([0,1] as const).map(index=><button type="button" key={index} aria-pressed={axisEnd===index}
            onClick={()=>focusAxis(index)}>{originals?.[index]?.confirmed && '✓ '}{words.axisEnd(index+1)}</button>)}
        </div>
        {writable && !canReview && <small>{words.endReview}</small>}
      </>}
      {roomTranslation(selected,lang) && <strong>{roomTranslation(selected,lang)}</strong>}
      {selected.reference && !selected.candidate && <strong>{words.projected} {selected.reference}</strong>}
      {(selected.reference || selected.candidate) && <small>{selected.candidate && !selected.polygon ? words.pointOnly : words.outline}</small>}
      {selected.room && <p>{featureName('room',lang)} · {selected.room}</p>}
      {!selected.reference && !selected.candidate && selected.polygon?.length && (selected.kind === 'network' || selected.kind === 'room') ?
        <small>{!tools.calibrated ? words.missingScale :
          typeof selected.area === 'number' || typeof selected.length === 'number' ?
          <>{words.estimate} · <strong>{[
            selected.area !== undefined && selected.area.toLocaleString(lang,{maximumFractionDigits:2})+' m²',
            selected.length !== undefined && selected.length.toLocaleString(lang,{maximumFractionDigits:2})+' m',
          ].filter(Boolean).join(' · ')}</strong></> : words.review}</small> : null}
      {writable && <div className={styles.actions}>
        {!selected.confirmed && !selected.candidate && <button type="button" disabled={disabled || !canReview} className={styles.commit}
          onClick={() => void save('confirm',selected)}>{words.confirm}</button>}
        <button type="button" disabled={disabled || !canReview}
          onClick={() => edit({action:'correct',placed:true,feature:{
            ...reviewFeature(selected.candidate ? {...selected,label:''} : selected),
            ...(selected.axis ? {axis:true as const} : {}),
            ...(selected.teach ? {teach:true} : {}),
          }})}>{selected.candidate ? words.nameZone : words.edit}</button>
        <button type="button" disabled={disabled || !canReview} onClick={() => void save('reject',selected)}>{words.reject}</button>
      </div>}
      {!!selected.pins.length && <>
        <strong>{words.linked}</strong>
        {pins.filter(pin => selected.pins.includes(pin.number)).map(pin =>
          <button type="button" key={pin.number} className={styles.item} disabled={tools.busy}
            onClick={() => focusPin(pin)}>#{pin.number} · {pin.title} · {labels.status(pin)}</button>)}
      </>}
      {!selected.candidate && <button type="button" disabled={!ask || tools.busy} onClick={() => ask?.(words.ask+' · '+
        (selected.kind==='symbol' ? typeName(selected)+' ' : '')+selected.label+
        ' ('+selected.x.toFixed(1)+' %, '+selected.y.toFixed(1)+' %)')}>{words.ask}</button>}
    </> : <>
      {!!tools.pinRooms?.length && <button type="button" className={styles.byRoom} disabled={disabled} onClick={openRooms}>
        <strong>{words.byRoom}</strong>
        <span>{words.pending} · {tools.pinRooms.filter(item => !item.room).length}</span>
      </button>}
      <div className={styles.actions}>
        <select aria-label={words.kind} value={filter} onChange={event => {
          const next = event.target.value as typeof kind;
          if ((filter==='axis') !== (next==='axis')) setQuery('');
          setKind(next);
        }}>
          <option value="">{axes.length ? words.outsideAxes : words.all} · {main.length}</option>
          {!!axes.length && <option value="axis">{words.axes} · {axes.length}</option>}
          {index.groups.has('zone') && <option value="zone">{words.zone} · {index.groups.get('zone')?.length}</option>}
          {categories.map(k => <option key={k} value={k}>{featureName(k,lang)} · {index.groups.get(k)?.length ?? 0}</option>)}
        </select>
        {writable && <button type="button" disabled={disabled} onClick={() => {
          edit({action:'add',placed:false,feature:{id:crypto.randomUUID(),kind:filter==='axis'?'symbol':filter==='zone'?'room':filter || 'room',label:'',x:50,y:50}});
        }}>+ {filter==='axis' ? words.addCallout : words.add}</button>}
      </div>
      {filter==='axis' && <small>{words.printedAxes}</small>}
      {!!(filter==='axis' ? axes.length : main.length) && <input type="search"
        aria-label={filter==='axis' ? words.axisSearch : words.search} placeholder={filter==='axis' ? words.axisSearch : words.search}
        value={query} onChange={event => setQuery(event.target.value)}/>}
      {tools.ready && !matches.length && <p>{main.length || axes.length ? words.empty : words.none}</p>}
    </>}
    {writable && !draft && <>
      {tools.canUndo && <button type="button" disabled={disabled} onClick={() => void save('undo',{
        id:'undo',label:'undo',kind:'label',x:0,y:0,
      })}>↶ {words.undo}</button>}
      {selected && <small>{words.project}</small>}
    </>}
    {visibleRows}
  </section>;
}

type RoomPanelProps = Pick<ExplorerProps,'tools'|'writable'|'lang'> & {
  item?:PinRoom; selected?:LocatedFeature; preview?:LocatedFeature;
  pick(number?:number):void; choose(id:string):void; changed():void;
};

export function RoomPanel({tools,lang,writable,item,selected,preview,pick,choose,changed}:RoomPanelProps) {
  const words = planLabels(lang);
  const labels = pinLabels(lang);
  const [query,setQuery] = useState('');
  const [pending,setPending] = useState(false);
  const [saved,setSaved] = useState(false);
  const rows = tools.pinRooms ?? [];
  const name = (room:LocatedFeature) => [room.label,roomTranslation(room,lang)].filter(Boolean).join(' · ');
  const state = (row:PinRoom) => !row.room ? words.pending : row.manual ? words.manual : words.auto;
  const editable = writable && !!tools.bindPin && !!item?.pin.id;
  const disabled = !tools.ready || tools.busy || !!tools.error;
  const needle = searchText(query.trim());
  const number = /^#?\d+$/.test(needle) ? Number(needle.replace('#','')) : undefined;
  const visible = rows.filter(row => (!pending || !row.room) &&
    (!needle || (number !== undefined ? row.pin.number === number :
      searchText(row.pin.title+' '+(row.room ? name(row.room) : sectorSummary(row,lang))).includes(needle))))
    .sort((a,b) => Number(!!a.room)-Number(!!b.room) || a.pin.number-b.pin.number);

  async function save(action:'link'|'unlink'|'undo') {
    if (disabled || !writable) return;
    if (action !== 'undo' && (!editable || !item || (action === 'link' ? !selected : !item.manual))) return;
    setSaved(false);
    const ok = action === 'undo'
      ? await tools.save({action,feature:{id:'undo',label:'undo',kind:'label',x:0,y:0}})
      : item && await tools.bindPin?.(item.pin,action === 'link' ? selected : undefined);
    if (ok) { changed(); setSaved(true); }
  }
  return <section className={styles.explorer} aria-label={words.byRoom}>
    <MemoryStatus tools={tools} lang={lang}/>
    {tools.ready && !tools.error && <>
      {saved && <small role="status">{words.saved}</small>}
      {!item ? <>
        <input type="search" value={query} onChange={event => setQuery(event.target.value)}
          aria-label={words.issueSearch} placeholder={words.issueSearch}/>
        <div className={styles.actions}>
          <button type="button" aria-pressed={!pending} onClick={() => setPending(false)}>{words.all} · {rows.length}</button>
          <button type="button" aria-pressed={pending} onClick={() => setPending(!pending)}>
            {words.pending} · {rows.filter(row => !row.room).length}
          </button>
        </div>
        <small>{words.privateLink}</small>
        {!visible.length && <p>{words.empty}</p>}
        {visible.map(row => <button key={row.pin.number} type="button" className={styles.item} disabled={disabled}
          aria-label={[labels.label(row.pin),state(row),row.room && name(row.room)].filter(Boolean).join(' · ')}
          onClick={() => {setSaved(false);pick(row.pin.number);}}>
          <span>#{row.pin.number} · {row.pin.title}
            <small data-pending={!row.room}>{state(row)}{row.room ? ' · '+name(row.room) : ''}</small>
            {row.suggested && <small>{words.suggested} · {name(row.suggested)}</small>}
            {!!row.sectors?.length && <small>{sectorSummary(row,lang)}</small>}
          </span>›</button>)}
      </> : <>
        <h3>#{item.pin.number} · {item.pin.title}</h3>
        <strong data-pending={!item.room} aria-live="polite">{state(item)}{item.room ? ' · '+name(item.room) : ''}</strong>
        {editable && item.manual && <button type="button" disabled={disabled} onClick={() => void save('unlink')}>{words.unbind}</button>}
        <small>{words.margin}</small>
        {preview && <small className={styles.orange} aria-live="polite">{words.orange} · {name(preview)}</small>}
        {!!item.candidates.length && <>
          <strong>{words.nearby}</strong>
          {item.candidates.map(candidate => <button type="button" key={candidate.id} className={styles.candidate}
            aria-pressed={selected?.id === candidate.id} disabled={disabled} onClick={() => {setSaved(false);choose(candidate.id);}}>
            {name(candidate)}
          </button>)}
        </>}
        {!!item.sectors?.length && <p>{sectorSummary(item,lang)}</p>}
        {!item.candidates.length && !item.room && <p>{item.sectors?.length ? words.sector : words.noRoom}</p>}
        <small>{editable ? words.privateLink : words.viewOnly}</small>
        {editable && !!item.candidates.length && (!item.manual || (selected && selected.id !== item.room?.id)) &&
          <button type="button" className={styles.bind} disabled={disabled || !selected} onClick={() => void save('link')}>{words.bind}</button>}
        {!item.room && <button type="button" disabled={disabled} onClick={() => {setSaved(false);pick();}}>{words.skip}</button>}
      </>}
      {writable && tools.canUndo && <button type="button" disabled={disabled} onClick={() => void save('undo')}>↶ {words.undo}</button>}
    </>}
  </section>;
}

type Difference = {from?:PlanFeature;to?:PlanFeature};

// Collapsed changes can contain hundreds of rows on a large plan. Only
// mount their buttons when requested and preserve the native summary.
function ChangeGroup({heading,items,lang,select}:{
  heading:string; items:Difference[]; lang:Lang; select(change:Difference):void;
}) {
  const [open,setOpen] = useState(false);
  return <details className={styles.differences} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>{heading} · {items.length}</summary>
    {open && items.map(change => {
      const item = (change.from || change.to)!;
      return <button type="button" className={styles.item} key={item.id}
        onClick={() => select(change)}>{item.label} · {featureName(item.kind,lang)} ›</button>;
    })}
  </details>;
}

const noPins:PlanPin[] = [];

type ComparisonProps = {
  userId:string; scope:PlanScope; request:MemoryRequest; alternatives:Choice[]; tools:PlanTools; partial?:boolean;
  highlight(item?:PlanFeature):void; onDenied(key:Label):void;
  render(other:PlanFrame,caption:string,point:PlanFeature|undefined,scale:number):ReactNode;
};

export function Comparison({userId,scope,request,alternatives,tools,partial,highlight,onDenied,render}:ComparisonProps) {
  const {projectId,lang} = scope;
  const words = planLabels(lang);
  const t = translate(lang);
  const [planId,setPlanId] = useState('');
  const [page,setPage] = useState(1);
  const [count,setCount] = useState(0);
  const [preview,setPreview] = useState<PlanPreview>();
  const [interim,setInterim] = useState<PlanFrame>();
  const [failure,setFailure] = useState<Label>();
  const [retry,setRetry] = useState(0);
  const [target,setTarget] = useState<PlanFeature>();
  const [scale,setScale] = useState(1);
  const doc = useRef<PlanDocument | null>(null);
  // Once the server has authorized this exact asset and the reader
  // has confirmed the page exists, fetch its reviews during extraction.
  const [asset,setAsset] = useState<string>();
  const [initial,setInitial] = useState<InitialReviews>();
  const otherScope = useMemo(() => asset && count>=page && page>=1
    ? {planId,projectId,lang,assetId:asset,page} : undefined,
    [asset,count,page,planId,projectId,lang]);
  const otherRequest = useMemo(() => withInitialReviews(userId,initial,request),[userId,initial,request]);
  const other = usePlanTools(otherScope,preview?.analysis,noPins,otherRequest,React,'comparison');
  const comparable = !!preview && tools.features.some(f=>!f.axis) && other.features.some(f=>!f.axis);
  const diff = useMemo(() => {
    if (!comparable) return;
    const {common,moved,added,removed} = comparePlans(tools.features,other.features);
    return {common,moved,added:added.map(to=>({to})),removed:removed.map(from=>({from}))};
  },[comparable,tools.features,other.features]);
  const name = alternatives.find(choice => choice.id === planId)?.label || '';
  function select(id:string, next:number) {
    if (id !== planId) { doc.current = null; setInitial(undefined); setAsset(undefined); setCount(0); }
    setTarget(undefined); setScale(1); highlight();
    setPlanId(id); setPage(next); setFailure(undefined); setPreview(undefined); setInterim(undefined);
  }
  useEffect(() => {
    if (!planId) return;
    const controller = new AbortController();
    const {signal} = controller;
    let active = true;
    const timeout = setTimeout(() => controller.abort(),210000);
    async function read() {
      try {
        const load = doc.current || await loadPlanDocument(userId,{projectId,planId,task:'plan',lang,page},signal,undefined,
          (assetId,_pins,reviews) => {
            if (active && !signal.aborted) { setInitial(() => reviews); setAsset(assetId); }
          },undefined,'comparison');
        signal.throwIfAborted();
        doc.current = load;
        const item = await load(page,signal,n => { if (active && n <= 9999) setCount(n); },
          frame => { if (active && !signal.aborted && frame.page===page) setInterim(frame); });
        signal.throwIfAborted();
        if (active) { setInterim(undefined); setPreview(item); }
      } catch (reason) {
        if (!active) return;
        setInterim(undefined);
        const code = signal.aborted ? 'TIMEOUT' : errorLabel(reason);
        if (code === 'SESSION' || code === 'FORBIDDEN') onDenied(code);
        else setFailure(code);
      } finally { clearTimeout(timeout); }
    }
    void read();
    return () => {active = false; clearTimeout(timeout); controller.abort();};
    // Parent callbacks change on each render without changing the selected document.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[userId,projectId,planId,lang,page,retry]);
  const frame = preview ?? interim;
  function choose({from,to}:Difference) {
    setTarget(to); setScale(to ? 2 : 1); highlight(from);
  }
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
    {frame && <div className={styles.secondPlan}>
        {render(frame,name+' · '+t('page')+' '+page,target,scale)}
        <button type="button" aria-label={t(scale===1?'zoom':'fit')} onClick={() => setScale(scale===1?4:1)}>{scale===1?'＋':'−'}</button>
    </div>}
    {!preview ? failure ? <div role="alert">{t(failure)}
      <button type="button" onClick={() => {doc.current=null; setInitial(undefined); setAsset(undefined); setCount(0); setFailure(undefined); setRetry(n => n+1);}}>{t('retry')}</button>
    </div> : planId && <small role="status">{t(interim?'readingFile':'loading')}</small> : <>
      <MemoryStatus tools={tools} lang={lang}/>
      <MemoryStatus tools={other} lang={lang}/>
      {(partial || preview.analysis?.partial) && <small>{words.partial}</small>}
      {diff ? <>
        <strong>{words.shared} · {diff.common}</strong>
        <small>{words.caution}</small>
        <ChangeGroup heading={words.moved} lang={lang} items={diff.moved} select={choose}/>
        <ChangeGroup heading={words.added} lang={lang} items={diff.added} select={choose}/>
        <ChangeGroup heading={words.removed} lang={lang} items={diff.removed} select={choose}/>
      </> : !(tools.busy || other.busy) && <p>{words.noCompare}</p>}
    </>}
  </section>;
}
