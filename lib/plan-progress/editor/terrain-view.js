import {introduction,quickControls,percentText} from './rounds.js';
import {plannedQuantity,mepUnit,isBlocking,lineProgress,lineWidth} from './mep-calculations.js';
import {icon} from './icons.js';
import {canChangeStatus} from './bridge.js';
import {STATUSES,lotFor,currentElements,quantity,unitFor,num,progressWeight,escapeHtml as e} from './model.js';
export const terrainLabel=status=>status==='installed'?'Terminé':STATUSES[status].label;
const marks={todo:'−',progress:'◐',installed:'✓'};
export const quantityCaption=(el,state)=>el.kind==='line'&&!el.mep&&!(plannedQuantity(el,state)>0)?'Tracé sans métrage':el.mep?(el.mep.quantityMode==='estimate'?'Estimation manuelle':plannedQuantity(el,state)>0?`${num(plannedQuantity(el,state),3)} ${mepUnit(el)} prévus`:'Échelle / quantité à définir'):`${num(quantity(el,state),unitFor(el)==='m³'?6:1)} ${unitFor(el)}`;
export function renderTerrainInspector(root,state,docId,page,selected){
  const elements=currentElements(state,docId,page).filter(el=>selected.has(el.id)),el=elements[0],one=elements.length===1;
  root.classList.toggle('selected-inspector',Boolean(el));
  if(!el){
    const count=currentElements(state,docId,page).length;
    root.innerHTML=count?'':introduction();
    return;
  }
  const lot=lotFor(el.lotId);
  const quick=one?quickControls(el,state):'';
  const sameStatus=elements.every(item=>item.status===el.status)?el.status:null;
  const line=one&&el.kind==='line',editable=line&&el.status!=='checked'&&canChangeStatus([el],'progress');
  const blocked=elements.some(isBlocking),checked=elements.some(item=>item.status==='checked');
  const statusNote=blocked?'Point bloquant actif. Résolvez-le pour terminer.':
    checked?(one?'Contrôlé · validé':'Les ouvrages contrôlés resteront validés.'):'';
  const portionActions=editable?`<div class="mep-selection-actions mep-portion-actions">
      <button class="terrain-text-button" data-mep-portion-add ${el.status==='installed'?'disabled':''}>Marquer une portion réalisée</button>
      <button class="terrain-text-button" data-mep-portion-remove ${el.status==='todo'?'disabled':''}>Corriger une portion réalisée</button>
    </div>`:'';
  const hints=[];
  if(line&&lineProgress(el).estimated)hints.push('Position estimée depuis le début du tracé.');
  if(line&&lineWidth(el,state,1).source!=='measured')hints.push('Largeur indicative.');
  if(line&&!el.mep&&!(plannedQuantity(el,state)>0))hints.push('Échelle à définir pour obtenir les mètres.');
  root.innerHTML=`
    <div class="terrain-selection-heading"><div>
      <span class="terrain-reference">${one?`${e(el.mep?.zone||el.room||lot.name)} · ${e(el.reference)} · ${e(lot.company)}`:'SÉLECTION MULTIPLE'}</span>
      <h2 tabindex="-1" id="terrainSelectionTitle">${one?`<button class="terrain-title-button" data-open-work-title aria-label="Nom complet et détails : ${e(el.name)}"><span>${e(el.name)}</span></button>`:`${elements.length} ouvrages sélectionnés`}</h2>
      <p>${one?`${el.status==='progress'?e(percentText(progressWeight(el)*100))+' réalisé · ':''}${el.room?e(el.room)+' · ':''}${quantityCaption(el,state)}`:'Le choix d’avancement s’applique à toute la sélection.'}</p>
    </div><button class="terrain-icon-button" data-clear-selection aria-label="Fermer la sélection">${icon('close')}</button></div>
    <div class="terrain-statuses" aria-label="Avancement de l’ouvrage">${Object.entries(marks).map(([status,mark])=>`<button class="terrain-status" data-status="${status}" aria-pressed="${sameStatus===status}" style="--status-color:${STATUSES[status].color}"><span class="terrain-status-mark">${mark}</span><strong>${terrainLabel(status)}</strong></button>`).join('')}</div>
    ${statusNote?`<p class="work-status-note ${blocked?'mep-warning':''}">${statusNote}</p>`:''}
    ${portionActions}
    ${hints.length?`<p class="work-status-note">${hints.join(' ')}</p>`:''}
    ${quick}
    ${one&&!checked?'<button class="precise-progress-button" data-precise-progress>Saisir un pourcentage ou une quantité</button>':''}
    <div class="terrain-selection-footer">
      ${one?`<button class="terrain-text-button" data-adjust-element>Ajuster le tracé</button><button class="terrain-text-button" data-edit-element>${icon('edit')}Modifier</button>`:''}
      <span class="terrain-current-state">${one?'':'En cours = 50 % par défaut'}</span>
      <button class="terrain-text-button" data-open-details aria-label="Détails et contrôle"><span class="full-details-label">Détails et contrôle</span><span class="compact-details-label" aria-hidden="true">Détails</span>${icon('chevron')}</button>
    </div>`;
}
export function workRows(elements,state){
  return elements.map(el=>`<button class="work-row" data-pick-element="${e(el.id)}"><span class="work-symbol" style="--status-color:${STATUSES[el.status].color}">${icon({point:'pin',line:'route',area:'area'}[el.kind])}</span><span class="work-description"><strong>${e(el.name)}</strong><span>${e(el.reference)} · ${e(lotFor(el.lotId).company)}</span><small>${quantityCaption(el,state)} · ${terrainLabel(el.status)}${el.status==='progress'?' · '+e(percentText(progressWeight(el)*100)):''}</small></span>${icon('chevron')}</button>`).join('');
}
