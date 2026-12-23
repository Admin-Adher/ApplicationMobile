import {isBlocking,mepPercent,splitPathRanges,plannedQuantity,mepUnit,lineProgress,lineWidth} from './mep-calculations.js';
import { icon } from './icons.js';
import {eventAuthor} from './mep-audit.js';
import {boot} from './bridge.js';
import { LOTS,STATUSES,lotFor,unitFor,geometricQuantity,documentPageName,escapeHtml as e,num,money,quantity,summary,currentElements,floorName,scaleKey,progressWeight } from './model.js';
import {dimensionCaption,quantityText} from './dimensions.js';
import {dimensionSummary} from './dimension-view.js';

export function renderMetrics(root,state,docId,page) {
  const s=summary(state,docId,page);
  const metrics=[
    {icon:'chart',label:'Avancement réalisé',value:s.contract?`${num(s.percent,0)}<small>%</small><span class="metric-progress"><span style="width:${s.percent}%"></span></span>`:'—',foot:s.contract?`Pondéré en HT · ${s.elements.filter(el=>el.price>0).length}/${s.elements.length} ouvrages chiffrés`:'Renseignez les prix pour calculer ce total'},
    {icon:'checkCircle',label:'Ouvrages contrôlés',value:`${s.checkedCount}<small>/ ${s.elements.length}</small>`,foot:'Contrôle validé sur le terrain'},
    {icon:'wallet',label:'Travaux réalisés HT',value:money(s.realized),foot:`Sur ${money(s.contract)} de référence`},
    {icon:'file',label:'À proposer à la facturation',value:money(s.proposal),foot:'Contrôlé, moins le déjà facturé',green:true},
  ];
  root.innerHTML=metrics.map(m=>`<div class="metric"><div class="metric-label">${icon(m.icon)}${m.label}</div><div class="metric-value ${m.green?'green':''}">${m.value}</div><div class="metric-foot">${m.foot}</div></div>`).join('');
}

export function renderLotFilters(root,filter) {
  root.innerHTML=`<button class="lot-chip ${filter==='all'?'active':''}" data-filter="all" aria-pressed="${filter==='all'}">Tous les lots</button>`+LOTS.map(lot=>`<button class="lot-chip ${filter===lot.id?'active':''}" data-filter="${e(lot.id)}" aria-pressed="${filter===lot.id}">${icon(lot.icon)}${e(lot.name)}</button>`).join('');
}

// Keep the full footprint in PDF coordinates. The thin axis is only a
// visual guide when a measured width projects to less than a screen pixel.
function lineShape(el,state,s,points,color,caption){
  const {ranges,estimated}=lineProgress(el),{width,source}=lineWidth(el,state,s);
  const a=el.points[0],b=el.points[1],last=el.points.at(-1);
  const parts=splitPathRanges(el.points,ranges);
  const band=parts.map(part=>{
    const route=part.points.map(p=>p.x+','+p.y).join(' ');
    const paint=part.executed?color:'#8291a3';
    const dashed=!part.executed||estimated?`stroke-dasharray="${5*s} ${4*s}"`:'';
    const opacity=!part.executed ? .2 : estimated ? .36 : .64;
    return `<polyline class="element-shape duct-band ${part.executed?'mep-built':'mep-unbuilt'}${source==='measured'?' dimension-band':''}"
      points="${route}" data-width-source="${source}" data-plan-width="${width}" ${source==='measured'?`data-width-m="${el.dimensions.widthM}"`:''}
      stroke="${paint}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linejoin="miter" stroke-miterlimit="4" stroke-linecap="butt" fill="none"/>
      <polyline points="${route}" stroke="${paint}" stroke-width="${2*s}" ${dashed} fill="none" stroke-linejoin="miter" stroke-linecap="butt" pointer-events="none"/>`;
  }).join('');
  const endpoint=(point,built)=>`<circle cx="${point.x}" cy="${point.y}" r="${3.5*s}" fill="white" stroke="${built?color:'#8291a3'}" stroke-width="${2*s}"/>`;
  return `<polyline class="hit-target" points="${points}" stroke="transparent" stroke-width="${Math.max(width,26*s)}" fill="none"/>
    <polyline class="selection-outline" points="${points}" style="stroke-width:${width+4*s}" stroke-linejoin="miter" stroke-linecap="butt"/>
    ${band}${endpoint(a,!!parts[0]?.executed)}${endpoint(last,!!parts.at(-1)?.executed)}
    <text class="element-label" x="${(a.x+b.x)/2}" y="${(a.y+b.y)/2-width/2-8*s}" text-anchor="middle">${e(caption)}${estimated?' · position estimée':''}</text>`;
}

function elementShape(el,state,selected,dimmed,s=1) {
  const status=STATUSES[el.status],q=el.mep?plannedQuantity(el,state):geometricQuantity(el,state),unit=el.mep?mepUnit(el):unitFor(el),caption=dimensionCaption(el),label=`${e(el.name)}, ${num(el.mep?plannedQuantity(el,state):quantity(el,state),unit==='m³'?6:1)} ${unit}, ${status.label}${el.mep?' · '+num(mepPercent(el),1)+' %':''}${caption?' · '+caption:''}`;
  const traceCaption=el.mep?(el.mep.quantityMode==='estimate'?'Estimation manuelle':q>0?num(q)+' '+mepUnit(el):'Quantité à définir'):num(q)+' '+unitFor(el.kind);
  const points=el.points.map(p=>`${p.x},${p.y}`).join(' '),color=status.color;
  let shape;
  if(el.kind==='point'){
    const p=el.points[0];
    shape=`<circle class="hit-target" cx="${p.x}" cy="${p.y}" r="${21*s}" fill="transparent"/><circle class="selection-outline" cx="${p.x}" cy="${p.y}" r="${17*s}"/><circle class="element-shape" cx="${p.x}" cy="${p.y}" r="${10*s}" fill="${color}" stroke="white" stroke-width="${2*s}"/><text class="state-mark" x="${p.x}" y="${p.y}" style="font-size:${12*s}px">${status.mark}</text><text class="element-label" x="${p.x+14*s}" y="${p.y+3*s}">${e(el.reference)}</text>`;
  }else if(el.kind==='line'){
    const info=!el.mep&&!(q>0)?'sans métrage':traceCaption;
    shape=lineShape(el,state,s,points,color,el.reference+' · '+info+(caption?' · '+caption:''));
  }else{
    const minX=Math.min(...el.points.map(p=>p.x)),maxY=Math.max(...el.points.map(p=>p.y));
    shape=`<polygon class="element-shape" points="${points}" fill="${color}" fill-opacity=".12" stroke="${color}" stroke-opacity=".7" stroke-width="${1.4*s}" ${el.status==='todo'?`stroke-dasharray="${5*s} ${4*s}"`:''}/><polygon class="selection-outline" points="${points}"/><text class="element-label" x="${minX+9*s}" y="${maxY-11*s}">${e(el.reference)} · ${e(traceCaption)}${caption?` · ${e(caption)}`:''} · ${status.mark}</text>`;
  }
  const markers=(el.blockers||[]).map((b,index)=>{const closed=['resolved','closed'].includes(b.status),point=b.point;return `<g class="mep-marker ${closed?'closed':''}" data-mep-blocker="${e(b.id)}" data-mep-work="${e(el.id)}" role="button" tabindex="${dimmed?-1:0}" aria-label="Point ${closed?'résolu':'bloquant'} ${index+1} : ${e(b.description)}"><circle cx="${point.x}" cy="${point.y}" r="${20*s}" fill="transparent"/><circle cx="${point.x}" cy="${point.y}" r="${12*s}" fill="${closed?'#168b69':b.blocksProgress?'#b43b32':'#aa6c13'}" stroke="white" stroke-width="${2*s}"/><text x="${point.x}" y="${point.y}" style="font-size:${14*s}px">${closed?'✓':'!'}</text><title>${e(b.description)}</title></g>`;}).join('');
  return `<g class="element ${selected?'selected':''} ${dimmed?'dimmed':''} ${isBlocking(el)?'mep-blocked':''}" style="--annotation-scale:${s}" data-element="${e(el.id)}" data-kind="${el.kind}" role="button" tabindex="${dimmed?-1:0}" aria-label="${e(label)}" aria-pressed="${selected}"><title>${e(label)}</title>${shape}${markers}</g>`;
}

export function renderElements(root,state,docId,page,filter,selected,mepFilter=()=>true) {
  const order={area:0,line:1,point:2};
  const s=1000/Math.max(1,root.ownerSVGElement.getBoundingClientRect().width);
  root.innerHTML=currentElements(state,docId,page).filter(mepFilter).sort((a,b)=>order[a.kind]-order[b.kind]).map(el=>elementShape(el,state,selected.has(el.id),filter!=='all'&&el.lotId!==filter,s)).join('');
}

export function renderInspector(root,state,docId,page,selected) {
  const els=state.elements.filter(el=>selected.has(el.id));
  root.classList.toggle('selected-inspector',els.length>0);
  if(!els.length){
    const s=summary(state,docId,page),calibrated=state.calibrations[scaleKey(docId,page)];
    root.innerHTML=`<div class="inspector-heading"><h2>Votre suivi terrain</h2><span class="label">${s.elements.length} ouvrages</span></div><div class="empty-selection"><i>${icon('cursor')}</i><h3>${s.elements.length?'Touchez un ouvrage':'Votre plan, votre suivi'}</h3><p>${s.elements.length?'Sélectionnez un repère sur le plan pour renseigner son avancement.':'Ajoutez un point, une longueur ou une surface avec les outils au-dessus du plan.'}</p></div><div class="section-label">Avancement par entreprise</div>${s.rows.map(row=>`<div class="lot-summary"><div class="lot-summary-top"><span class="lot-icon">${icon(row.lot.icon)}</span><div><strong>${e(row.lot.name)}</strong><small>${e(row.lot.company)}</small></div><b>${num(row.percent,0)} %</b></div><div class="progress-track"><span style="width:${row.percent}%"></span></div></div>`).join('')}<div class="inspector-tip">${icon('ruler')}<span>${calibrated?'Échelle définie sur cette page. Les longueurs et surfaces sont calculées à partir des tracés.':'Avant de tracer une longueur ou une surface, réglez l’échelle avec une distance connue.'}</span></div><div class="inspector-tip">${icon('info')}<span>En cours utilise le pourcentage saisi (50 % par défaut). Seul l’état Contrôlé alimente le montant validé.</span></div>`;
    return;
  }
  const one=els.length===1?els[0]:null,sameLot=els.every(el=>el.lotId===els[0].lotId),sameUnit=els.every(el=>unitFor(el)===unitFor(els[0])),lot=lotFor(els[0].lotId);
  const q=els.reduce((sum,el)=>sum+quantity(el,state),0);
  const value=els.reduce((sum,el)=>sum+quantity(el,state)*el.price,0);
  const sameStatus=els.every(el=>el.status===els[0].status)?els[0].status:null;
  root.innerHTML=`<div class="inspector-heading"><span class="eyebrow">${one?e(one.reference):'SÉLECTION MULTIPLE'}</span><button class="icon-button inspector-close" data-clear-selection aria-label="Fermer la sélection">${icon('close')}</button></div><h2 class="selection-title">${one?e(one.name):`${els.length} ouvrages sélectionnés`}</h2><div class="selection-meta">${sameLot?`${e(lot.company)} · ${e(lot.name)}`:'Plusieurs lots et entreprises'}${one?.room?`<br>${e(one.room)}`:''}</div><div class="selection-quantity"><span>${one?.mep?'Quantité de référence financière':'Quantité de référence'}</span><strong>${sameUnit?(unitFor(els[0])==='m³'?quantityText(q,'m³'):`${num(q)} ${unitFor(els[0])}`):`${els.length} ouvrages`}</strong></div><div class="section-label">Renseigner l’avancement</div><div class="status-options">${Object.entries(STATUSES).map(([key,s])=>`<button class="status-option" data-status="${key}" aria-pressed="${key===sameStatus}"><span><b class="status-dot" style="background:${s.color}"></b>${s.label}</span><small>${key==='progress'?(one&&one.status==='progress'?num(progressWeight(one)*100,1)+' % réalisé':'Pourcentage propre à chaque ouvrage'):s.hint}</small></button>`).join('')}</div><p class="status-rule">${sameStatus?'Les indicateurs se mettent à jour dès le choix d’un état.':'États différents : choisissez un état pour l’appliquer à toute la sélection.'}</p><div class="mini-fact"><span>Valeur de référence HT</span><strong>${money(value)}</strong></div>${one?dimensionSummary(one,state):''}${one?`<div class="element-edit-actions"><button class="compact-button" data-adjust-element>Ajuster le tracé</button>${one.status==='checked'?'':'<button class="compact-button" data-precise-progress>Avancement précis</button>'}<button class="compact-button" data-edit-element>${icon('edit')}Modifier</button><button class="compact-button" data-redraw-element>${icon('area')}${one.kind==='point'?'Replacer':'Redessiner'}</button></div><label class="field-label" for="elementNote">Note de terrain</label><textarea id="elementNote" class="input note-input" placeholder="Un détail, un point à contrôler…" maxlength="1000">${e(one.note)}</textarea><span class="field-hint">La note est conservée en quittant le champ.</span>`:''}<div class="inspector-actions"><button class="text-button" data-view="tracking">Voir le suivi${icon('arrow')}</button><button class="text-button" data-undo ${state.undo.length?'':'disabled'} title="Annuler la dernière modification">${icon('undo')}Annuler</button></div><button class="text-button delete-element" data-delete-element>${icon('trash')}Retirer ${one?'l’ouvrage':'la sélection'}</button>`;
}

export function renderTracking(root,state,docId,page) {
  const s=summary(state,docId,page),doc=state.documents.find(d=>d.id===docId);
  root.innerHTML=`<header class="section-header"><div><h2>Du terrain à la situation de travaux</h2><p>${e(doc.name)} · Montants HT du suivi, à examiner avant facturation.</p></div><select id="trackingPage" aria-label="Niveau du tableau">${Array.from({length:doc.pages},(_,i)=>`<option value="${i+1}" ${page===i+1?'selected':''}>${documentPageName(doc,i+1)}</option>`).join('')}</select></header>${s.rows.some(row=>row.count||row.billed)?`<div class="table-scroll" tabindex="0" aria-label="Tableau financier défilant"><table><thead><tr><th>LOT / ENTREPRISE</th><th>RÉFÉRENCE</th><th>RÉALISÉ</th><th>CONTRÔLÉ</th><th>MARCHÉ HT</th><th>RÉALISÉ HT</th><th>VALIDÉ HT</th><th>DÉJÀ FACTURÉ HT</th><th>À PROPOSER HT</th></tr></thead><tbody>${s.rows.filter(r=>r.count||r.billed).map(row=>`<tr><td><strong>${e(row.lot.name)}</strong><span class="table-company">${e(row.lot.company)}</span></td><td>${e(row.referenceLabel)}</td><td><div class="table-progress"><strong>${num(row.percent,0)} %</strong><div class="progress-track"><span style="width:${row.percent}%"></span></div></div></td><td>${num(row.checkedPercent,0)} %</td><td>${money(row.contract)}</td><td>${money(row.realized)}</td><td>${money(row.validated)}</td><td><input class="amount-input" data-billed="${e(row.lot.id)}" type="number" min="0" max="1000000000" step="0.01" value="${row.billed}" aria-label="Déjà facturé ${e(row.lot.name)}, en euros HT">${row.overbilled?'<span class="money-warning">Dépasse le montant contrôlé</span>':''}</td><td class="money-green">${money(row.proposal)}</td></tr>`).join('')}<tr class="totals"><td colspan="4">Total du niveau affiché</td><td>${money(s.contract)}</td><td>${money(s.realized)}</td><td>${money(s.validated)}</td><td>${money(s.billed)}</td><td class="money-green">${money(s.proposal)}</td></tr></tbody></table></div>`:`<div class="table-empty"><h3>Aucun ouvrage sur cette page</h3><p>Ajoutez vos premiers repères sur le plan.<br>Le tableau se remplira à partir de leurs quantités et de leurs prix.</p><button class="button primary" data-view="plan">Revenir au plan${icon('arrow')}</button></div>`}<div class="tracking-explainer"><div><strong>${icon('chart')}Réalisé</strong><p>Quantité × avancement × prix unitaire. En cours utilise le pourcentage saisi (50 % par défaut). Les pourcentages sont pondérés par valeur HT, sans additionner des mètres et des mètres carrés.</p></div><div><strong>${icon('checkCircle')}Validé</strong><p>Seuls les ouvrages marqués Contrôlé sont retenus. Vous gardez la main sur la validation du travail réalisé.</p></div><div><strong>${icon('file')}À proposer</strong><p>Montant validé moins le déjà facturé, avec un minimum de zéro. L’export Excel est un instantané ; aucune facture n’est émise.</p></div></div>`;
}

export function renderHistory(root,state) {
  root.innerHTML=`<header class="section-header"><div><h2>Chaque avancée laisse une trace</h2><p>Les modifications de ce plan, de la plus récente à la plus ancienne.</p></div><button class="button secondary" data-undo ${state.undo.length?'':'disabled'}>${icon('undo')}Annuler la dernière action</button></header>${state.history.length?`<div class="history-list">${state.history.slice().reverse().map(event=>`<article class="history-entry"><i>${icon(event.icon||'checkCircle')}</i><div><strong>${e(event.title)}</strong><p>${e(event.detail)}</p><small>${e(eventAuthor(event))}${event.pending?' · En attente de synchronisation':''}</small></div><time datetime="${e(event.time)}">${new Intl.DateTimeFormat('fr-FR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Paris'}).format(new Date(event.time))}</time></article>`).join('')}</div>`:'<div class="history-empty"><i>'+icon('history')+'</i><h3>Le prochain geste sera le premier.</h3><p>Changez l’état d’un ouvrage sur le plan.<br>Vous retrouverez ici la modification et pourrez l’annuler.</p><button class="button primary" data-view="plan">Explorer le plan'+icon('arrow')+'</button></div>'}`;
}
