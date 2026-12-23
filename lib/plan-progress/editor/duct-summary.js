import {progressWeight} from './geometry.js';
import {mepUnit,plannedQuantity} from './mep-calculations.js';

// A manual classification wins over the wording of imported or legacy work.
const ductName=/(?:^|[^a-z])(?:gaines?|ducts?|ductwork|conductos?)(?=$|[^a-z])/i;
export function isDuct(el){
  if(el.kind!=='line')return false;
  if(typeof el.duct==='boolean')return el.duct;
  const m=el.mep;
  return /^(hvac|ventilation|cvc)$/i.test(m?.discipline||'')||
    [el.name,m?.network,m?.subnetwork].some(label=>label&&ductName.test(label));
}

function emptyGroup(){
  return {count:0,planned:0,executed:0,unscaled:0,estimates:0,otherUnits:0};
}
function finish(group){
  const excluded=group.unscaled+group.estimates+group.otherUnits;
  return {...group,excluded,measured:group.count-excluded,
    remaining:Math.max(0,group.planned-group.executed),
    percent:group.planned>0?group.executed/group.planned*100:null};
}

// Physical linear metres on every page of the current PDF, independent of price,
// price basis, active filters, zoom, selected items or any reference layers.
export function summarizeDucts(state){
  const ducts=emptyGroup(),others=emptyGroup();
  for(const el of state.elements){
    if(el.docId!==state.currentDoc||el.kind!=='line')continue;
    const group=isDuct(el)?ducts:others;
    group.count++;
    if(el.mep?.quantityMode==='estimate'){group.estimates++;continue;}
    if(mepUnit(el)!=='m'){group.otherUnits++;continue;}
    const metres=plannedQuantity(el,state);
    if(!(metres>0&&Number.isFinite(metres))){group.unscaled++;continue;}
    group.planned+=metres;
    group.executed+=metres*progressWeight(el);
  }
  const total=emptyGroup();
  for(const key of Object.keys(total))total[key]=ducts[key]+others[key];
  return {ducts:finish(ducts),others:finish(others),total:finish(total)};
}

const fmt=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:1});
const metres=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:3});
function percentText(group){
  const p=group.percent;
  if(p===null)return '—';
  const step=.1;
  if(p>0&&p<step)return '<'+fmt.format(step)+' %';
  if(p>100-step&&p<100)return '>'+fmt.format(100-step)+' %';
  return fmt.format(p)+' %';
}
const lengthText=n=>n>0&&n<.001?'&lt; 0,001 m':metres.format(n)+' m';
function groupDetail(title,g){
  const count=g.excluded?g.measured+(g.measured>1?' tracés mesurés sur ':' tracé mesuré sur ')+g.count:g.count+' tracé'+(g.count>1?'s':'');
  const percent=percentText(g).replace('<','&lt;');
  return `<section class="duct-group">
    <h3>${title}<strong>${percent}</strong></h3>
    <p>${count}</p>
    ${g.measured?`<progress value="${g.percent}" max="100" aria-label="${title}"></progress>
      <dl>${[['Prévu',g.planned],['Réalisé',g.executed],['Restant',g.remaining]].map(([label,n])=>
        `<div><dt>${label}</dt><dd>${lengthText(n)}</dd></div>`).join('')}</dl>`:''}
  </section>`;
}
function details({ducts,others,total}){
  if(!total.count)return '<p>Aucun tracé sur ce PDF. Ajoutez un tracé pour suivre sa longueur réalisée.</p>';
  const omissions=[
    total.unscaled&&`${total.unscaled} sans longueur définie`,
    total.estimates&&`${total.estimates} en estimation`,
    total.otherUnits&&`${total.otherUnits} dans une autre unité`,
  ].filter(Boolean);
  return `${omissions.length?`<p class="duct-warning"><strong>* Calcul incomplet</strong><br>Tracés écartés du calcul · ${omissions.join(' · ')}. Définissez l’échelle de chaque page ou renseignez une longueur prévue en mètres.</p>`:''}
    ${groupDetail('Gaines',ducts)}
    ${others.count?groupDetail('Autres tracés',others):''}
    ${groupDetail('Tous les tracés',total)}
    <p>Longueur réalisée divisée par la longueur prévue, tous lots confondus. Le total inclut les gaines. Les équipements et surfaces sont exclus.</p>`;
}

export function renderDuctSummary(state){
  const $=id=>document.getElementById(id);
  const summary=summarizeDucts(state),button=$('ductSummaryButton'),dialog=$('ductSummaryDialog');
  button.hidden=false;
  button.parentElement.toggleAttribute('data-partial',summary.total.excluded>0);
  for(const [id,g] of [['ductPercent',summary.ducts],['linePercent',summary.total]]){
    $(id).textContent=percentText(g)+(g.excluded?'*':'');
  }
  const label=`Gaines ${percentText(summary.ducts)}, tous tracés ${percentText(summary.total)}. ${summary.total.excluded?'Calcul incomplet. ':''}Voir le détail du PDF, toutes pages.`;
  button.title=label;
  button.setAttribute('aria-label',label);
  const show=()=>{
    const doc=state.documents.find(d=>d.id===state.currentDoc);
    $('ductSummaryScope').textContent=[doc?.name,'Toutes les pages du PDF'].filter(Boolean).join(' · ');
    $('ductSummaryDetail').innerHTML=details(summary);
  };
  if(dialog.open)show();
  button.onclick=()=>{show();dialog.showModal();dialog.scrollTop=0;};
}
