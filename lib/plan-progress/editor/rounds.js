import {boot,canChangeStatus} from './bridge.js';
import {isBlocking,mepUnit,plannedQuantity,quantityInput} from './mep-calculations.js';
import {currentElements,escapeHtml as e,lotFor,num,progressWeight,quantity,unitFor} from './model.js';
import {icon} from './icons.js';
const $=id=>document.getElementById(id);
const types=[
  ['point','socket','Un équipement','Prise, vanne, luminaire'],
  ['line','piping','Un tracé','Gaine, tuyau, câble, cloison'],
  ['area','hatch','Une surface','Sol, mur, plafond'],
];
const states={todo:'À faire',progress:'En cours',installed:'Terminé',checked:'Contrôlé'};
const statusText=percent=>percent===0?'À faire':percent===100?'Terminé':'En cours';
export function percentText(percent){
  if(percent>99.9&&percent<100)return '> 99,9 %';
  if(percent>0&&percent<.1)return '< 0,1 %';
  return num(percent,1)+' %';
}
export function introduction(){
  if(!boot.permissions.edit||!boot.groups.length)return '<p class="round-empty">Aucun ouvrage sur cette page.</p>';
  return `<section class="first-work"><h2>Que voulez-vous suivre ?</h2>
  <p>Choisissez un type, puis indiquez où il se trouve sur le plan.</p>
  ${types.map(([kind,image,title,example])=>`<button data-add-kind="${kind}" class="first-choice">
    <span class="trade-symbol">${icon(image)}</span><span><strong>${title}</strong><small>${example}</small></span>${icon('chevron')}
  </button>`).join('')}</section>`;
}
function row(el){
  const lot=lotFor(el.lotId),percent=progressWeight(el)*100;
  const place=el.mep?.zone||el.room||lot.name;
  return `<button class="round-row" data-pick-element="${e(el.id)}" data-stage="${e(el.status)}">
    <span class="trade-symbol">${icon(el.kind==='point'?'equipment':types.find(([kind])=>kind===el.kind)?.[1]||'pin')}</span>
    <span class="round-info"><strong>${e(el.name)}</strong>
    <span>${e([place,lot.company,el.reference].filter(Boolean).join(' · '))}</span>
    <b>${icon(['checked','installed'].includes(el.status)?'checkCircle':'clock')}${states[el.status]}${el.status==='progress'?' · '+e(percentText(percent)):''}</b>
    ${el.status==='progress'?`<progress value="${percent}" max="100" aria-label="Avancement"></progress>`:''}
    ${isBlocking(el)?'<em>Point bloquant</em>':''}</span>${icon('chevron')}</button>`;
}
// Presentation only. Switching views never edits a work or persists an inferred status.
export function renderRound(state,filter,matches,showList,selected,multi){
  const all=currentElements(state,state.currentDoc,state.currentPage);
  const items=all.filter(el=>(filter==='all'||el.lotId===filter)&&(!matches||matches(el)));
  const filtered=all.length>items.length;
  const listing=!!(all.length&&showList&&!multi&&!selected&&!document.body.classList.contains('is-drawing'));
  const empty=!all.length;
  document.body.classList.toggle('first-page-work',empty);
  document.body.classList.toggle('show-round',listing);
  $('showDrawing').setAttribute('aria-pressed',String(!listing));
  $('showList').setAttribute('aria-pressed',String(listing));
  $('viewSwitch').hidden=empty||multi;
  $('roundTools').hidden=empty||!!selected;
  $('roundView').hidden=!listing;
  $('roundHelp').textContent=boot.permissions.edit||boot.permissions.editOwn?'Touchez un ouvrage pour le mettre à jour.':'Touchez un ouvrage pour voir sa fiche.';
  $('roundHelp').hidden=!items.length||!listing;
  $('roundCount').textContent=(filtered?items.length+' sur '+all.length:items.length)+' ouvrage'+((filtered?all:items).length>1?'s':'');
  $('roundRows').innerHTML=listing?items.map(row).join(''):'';
  const reset='<button class="reset-work" data-all-trades>Afficher tous les ouvrages</button>';
  if(listing&&filtered)$('roundRows').insertAdjacentHTML('beforeend',reset);
  if(!selected&&!listing&&!empty){
    $('inspector').innerHTML=`<div class="drawing-tip">${items.length?'Touchez un ouvrage sur le plan.':'Aucun ouvrage avec ces filtres.'}${filtered?reset:''}</div>`;
  }
}
function amount(value){return Number(value.toPrecision(12));}
function quickSpec(el,state){
  if(!el||el.kind==='point'||el.status==='checked'||el.mep?.quantityMode==='estimate'||!canChangeStatus([el],'progress'))return;
  const total=el.mep?plannedQuantity(el,state):quantity(el,state);
  if(!Number.isFinite(total)||total<=0)return;
  const unit=el.mep?mepUnit(el):unitFor(el);
  const done=progressWeight(el);
  const input=quantityInput(total);
  return {total,unit,current:done===1?input.shown:amount(done*total),input};
}
export function quickControls(el,state){
  const spec=quickSpec(el,state);
  if(!spec)return '';
  const {current,total,unit,input}=spec;
  const label=unit==='m'?'Quelle longueur est posée ?':unit==='m²'?'Quelle surface est réalisée ?':'Quelle quantité est réalisée ?';
  return `<form id="quickWork" novalidate>
    <label for="doneQty">${label}</label>
    <div class="quick-line"><button type="button" id="qtyDown" aria-label="Diminuer la quantité">${icon('minus')}</button>
    <div><input id="doneQty" type="number" step="any" min="0" max="${input.max}" value="${current}" required inputmode="decimal">
      <strong>${e(unit)}</strong><small>sur ${num(total,6)} ${e(unit)}</small></div>
    <button type="button" id="qtyUp" aria-label="Augmenter la quantité">${icon('plus')}</button></div>
    <output id="quantityStatus" for="doneQty"></output><progress id="doneBar" aria-label="Avancement prévu" max="100"></progress>
    <button class="button primary" id="saveQty" disabled>Enregistrer</button><button id="cancelQty" type="button" hidden>Annuler la saisie</button>
  </form>`;
}
// Bind to the exact selected object. Use the existing save path for validation,
// history, blocked transitions, MEP portion replacement and offline replay.
export function bindQuick(el,state,save){
  const form=$('quickWork');
  if(!form)return;
  const {current,total,unit,input:measure}=quickSpec(el,state);
  const input=$('doneQty'),submit=$('saveQty');
  function update(){
    const value=input.valueAsNumber;
    const parsed=value===current?progressWeight(el)*100:measure.percent(value);
    const valid=parsed!==null,percent=parsed??0;
    const blocked=valid&&percent===100&&isBlocking(el);
    $('quantityStatus').textContent=!valid?'Saisissez une valeur de 0 à '+num(total,6)+' '+unit+'.':
      blocked?'Résolvez le point bloquant avant de terminer.':statusText(percent)+' · '+percentText(percent);
    $('doneBar').value=percent;
    $('qtyDown').disabled=valid&&value===0;
    $('qtyUp').disabled=valid&&percent===100;
    submit.disabled=!valid||value===current||blocked;
    submit.textContent=valid?'Enregistrer '+num(value,6)+' '+unit:'Enregistrer';
    input.setAttribute('aria-invalid',String(!valid));
    form.dataset.dirty=String(value!==current);
    $('cancelQty').hidden=value===current;
    return percent;
  }
  input.addEventListener('input',update);
  $('cancelQty').onclick=()=>{input.value=String(current);update();};
  for(const [id,direction] of [['qtyDown',-1],['qtyUp',1]])$(id).onclick=()=>{
    const step=total<1?10**Math.floor(Math.log10(total)):1;
    const base=Number.isFinite(input.valueAsNumber)?input.valueAsNumber:current;
    const next=amount(base+step*direction);
    input.value=String(next>=total?measure.shown:Math.max(0,next));
    update();
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const percent=update();
    if(submit.disabled||!form.reportValidity())return;
    submit.disabled=true;
    try{await save(el,percent);}finally{if(form.isConnected)update();}
  };
  update();
}
