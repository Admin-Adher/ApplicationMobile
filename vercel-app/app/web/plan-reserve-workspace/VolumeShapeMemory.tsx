'use client';

import {useEffect,useRef,useState} from 'react';
import type {Lang} from '../../../../lib/copilot/contracts';
import {variantsFor} from '../../../lib/volume-shape-kinds';
import type {ShapeSession} from './volume-shape-session';
import type {ShapeKind} from './volume-shape-store';
import css from './VolumeViewer.module.css';

function labels(lang:Lang){
  const t=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  const names:Record<ShapeKind,string>={
    basins:t('Vasques','Basins','Lavabos'),baths:t('Baignoires','Bathtubs','Bañeras'),
    toilets:t('WC','Toilets','Inodoros'),bidets:t('Bidets','Bidets','Bidés'),
    beds:t('Lits','Beds','Camas'),sofas:t('Canapés','Sofas','Sofás'),
    wardrobes:t('Armoires','Wardrobes','Armarios'),nightstands:t('Chevets','Nightstands','Mesitas de noche'),
    consoles:t('Consoles','Consoles','Consolas'),insetCounters:t('Plans de vasque','Vanity tops','Encimeras de lavabo'),
    bathSurrounds:t('Habillages de baignoire','Bath surrounds','Revestimientos de bañera'),
    headboardBackings:t('Têtes de lit','Headboards','Cabeceros'),stairs:t('Escaliers','Stairs','Escaleras'),
    tables:t('Tables','Tables','Mesas'),armchairs:t('Fauteuils','Armchairs','Sillones'),
    serviceCounters:t('Plans de travail de service','Utility counters','Encimeras de servicio'),
    caseworkLinings:t('Habillages de meubles','Cabinet linings','Revestimientos de muebles'),
    rugs:t('Tapis','Rugs','Alfombras'),
    decks:t('Terrasses','Decks','Terrazas'),
    walkways:t('Cheminements','Walkways','Pasarelas'),
    tapDetails:t('Robinetterie de baignoire','Bathtub taps','Grifos de bañera'),
    basinBacks:t('Dosserets de vasque','Basin back panels','Respaldos de lavabo'),
    postDetails:t('Poteaux','Posts','Pilares'),
    railDetails:t('Garde-corps','Guardrails','Barandillas'),
    thresholdDetails:t('Seuils','Thresholds','Umbrales'),
    jambDetails:t('Jambages','Jambs','Jambas'),
    trackDetails:t('Rails de panneaux','Panel tracks','Guías de paneles'),
    swingDetails:t('Ouverture à double action','Double-acting door','Puerta de vaivén'),
    openingDetails:t('Ouvertures','Openings','Huecos'),
    passageDetails:t('Passages','Passages','Pasos'),
    hallDetails:t('Accès de vestibule','Vestibule entrances','Accesos de vestíbulo'),
    sideEntries:t('Accès latéraux','Side entrances','Accesos laterales'),
    suiteEntries:t('Entrées de suite','Suite entrances','Entradas de suite'),
    sliderEntries:t('Accès coulissant probable','Possible sliding entrance','Posible acceso corredizo'),
    coverEdges:t('Rives de toiture','Roof edges','Bordes de cubierta'),
    slabEdges:t('Bords de dalle','Slab edges','Bordes de losa'),
    islands:t('Îlots de cuisine','Kitchen islands','Islas de cocina'),
    cooktops:t('Plaques de cuisson','Cooktops','Placas de cocción'),
    singleSinks:t('Éviers simples','Single sinks','Fregaderos simples'),
    doubleSinks:t('Éviers doubles','Double sinks','Fregaderos dobles'),
    counterSeats:t('Chaises hautes','Counter stools','Taburetes de cocina'),
    lowTables:t('Tables basses','Coffee tables','Mesas de centro'),
    sideTables:t('Guéridons','Side tables','Mesas auxiliares'),
    coffeeTables:t('Tables de terrasse','Patio tables','Mesas de terraza'),
    benches:t('Bancs','Benches','Bancos'),
    bayCabinets:t('Rangements près des baies','Window-side cabinets','Muebles junto al ventanal'),
    serviceSinks:t('Éviers de service','Utility sinks','Fregaderos de servicio'),
    serviceCabinets:t('Meubles de service','Utility cabinets','Muebles de servicio'),
    wallFaces:t('Murs','Walls','Muros'),
    partitionFaces:t('Cloisons intérieures','Interior partitions','Tabiques interiores'),
    glazingFaces:t('Fenêtres et baies vitrées','Windows and glazing','Ventanas y ventanales'),
    doorFrames:t('Portes','Doors','Puertas'),
    chairs:t('Chaises','Chairs','Sillas'),loungers:t('Banquettes de terrasse','Terrace seats','Asientos de terraza'),
    hingedDoor:t('Porte battante','Hinged door','Puerta abatible'),
    doubleLeafDoor:t('Porte à deux vantaux','Double-leaf door','Puerta de dos hojas'),
    slidingDoor:t('Porte coulissante','Sliding door','Puerta corrediza'),
    pocketDoor:t('Porte à galandage','Pocket door','Puerta corrediza empotrada'),
    foldingDoor:t('Porte pliante','Folding door','Puerta plegable'),
    fixedWindow:t('Fenêtre fixe','Fixed window','Ventana fija'),
    hingedWindow:t('Fenêtre battante','Casement window','Ventana abatible'),
    slidingWindow:t('Fenêtre coulissante','Sliding window','Ventana corrediza'),
    frenchDoor:t('Porte-fenêtre','French door','Puertaventana'),
    slidingBay:t('Baie vitrée coulissante','Sliding glass door','Ventanal corredizo'),
    facadeWall:t('Mur de façade','Exterior wall','Muro de fachada'),
    interiorWall:t('Mur intérieur','Interior wall','Muro interior'),
    partyWall:t('Mur mitoyen','Party wall','Muro medianero'),
    solidPartition:t('Cloison pleine','Solid partition','Tabique opaco'),
    glassPartition:t('Cloison vitrée','Glazed partition','Tabique de vidrio'),
    lowPartition:t('Cloison basse','Low partition','Tabique bajo'),
    straightStair:t('Escalier droit','Straight stairs','Escalera recta'),
    quarterStair:t('Escalier quart tournant','Quarter-turn stairs','Escalera de cuarto de vuelta'),
    halfStair:t('Escalier demi-tournant','Half-turn stairs','Escalera de media vuelta'),
    angledLandingStair:t('Virage oblique sur palier','Oblique turn at landing','Giro oblicuo en el descanso'),
  };
  return {
    names,title:t('Mémoire des formes','Shape memory','Memoria de formas'),
    ready:t('Prêt','Ready','Listo'),
    local:t('Sur cet appareil','On this device','En este dispositivo'),
    shared:t('Partagées','Shared','Compartidas'),
    matched:t('Reconnues','Matched','Reconocidas'),
    proposed:t('Ajouts à vérifier','Additions to review','Nuevos elementos por revisar'),
    show:t('Afficher les ajouts','Show additions','Mostrar elementos nuevos'),
    hide:t('Masquer les ajouts','Hide additions','Ocultar elementos nuevos'),
    choose:t('Type de forme','Shape type','Tipo de forma'),
    subtype:t('Sous-type facultatif','Optional subtype','Subtipo opcional'),
    hypothesis:t('Hypothèse à vérifier','Possible match to check','Hipótesis por verificar'),
    checkSubtype:t('Précisez le sous-type seulement si le PDF le confirme.',
      'Choose a subtype only if the PDF confirms it.','Elige un subtipo solo si el PDF lo confirma.'),
    similar:t('Forme similaire déjà en mémoire','Similar shape in memory','Forma similar en memoria'),
    unreviewed:t('Voir la prochaine forme sans correspondance','Next unmatched shape','Siguiente forma sin coincidencia'),
    compare:t('Vérifiez la forme sur le PDF avant de la valider.','Check the shape in the PDF before confirming it.',
      'Comprueba la forma en el PDF antes de validarla.'),
    previous:t('Forme précédente','Previous shape','Forma anterior'),
    next:t('Forme suivante','Next shape','Forma siguiente'),
    preview:t('Extrait du PDF','PDF detail','Detalle del PDF'),
    missing:t('Aperçu indisponible','Preview unavailable','Vista previa no disponible'),
    empty:t('Aucune forme à valider sur cette feuille.','No shapes to confirm on this sheet.','No hay formas que validar en esta hoja.'),
    share:t('Valider et partager','Confirm and share','Validar y compartir'),
    save:t('Valider sur cet appareil','Confirm on this device','Validar en este dispositivo'),
    privacy:t('Dès la première validation partagée, la signature de la forme sert à tous les comptes et projets BuildTrack. Le moteur utilise ces mesures jusqu’à 180 jours, sans image ni position. Retrait dans « Gérer la mémoire ».',
      'From your first shared confirmation, the shape signature helps every account across all BuildTrack projects. The engine uses these measurements for up to 180 days, without images or positions. Withdraw it in “Manage memory”.',
      'Desde la primera validación compartida, la firma de la forma sirve a todas las cuentas y proyectos de BuildTrack. El motor utiliza estas medidas hasta 180 días, sin imágenes ni posiciones. Puedes retirarla en «Gestionar memoria».'),
    manage:t('Gérer la mémoire','Manage memory','Gestionar memoria'),
    offline:t('Partage indisponible.','Sharing unavailable.','No se puede compartir.'),
    reload:t('Actualiser','Refresh','Actualizar'),
    retry:t('Réessayer','Retry','Reintentar'),
    pending:t('Lecture des formes partagées…','Loading shared shapes…','Cargando formas compartidas…'),
    saving:t('Enregistrement…','Saving…','Guardando…'),
    clear:t('Effacer les exemples locaux','Clear local examples','Borrar ejemplos locales'),
    withdraw:t('Retirer mes partages','Withdraw my shared shapes','Retirar mis formas compartidas'),
    clearPrompt:t('Effacer les exemples de ce chantier sur cet appareil uniquement ?',
      'Clear this project’s examples on this device only?','¿Borrar los ejemplos de esta obra solo en este dispositivo?'),
    withdrawPrompt:t('Retirer de BuildTrack toutes les formes partagées depuis ce chantier avec votre compte ?',
      'Withdraw all shapes your account shared with BuildTrack from this project?',
      '¿Retirar de BuildTrack todas las formas que compartiste desde esta obra con tu cuenta?'),
    cancel:t('Annuler','Cancel','Cancelar'),confirm:t('Confirmer','Confirm','Confirmar'),
    messages:{
      saved:t('Forme enregistrée sur cet appareil.','Shape saved on this device.','Forma guardada en este dispositivo.'),
      shared:t('Signature partagée avec tout BuildTrack.','Signature shared across BuildTrack.','Firma compartida con todo BuildTrack.'),
      withdrawn:t('Vos partages ont été retirés.','Your shared shapes were withdrawn.','Se han retirado tus formas compartidas.'),
      cleared:t('Exemples locaux effacés.','Local examples cleared.','Ejemplos locales borrados.'),
      failed:t('Action impossible. Réessayez.','Action failed. Try again.','No se pudo completar la acción. Inténtalo de nuevo.'),
    },
  };
}

export function VolumeShapeMemory({memory,lang}:{memory:ShapeSession;lang:Lang}){
  const t=labels(lang);
  const [open,setOpen]=useState(false);
  const [picked,setPicked]=useState(0);
  const [confirm,setConfirm]=useState<'clear'|'withdraw'>();
  const canvas=useRef<HTMLCanvasElement>(null);
  const [preview,setPreview]=useState<{index:number;kind:ShapeKind;paint:ShapeSession['paint'];ok:boolean;subtype?:ShapeKind}>();
  const {items,paint,state,added}=memory;
  const busy=state==='pending'||state==='saving';
  const groups=[...new Set(items)];
  const index=items[picked]?picked:0,kind=items[index];
  const indices=items.flatMap((k,i)=>k===kind?[i]:[]);
  const position=indices.indexOf(index);
  const known=new Set(memory.known??[]);
  const next=indices.slice(position+1).concat(indices.slice(0,position)).find(i=>!known.has(i));
  const current=preview?.index===index&&preview.kind===kind&&preview.paint===paint?preview:undefined;
  const variants:readonly ShapeKind[]=kind?variantsFor(kind):[];
  const suggestion=memory.variants?.[index];
  // Only an explicit selection on this painted excerpt can accompany a validation.
  const subtype=current?.subtype&&variants.includes(current.subtype)?current.subtype:undefined;
  useEffect(()=>{
    const node=canvas.current;
    if(!open||!node||!kind)return;
    try{
      paint(index,node);
      setPreview({index,kind,paint,ok:true});
    }catch{setPreview({index,kind,paint,ok:false});}
  },[open,index,kind,paint]);
  function move(step:number){
    setPicked(indices[(position+step+indices.length)%indices.length]);
  }
  const message=state==='pending'?t.pending:state==='saving'?t.saving:memory.message?t.messages[memory.message]:'';
  return <details className={css.feedback} onToggle={event=>{
    if(event.currentTarget!==event.target)return;
    setOpen(event.currentTarget.open);
    if(!event.currentTarget.open){setConfirm(undefined);setPreview(undefined);}
  }}>
    <summary>{t.title}{state==='ready'&&<span className={css.shapeReady}>{t.ready}</span>}
      {added.length>0&&memory.enabled&&<span data-status="review"> · {t.proposed} ({added.length})</span>}
    </summary>
    {open&&<div className={css.shapeMemory}>
      <div className={css.shapeCounts}>
        <span><b>{memory.localCount}</b>{t.local}</span>
        <span><b>{state==='pending'?'…':memory.sharedCount}</b>{t.shared}</span>
        <span><b>{memory.matches}</b>{t.matched}</span>
      </div>
      {added.length>0&&<div className={css.shapeAdditions}>
        <span>{[...new Set(added)].map(k=>t.names[k]+' × '+added.filter(x=>x===k).length).join(' · ')}</span>
        <button type="button" disabled={busy} onClick={()=>memory.action('toggle')}>
          {memory.enabled?t.hide:t.show} ({added.length})
        </button>
      </div>}
      {kind?<><span>{t.compare}</span>
        <div className={css.shapeChoice}>
          <select aria-label={t.choose} value={kind} onChange={event=>setPicked(items.indexOf(event.currentTarget.value as ShapeKind))}>
            {groups.map(k=><option key={k} value={k}>{t.names[k]} ({items.filter(x=>x===k).length})</option>)}
          </select>
          <b aria-live="polite">{position+1} / {indices.length}</b>
        </div>
        <div className={css.shapeStrip}>
          <button type="button" aria-label={t.previous} disabled={indices.length<2} onClick={()=>move(-1)}>‹</button>
          <canvas key={index} ref={canvas} width={160} height={90} role="img"
            aria-label={t.preview+' · '+t.names[kind]+' '+(position+1)+' / '+indices.length}/>
          <button type="button" aria-label={t.next} disabled={indices.length<2} onClick={()=>move(1)}>›</button>
        </div>
        {known.has(index)&&<span role="status">{t.similar}</span>}
        {known.size>0&&next!==undefined&&<button type="button" disabled={busy}
          onClick={()=>setPicked(next)}>{t.unreviewed}</button>}
        {current&&!current.ok&&<span role="alert">{t.missing}</span>}
        {current?.ok&&variants.length>0&&<>
          {suggestion&&variants.includes(suggestion)&&<span role="status">{t.hypothesis} · {t.names[suggestion]}</span>}
          <div className={css.shapeChoice}>
            <select aria-label={t.subtype} disabled={busy} value={subtype??''} onChange={event=>{
              const value=event.currentTarget.value;
              setPreview({...current,subtype:variants.find(k=>k===value)});
            }}>
              <option value="">{t.subtype}</option>
              {variants.map(k=><option key={k} value={k}>{t.names[k]}</option>)}
            </select>
          </div>
          <small>{t.checkSubtype}</small>
        </>}
        <small>{t.privacy}</small>
        <button className={css.shapeShare} type="button" disabled={state!=='ready'||!current?.ok}
          onClick={()=>memory.validate(index,true,subtype)}>{t.share}</button>
        <button type="button" disabled={busy||!current?.ok} onClick={()=>memory.validate(index,false,subtype)}>{t.save}</button>
      </>:<span>{t.empty}</span>}
      <div role="status">{message}</div>
      {state==='local'&&<div className={css.shapeChoice}>
        <span>{t.offline}</span><button type="button" onClick={()=>memory.action('read')}>{t.retry}</button>
      </div>}
      {(state!=='local'||memory.localCount>0||memory.contributed)&&<details onToggle={event=>{if(!event.currentTarget.open)setConfirm(undefined);}}>
        <summary>{t.manage}</summary>
        {confirm?<><span>{confirm==='clear'?t.clearPrompt:t.withdrawPrompt}</span>
          <div className={css.actions}>
            <button type="button" onClick={()=>setConfirm(undefined)}>{t.cancel}</button>
            <button type="button" disabled={busy} onClick={()=>{memory.action(confirm);setConfirm(undefined);}}>{t.confirm}</button>
          </div>
        </>:<div className={css.actions}>
          {state!=='local'&&<button type="button" disabled={busy} onClick={()=>memory.action('read')}>{t.reload}</button>}
          {memory.localCount>0&&<button type="button" disabled={busy} onClick={()=>setConfirm('clear')}>{t.clear}</button>}
          {memory.contributed&&<button type="button" disabled={busy||state==='local'} onClick={()=>setConfirm('withdraw')}>{t.withdraw}</button>}
        </div>}
      </details>}
    </div>}
  </details>;
}
