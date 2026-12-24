'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '../../../../lib/copilot/contracts';
import type { PlanAnalysis, PlanFeature } from '../../../../lib/copilot/plan-intelligence';
import type { InkMark } from '../../../../lib/copilot/plan-ink-types';
import { neighbours, type Adjacent } from '../../../../lib/copilot/plan-connectivity';
import { airDrawing, serviceDescription } from '../../../../lib/copilot/trial/plan-service-description';
import { errorLabel, local, translate } from './copy';
import type { PlanDocument, PlanFrame } from './read-file';
import styles from './PlanReader.module.css';

export const trialTitle = (lang:Lang) => local(lang,['Réseaux · Essai','Networks · Trial','Redes · Prueba']);

type Props = {
  read: PlanDocument; page: number; assetId: string; lang: Lang; title: string; onBack(): void;
  onDenied(code:'SESSION' | 'FORBIDDEN'): void;
  render(frame:PlanFrame, focus:PlanFeature|undefined, connections:Adjacent[], zoom:number,
    fail:()=>void, mark?:InkMark): React.ReactNode;
};
// Translate detector-generated categories only. Printed codes stay unchanged.
const categories = new Map<string,[string,string]>([
  ['Eau froide',['Cold water','Agua fría']],
  ['Eau chaude',['Hot water','Agua caliente']],
  ['Bouclage ECS',['Hot water return','Retorno de agua caliente']],
  ['Eau chaude retour',['Hot water return','Retorno de agua caliente']],
  ['Eau glacée départ',['Chilled water supply','Impulsión de agua helada']],
  ['Eau glacée retour',['Chilled water return','Retorno de agua helada']],
  ['Eau refroidie secondaire aller',['Secondary chilled water supply','Impulsión secundaria de agua fría']],
  ['Eau refroidie secondaire retour',['Secondary chilled water return','Retorno secundario de agua fría']],
  ['Réseau incendie',['Fire protection','Protección contra incendios']],
  ['Prise incendie',['Fire outlet','Toma contra incendios']],
  ['Vanne incendie',['Fire valve','Válvula contra incendios']],
  ['Vanne',['Valve','Válvula']], ['Bouchon',['Cap','Tapón']],
  ['Évier',['Sink','Fregadero']], ['Lavabo',['Washbasin','Lavabo']], ['Sprinkler',['Sprinkler','Rociador']],
]);
type Entry = { feature:PlanFeature; mark?:InkMark };
type Sheet = PlanFrame & { analysis?:PlanAnalysis };

// Only an explicit mark identifies the printed code. A single pipe may carry several.
function entries(sheet?:PlanAnalysis): Entry[] {
  if (!sheet) return [];
  const networks = sheet.features.filter(f => f.kind === 'network');
  const index = new Map(networks.map(f => [f.id,f]));
  const marked = new Set<string>();
  const result: Entry[] = [];
  for (const mark of sheet.ink ?? []) {
    const feature = index.get(mark.id);
    if (!feature) continue;
    marked.add(feature.id);
    result.push({feature,mark});
  }
  for (const feature of networks) if (!marked.has(feature.id)) result.push({feature});
  return result;
}

export function NetworkTrial({read,page,assetId,title,lang,onBack,onDenied,render}:Props) {
  const t = translate(lang);
  const l = (fr:string,en:string,es:string) => local(lang,[fr,en,es]);
  const [file,setFile] = useState<Sheet>();
  const [failed,setFailed] = useState(false);
  const [attempt,retry] = useState(0);
  const [query,filter] = useState('');
  const [selection,select] = useState<Entry>();
  const [terminal,setTerminal] = useState<Adjacent>();
  const [zoom,setZoom] = useState(1);
  const [expanded,expand] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const deny = useRef(onDenied);
  useEffect(() => { deny.current = onDenied; },[onDenied]);
  useEffect(() => {
    back.current?.focus({preventScroll:true});
    const ctrl = new AbortController();
    const timeout = setTimeout(() => { ctrl.abort(); setFailed(true); },210000);
    const start = setTimeout(async () => {
      try {
        const result = await read(page,ctrl.signal,() => {},undefined,true);
        ctrl.signal.throwIfAborted();
        if (result.page !== page || result.assetId !== assetId || !result.image) throw Error('INPUT');
        // Drop prepare(), pins and all other fields. This sheet never enters the ordinary reader.
        setFile({page,image:result.image,analysis:result.analysis});
      } catch (reason) {
        if (ctrl.signal.aborted) return;
        // A prepared sheet renews authorization before opening the raw PDF.
        const code = errorLabel(reason);
        if (code === 'SESSION' || code === 'FORBIDDEN') deny.current(code);
        else setFailed(true);
      } finally { clearTimeout(timeout); }
    },0);
    return () => { clearTimeout(start); clearTimeout(timeout); ctrl.abort(); };
  },[read,page,assetId,attempt]);

  const sheet = file?.analysis;
  const rows = useMemo(() => entries(sheet),[sheet]);
  const hvac = useMemo(() => airDrawing(sheet?.features ?? []),[sheet]);
  const adjacent = useMemo(() => neighbours(sheet,sheet?.features ?? [],selection?.feature,lang),
    [sheet,selection,lang]);
  const hasRoute = (entry?:Entry) => (entry?.feature.polygon?.length ?? 0) >= 2;
  const equipment = (selection?.mark || hasRoute(selection)) ? adjacent.filter(a => a.item.kind === 'equipment') : [];
  const translated = (value:string) => lang==='fr' ? value : categories.get(value)?.[lang==='en'?0:1] ?? value;
  const hint = (row:Entry) => row.mark ? translated(row.mark.service) : serviceDescription(row.feature,lang,hvac);
  const name = (row:Entry) => row.mark?.code ?? translated(row.feature.label);
  const needle = query.trim().toLowerCase();
  const matches = rows.filter(row => [name(row),row.feature.label,hint(row),row.mark?.service]
    .some(field => field?.toLowerCase().includes(needle)));
  const mark = selection?.mark;
  const center = terminal?.item ?? mark ?? selection?.feature;
  const focus = selection && center ? {...selection.feature,x:center.x,y:center.y} : undefined;
  const origin = (entry:Entry) => entry.mark
    ? l('Sigle relié au trait','Code linked to line','Sigla vinculada al trazo')
    : hasRoute(entry) ? l('Tracé proposé','Proposed route','Trazado propuesto')
    : l('Libellé du plan','Plan label','Etiqueta del plano');
  const location = ({x,y}:{x:number;y:number}) => 'x '+x.toFixed(1)+' % · y '+y.toFixed(1)+' %';
  const warning = l('Essai en lecture seule. Des tracés ou raccords peuvent manquer ou être erronés. Vérifiez le PDF et sa légende.',
    'Read-only trial. Lines or connections may be missing or wrong. Check the PDF and its legend.',
    'Prueba de solo lectura. Pueden faltar trazados o conexiones o ser incorrectos. Comprueba el PDF y su leyenda.');
  function choose(row?:Entry) {
    select(row); setTerminal(undefined); setZoom(row ? 4 : 1);
    if (panel.current) {panel.current.scrollTop = 0; panel.current.focus({preventScroll:true});}
  }
  const search = l('Filtrer par sigle ou réseau','Filter by code or network','Filtrar por sigla o red');
  return <div data-network-trial="" className={styles.reader} data-plan-expanded={expanded} data-inspecting="true"
    onKeyDown={e => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      if (expanded) expand(false); else if (selection) choose(); else onBack();
    }}>
    <div className={styles.body}>
      <section className={styles.viewer} aria-label={title}>
        {file && !failed && render(file,focus,terminal ? [terminal] : [],zoom,() => {
          expand(false); setFailed(true);
        },mark)}
        <div className={styles.layerTools} style={{pointerEvents:'none'}}>
          <strong style={{overflowWrap:'anywhere',fontSize:14,color:'#854500'}}>
            {trialTitle(lang)} · {t('page')} {page}{selection ? ' · '+name(selection) : ''}
          </strong>
        </div>
        {file && !failed && <div className={styles.controls}>
          <button type="button" aria-label={t('zoomOut')} disabled={zoom<=1} onClick={() => setZoom(zoom/2)}>−</button>
          <button type="button" aria-label={t('fit')} onClick={() => setZoom(1)}>{zoom*100}%</button>
          <button type="button" aria-label={t('zoom')} disabled={zoom>=8} onClick={() => setZoom(zoom*2)}>+</button>
          <button type="button" aria-expanded={expanded} aria-label={t(expanded?'planShrink':'planExpand')}
            onClick={() => expand(!expanded)}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={expanded ? 'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6' : 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6'}/>
            </svg>
          </button>
        </div>}
      </section>
      <div className={styles.panel} ref={panel} tabIndex={-1}>
        <div className={styles.toolHeader}>
          <button type="button" ref={back} onClick={onBack}>‹ {t('back')}</button>
          <strong>{trialTitle(lang)}</strong>
        </div>
        <section className={styles.explorer}>
          <small className={styles.orange}>{warning}</small>
          {failed ? <>
            <p role="alert">{l('Impossible de relire cette page.','Could not reread this page.','No se pudo volver a leer la página.')}</p>
            <button type="button" onClick={() => {choose(); setFailed(false); setFile(undefined); retry(n=>n+1);}}>{t('retry')}</button>
          </> : !file ? <p role="status">{t('readingFile')}</p> : selection ? <>
            <div className={styles.actions}>
              <button type="button" onClick={() => choose()}>‹ {l('Liste','List','Lista')}</button>
              <small>{origin(selection)}</small>
            </div>
            <h3>{name(selection)}</h3>
            {hint(selection) && hint(selection)!==name(selection) && <strong>{hint(selection)}</strong>}
            <small>{location(mark ?? selection.feature)}</small>
            {terminal && <button type="button" onClick={() => choose(selection)}>
              {l('Revenir au repère','Back to marker','Volver a la marca')}
            </button>}
            <strong>{l('Équipements possibles','Possible equipment','Equipos posibles')} · {equipment.length}</strong>
            {!equipment.length && <small>{l('Aucun raccord proposé pour ce repère.',
              'No connection proposed for this marker.','No se propone ninguna conexión para esta marca.')}</small>}
            {equipment.map(row => <button type="button" key={row.item.id} data-network-terminal=""
              className={styles.candidate} aria-pressed={terminal===row}
              onClick={() => {setTerminal(row); setZoom(2);}}>
              {row.caption.replace(row.item.label,() => translated(row.item.label))}
            </button>)}
          </> : !rows.length ? <p role="status">{l('Aucun sigle relié ni libellé de réseau détecté sur cette page.',
            'No linked codes or network labels detected on this page.','No se detectaron siglas vinculadas ni etiquetas de red en esta página.')}</p> : <>
            <div className={styles.actions}>
              <input type="search" aria-label={search} placeholder={search} value={query} onChange={e => filter(e.target.value)}/>
              <strong role="status">{matches.length} / {rows.length}</strong>
            </div>
            {!matches.length && <small>{l('Aucun résultat pour ce filtre.','No results for this filter.','No hay resultados para este filtro.')}</small>}
            {matches.map((row,i) => <button type="button" key={i} data-network-mark={row.mark?.code ?? ''}
              className={styles.item} onClick={() => choose(row)}>
              <span><strong>{name(row)}</strong>
                {hint(row) && hint(row)!==name(row) && ' · '+hint(row)}
                <small>{origin(row)} · {location(row.mark ?? row.feature)}</small>
              </span><span aria-hidden="true">›</span>
            </button>)}
          </>}
        </section>
      </div>
    </div>
  </div>;
}
