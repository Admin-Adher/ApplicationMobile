import {refineDucts} from './duct-refine.js';
import {boot,request} from './bridge.js';
import {escapeHtml as e,num,scaleKey,shapeQuantity,currentElements} from './model.js';
import {geometryProblem,distance} from './geometry.js';
import {isDuct} from './duct-summary.js';
import {icon} from './icons.js';

const lengthOf=points=>shapeQuantity('line',points,1);
const onPage=(state,scan)=>currentElements(state,scan.docId,scan.page);
const coord=n=>Number.isFinite(n)&&n>=0&&n<=1000;
const failures={
  SESSION:'Votre session a expiré. Reconnectez-vous avant de relancer la détection.',
  FORBIDDEN:'Vous n’avez pas accès à la détection sur ce plan. Vérifiez vos droits auprès du responsable du chantier.',
  RATE:'Trop de demandes rapprochées. Patientez un instant avant de réessayer.',
  LIMIT:'Le quota d’analyses IA est atteint. Vous pouvez toujours tracer les gaines manuellement.',
  INPUT:'Cette page n’a pas pu être analysée. Rouvrez le plan pour vérifier sa version et sa pagination.',
  NETWORK:'La détection nécessite une connexion à Internet. Réessayez une fois la connexion rétablie.',
  UNAVAILABLE:'Le service de détection est temporairement indisponible. Réessayez plus tard.',
  MODEL:'L’IA n’a pas renvoyé de tracés exploitables. Relancez l’analyse ou tracez les gaines manuellement.',
  TOO_LARGE:'La page est trop volumineuse pour être analysée. Vous pouvez tracer les gaines manuellement.',
};

// Compare centre lines, independent of direction or extra vertices. A crossing
// or a pair of lines which only share an endpoint must not hide a suggestion.
function overlaps(points,other){
  const shorter=Math.min(lengthOf(points),lengthOf(other));
  if(!shorter)return false;
  const tolerance=Math.min(2,shorter*.1);
  let covered=0;
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i],len=distance(a,b);
    const ux=(b.x-a.x)/len,uy=(b.y-a.y)/len,spans=[];
    for(let j=1;j<other.length;j++){
      const c=other[j-1],d=other[j];
      const start=(c.x-a.x)*ux+(c.y-a.y)*uy,end=(d.x-a.x)*ux+(d.y-a.y)*uy;
      const lo=Math.max(0,Math.min(start,end)),hi=Math.min(len,Math.max(start,end));
      if(hi<=lo)continue;
      const offset=(c.y-a.y)*ux-(c.x-a.x)*uy,slope=((d.y-c.y)*ux-(d.x-c.x)*uy)/(end-start);
      if(Math.abs(slope)>.08||Math.abs(offset+(lo-start)*slope)>tolerance||Math.abs(offset+(hi-start)*slope)>tolerance)continue;
      spans.push([lo,hi]);
    }
    let last=0;
    for(const [lo,hi] of spans.sort((a,b)=>a[0]-b[0])){
      covered+=Math.max(0,hi-Math.max(lo,last));last=Math.max(last,hi);
    }
    if(covered>=shorter*.9)return true;
  }
  return false;
}

function proposals(result,scan,state){
  if(!Array.isArray(result?.ducts)||result.ducts.length>32)throw Error('MODEL');
  const known=onPage(state,scan).filter(isDuct),items=[];
  let duplicates=0,partial=!!result.partial;
  for(const candidate of result.ducts){
    const raw=candidate?.points;
    if(!Array.isArray(raw)||raw.length<2||raw.length>32||raw.some(p=>!coord(p?.x)||!coord(p?.y))){partial=true;continue;}
    // The model uses separate 0…1000 axes. The editor uses the PDF width for both.
    const points=raw.map(p=>({x:p.x,y:p.y*scan.ratio}));
    if(geometryProblem('line',points)){partial=true;continue;}
    if(known.some(el=>overlaps(points,el.points))){duplicates++;continue;}
    const {confidence,width}=candidate;
    const item={points,length:lengthOf(points)*scan.scale,
      confidence:Number.isFinite(confidence)&&confidence>=0&&confidence<=1?Math.round(confidence*100):null,
      ductWidth:Number.isFinite(width)&&width>=.1&&width<=150?width:null};
    items.push(item);known.push(item);
  }
  return {items,duplicates,partial};
}

// Use the active PDF.js document. The editor canvas only contains a zoomed
// tile and may have a comparison layer or annotations over it.
async function renderSheet(scan){
  const page=await scan.pdf.getPage(scan.page);
  if(scan.disposed)return;
  const {width,height}=page.getViewport({scale:1});
  scan.ratio=height/width;
  if(!Number.isFinite(scan.ratio)||scan.ratio<=0||scan.ratio>100)throw Error('Format de page incompatible.');
  // The magnet may request a crop. PDF.js renders it directly so that
  // zooming in improves the evidence without allocating a full-size sheet.
  const region=scan.region||{x:0,y:0,w:1000,h:1000*scan.ratio};
  const factor=1600/Math.max(region.w,region.h);
  const viewport=page.getViewport({scale:factor*1000/width});
  scan.ratio=region.h/region.w;
  const canvas=scan.canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(region.w*factor));canvas.height=Math.max(1,Math.round(region.h*factor));
  const canvasContext=canvas.getContext('2d',{alpha:false});
  scan.task=page.render({canvasContext,viewport,background:'#fff',
    transform:[canvas.width/(region.w*factor),0,0,canvas.height/(region.h*factor),
      -region.x*canvas.width/region.w,-region.y*canvas.height/region.h]});
  await scan.task.promise;scan.task=null;
  if(scan.disposed)return;
  for(const quality of [.91,.79,.64,.48]){
    const image=canvas.toDataURL('image/jpeg',quality);
    if(image.startsWith('data:image/jpeg;base64,')&&image.length<1_400_000)return image;
  }
  throw Error('TOO_LARGE');
}

function row(item,index){
  const n=index+1;
  return `<div class="ds-row">
    <label class="ds-choice"><input type="checkbox" data-choose="${index}"><span><strong>Gaine ${n} · ${num(item.length,2)} m</strong>
    <small>${item.confidence===null?'À vérifier':'Confiance IA '+item.confidence+' %'}</small></span></label>
    <button data-locate="${index}" aria-label="Centrer sur la gaine ${n}" title="Centrer sur cette gaine">${icon('search')}</button>
    <label class="ds-size" hidden>Largeur réelle (cm)<input class="input" type="text" inputmode="decimal" maxlength="12"
      data-width="${index}" placeholder="Facultatif" aria-label="Largeur réelle de la gaine ${n} en centimètres"></label>
  </div>`;
}

function overlay(item,index){
  const points=item.points.map(p=>p.x+','+p.y).join(' ');
  return `<g data-trace="${index}"><polyline points="${points}" class="ds-band"/>
    <polyline points="${points}" class="ds-axis" vector-effect="non-scaling-stroke"/>
    <polyline points="${points}" class="ds-hit" vector-effect="non-scaling-stroke"/></g>`;
}

function preview(root,scan,items){
  const frame=root.querySelector('.ds-frame'),paper=root.querySelector('.ds-paper'),layer=paper.querySelector('svg');
  const fit=root.querySelector('[data-fit]'),more=root.querySelector('[data-more]'),less=root.querySelector('[data-less]');
  const compare=root.querySelector('[data-compare]');
  paper.prepend(scan.canvas);
  let zoom=1;
  const badges=items.map((item,i)=>{
    const line=layer.querySelector(`[data-trace="${i}"] .ds-axis`);
    const center=line.getPointAtLength(line.getTotalLength()/2);
    const badge=document.createElement('button');
    badge.dataset.badge=i;badge.textContent=i+1;
    badge.setAttribute('aria-label','Sélectionner la gaine '+(i+1));
    badge.style.left=center.x/10+'%';badge.style.top=center.y/10/scan.ratio+'%';
    paper.append(badge);return badge;
  });
  function layout(next,point){
    const w=frame.clientWidth,h=frame.clientHeight;if(!w||!h)return;
    const center=point||{x:paper.offsetWidth<=w?500:(frame.scrollLeft+w/2)/paper.offsetWidth*1000,
      y:paper.offsetHeight<=h?500*scan.ratio:(frame.scrollTop+h/2)/paper.offsetHeight*1000*scan.ratio};
    zoom=next;
    const width=Math.min(w,h/scan.ratio)*zoom;
    paper.style.width=width+'px';paper.style.height=width*scan.ratio+'px';
    frame.scrollLeft=width*center.x/1000-w/2;frame.scrollTop=width*center.y/1000-h/2;
    fit.textContent=Math.round(zoom*100)+' %';more.disabled=zoom>=8;less.disabled=zoom<=1;
  }
  const visible=show=>{
    paper.classList.toggle('ds-clean',!show);
    compare.setAttribute('aria-pressed',String(show));compare.textContent=show?'Masquer':'Afficher';
  };
  compare.onclick=()=>visible(paper.classList.contains('ds-clean'));
  more.onclick=()=>layout(zoom*2);less.onclick=()=>layout(zoom/2);fit.onclick=()=>layout(1);
  const observer=new ResizeObserver(()=>layout(zoom));observer.observe(frame);
  scan.disconnect=()=>observer.disconnect();
  layout(1);
  for(const [index,badge] of badges.entries()){
    const check=root.querySelector(`[data-choose="${index}"]`),line=layer.querySelector(`[data-trace="${index}"]`);
    items[index].line=line;items[index].badge=badge;
    badge.onclick=line.onclick=()=>{
      check.click();
      check.closest('.ds-row').scrollIntoView({block:'nearest'});
    };
    root.querySelector(`[data-locate="${index}"]`).onclick=()=>{
      visible(true);
      const box=line.getBBox(),point={x:box.x+box.width/2,y:box.y+box.height/2};
      const multiple=Math.min(frame.clientWidth/(box.width||1),frame.clientHeight/(box.height||1))*
        1000/Math.min(frame.clientWidth,frame.clientHeight/scan.ratio);
      layout(multiple>=10?8:multiple>=5?4:multiple>=2.2?2:1,point);
      paper.querySelector('[data-focus]')?.removeAttribute('data-focus');badge.setAttribute('data-focus','');
    };
  }
}

function review(root,scan,{items,duplicates,partial},apply){
  root.classList.add('ds-review');
  const companies=new Map(boot.groups.map(group=>[group.companyId,group.company]));
  const note=[duplicates?duplicates+' doublon'+(duplicates>1?'s écartés':' écarté'):'',partial?'Résultat partiel':''].filter(Boolean).join(' · ');
  root.innerHTML=`${heading('Vérifier les gaines',scan.page)}
    <div class="ds-preview">
      <div class="ds-frame" tabindex="0" role="region" aria-label="Aperçu de la page et des gaines">
        <div class="ds-paper"><svg aria-hidden="true" viewBox="0 0 1000 ${1000*scan.ratio}" preserveAspectRatio="none">${items.map(overlay).join('')}</svg></div>
      </div>
      <div class="ds-tools">
        <button data-compare aria-pressed="true" aria-label="Afficher les tracés">Masquer</button>
        <button data-less aria-label="Dézoomer">${icon('minus')}</button>
        <button data-fit aria-label="Ajuster à la page">100 %</button>
        <button data-more aria-label="Zoomer">${icon('plus')}</button>
      </div>
    </div>
    <section class="ds-panel" aria-label="Gaines proposées">
      <p>Vérifiez les tracés sur le PDF. Seules les gaines cochées seront ajoutées à l’état « À faire ».</p>
      ${note?`<p class="ds-note">${note}</p>`:''}
      <label>Entreprise<select class="input" required data-company><option value="">Choisir une entreprise</option>
       ${[...companies].map(([id,name])=>`<option value="${e(id)}">${e(name)}</option>`).join('')}</select></label>
      <label hidden>Lot<select class="input" data-lot></select></label>
      <label class="ds-select-all"><input type="checkbox" data-all>Tout sélectionner (${items.length})</label>
      <p class="ds-hint">L’épaisseur estimée est visuelle. Indiquez une largeur seulement si vous la connaissez.</p>
      ${items.map(row).join('')}
    </section>
    <div class="ds-footer">
      <div role="status" aria-live="polite"></div>
      <button class="button primary" data-apply disabled>Ajouter au plan</button>
    </div>`;
  const find=s=>root.querySelector(s),company=find('[data-company]'),lot=find('[data-lot]'),all=find('[data-all]'),add=find('[data-apply]');
  const checks=Array.from(root.querySelectorAll('[data-choose]')),widths=Array.from(root.querySelectorAll('[data-width]'));
  preview(root,scan,items);
  const selected=()=>items.filter((_,i)=>checks[i].checked);
  function update(){
    let invalid=false;
    for(const [i,item] of items.entries()){
      const input=widths[i],value=input.value.trim(),checked=checks[i].checked;
      const widthM=value&&checked?Number(value.replace(',','.'))/100:null;
      const bad=widthM!==null&&(!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value)||!(widthM>0&&widthM<=1000));
      invalid||=bad;item.widthM=bad?null:widthM;
      input.setAttribute('aria-invalid',String(bad));input.closest('label').hidden=!checked;
      item.line.classList.toggle('ds-checked',checked);
      item.line.querySelector('.ds-band').setAttribute('stroke-width',item.widthM?item.widthM/scan.scale:item.ductWidth||0);
      item.badge.setAttribute('aria-pressed',String(checked));
      item.badge.setAttribute('aria-label',(checked?'Désélectionner':'Sélectionner')+' la gaine '+(i+1));
      input.closest('.ds-row').classList.toggle('ds-checked',checked);
    }
    const chosen=selected(),count=chosen.length,total=chosen.reduce((sum,c)=>sum+c.length,0);
    all.checked=count===items.length;all.indeterminate=count>0&&!all.checked;
    add.disabled=!count||!lot.value||invalid;
    find('[role=status]').textContent=invalid?'Largeur incorrecte. Saisissez une valeur positive en cm.':
      !count?'Cochez les tracés à ajouter':!lot.value?'Choisissez '+(company.value?'un lot':'une entreprise'):`${count} gaine${count>1?'s':''} · ${num(total,2)} m`;
    return !add.disabled;
  }
  company.onchange=()=>{
    const groups=boot.groups.filter(group=>group.companyId===company.value);
    lot.closest('label').hidden=groups.length<2;
    lot.innerHTML=(groups.length>1?'<option value="">Choisir un lot</option>':'')+
      groups.map(group=>`<option value="${e(group.id)}">${e(group.name)}</option>`).join('');
    update();
  };
  lot.onchange=update;
  all.onchange=()=>{for(const check of checks)check.checked=all.checked;update();};
  for(const check of checks)check.onchange=update;
  for(const input of widths)input.oninput=update;
  add.onclick=()=>{if(update())apply(selected(),company.value,lot.value);};
  update();find('[data-dismiss]').focus({preventScroll:true});
}

function heading(title,page){
  return `<div class="modal-top"><div><span class="eyebrow">PAGE ${page} · IA</span><h2>${title}</h2></div>
    <button class="terrain-icon-button" data-dismiss aria-label="Fermer">${icon('close')}</button></div>`;
}
function buildElements(state,scan,chosen,lotId){
  const references=new Set(onPage(state,scan).map(el=>el.reference));
  let next=1;
  return chosen.map(({points,widthM,ductWidth})=>{
    let reference;
    do{reference='CVC-'+String(next++).padStart(3,'0');}while(references.has(reference));
    return {id:crypto.randomUUID(),docId:scan.docId,page:scan.page,lotId,reference,kind:'line',points,duct:true,
      ...(ductWidth?{ductWidth}:{}),name:'Gaine '+reference,price:0,status:'todo',note:'',room:'',priceBasis:'linear',
      dimensions:{profile:'rect',displayUnit:'cm',widthM,heightM:null,thicknessM:null}};
  });
}

// Same page renderer, permissions and billing guard as the review flow.
// No progress record is created by a magnet suggestion.
export async function magnetScan(scan,target){
  const image=await renderSheet(scan);
  if(scan.disposed)return [];
  const result=await request('detectDucts',{page:scan.page,pageCount:scan.pdf.numPages,image,
    ...(target==='ducts'?{}:{target})});
  if(scan.disposed)return [];
  const items=proposals(target==='ducts'?refineDucts(result,scan.canvas):result,scan,{elements:[]}).items;
  if(!scan.region)return items;
  const {x,y,w}=scan.region;
  return items.map(({points})=>({points:points.map(p=>({x:x+p.x*w/1000,y:y+p.y*w/1000}))}));
}
export function magnetFailure(error){return failures[error?.code]||failures[error?.message]||failures.UNAVAILABLE;}

export function installDuctScan({onAxes,getState,getPdf,isBusy,toast,record,calibrate,onAdded}){
  const dialog=document.getElementById('ductScanDialog'),button=document.getElementById('detectDucts');
  const allowed=()=>!!boot.permissions.edit&&boot.groups.length>0;
  button.hidden=!allowed();
  let active=null;
  function dispose(){
    if(!active)return;
    active.disposed=true;active.task?.cancel();active.disconnect?.();
    active=null;dialog.replaceChildren();dialog.classList.remove('ds-review');
  }
  const close=()=>{dialog.close();dispose();};
  dialog.addEventListener('close',()=>{if(!dialog.open)dispose();});
  dialog.addEventListener('click',event=>{if(event.target.closest('[data-dismiss]'))close();});
  function message(scan,title,content,label,action){
    dialog.classList.remove('ds-review');
    dialog.innerHTML=heading(title,scan.page)+`<p role="status">${e(content)}</p>
      <div class="ds-actions"><button class="button secondary" data-dismiss>${action?'Annuler':'Fermer'}</button>
      ${action?`<button class="button primary" data-start>${label}</button>`:''}</div>`;
    if(action)dialog.querySelector('[data-start]').onclick=action;
    if(!dialog.open)dialog.showModal();
    dialog.querySelector('[data-dismiss]').focus({preventScroll:true});
  }
  function valid(scan){
    if(!dialog.open||active!==scan)return false;
    const state=getState();
    if(!allowed()||isBusy()||scan.pdf!==getPdf()||scan.docId!==state.currentDoc||scan.page!==state.currentPage||
      scan.scale!==state.calibrations[scaleKey(scan.docId,scan.page)]){
      close();toast('Le plan ou les droits ont changé. Vérifiez la page avant de relancer la détection.');return false;
    }
    return true;
  }
  function apply(scan,chosen,companyId,lotId){
    if(!valid(scan)||!chosen.length||!boot.groups.some(g=>g.companyId===companyId&&g.id===lotId))return;
    const state=getState(),stored=onPage(state,scan).filter(isDuct);
    if(chosen.some(item=>stored.some(el=>overlaps(item.points,el.points)))){
      close();toast('Une gaine existe déjà à cet endroit. Relancez la détection.');return;
    }
    if(state.elements.length+chosen.length>10000){
      dialog.querySelector('[role=status]').textContent='La sélection dépasse les 10 000 ouvrages autorisés.';return;
    }
    const added=buildElements(state,scan,chosen,lotId),n=added.length;
    const detail=`Page ${scan.page} · ${num(chosen.reduce((sum,c)=>sum+c.length,0),2)} m · À faire`;
    close();
    if(record(n+' gaine'+(n>1?'s ajoutées':' ajoutée')+' après vérification IA',detail,()=>state.elements.push(...added),'line')!==false)onAdded(added);
  }
  async function analyse(scan){
    if(!valid(scan)||scan.sent)return;
    scan.sent=true;button.disabled=true;
    message(scan,'Détection en cours','Préparation de la page entière…');
    try{
      const image=await renderSheet(scan);
      if(!valid(scan))return;
      dialog.querySelector('[role=status]').textContent='L’IA recherche les gaines. Vous pouvez fermer cette fenêtre sans ajouter d’ouvrage.';
      const result=await request('detectDucts',{page:scan.page,pageCount:scan.pdf.numPages,image});
      if(!valid(scan))return;
      const data=proposals(refineDucts(result,scan.canvas),scan,getState());
      onAxes?.(scan,data.items);
      if(data.items.length)review(dialog,scan,data,(...args)=>apply(scan,...args));
      else if(data.duplicates)message(scan,'Aucune nouvelle gaine','Les tracés reconnus correspondent à des gaines déjà présentes. Aucun ouvrage ajouté.');
      else if(data.partial)message(scan,'Tracés incertains','Les tracés reçus sont incomplets ou invalides. Vérifiez la page et tracez les gaines à la main.');
      else message(scan,'Aucune gaine détectée','L’IA n’a identifié aucune gaine sur cette page. Vérifiez le plan et ajoutez les tracés manuellement si nécessaire.');
    }catch(error){
      if(!valid(scan))return;
      const code=error?.message;
      const reason=Object.prototype.hasOwnProperty.call(failures,code)?failures[code]:
        scan.canvas&&!scan.task?'La détection n’a pas abouti. Vérifiez votre connexion, puis réessayez.':
        'Le rendu de la page a échoué. Vérifiez que le PDF s’ouvre correctement.';
      message(scan,'Détection indisponible',reason);
    }finally{button.disabled=false;}
  }
  button.addEventListener('click',()=>{
    if(!allowed()||button.disabled||dialog.open)return;
    button.closest('dialog')?.close();
    if(isBusy()||document.querySelector('dialog[open]')){toast('Terminez ou annulez la saisie avant de détecter les gaines.');return;}
    const {currentDoc:docId,currentPage:page,calibrations}=getState(),pdf=getPdf();
    if(!pdf||docId!==boot.plan.id||!(page>=1&&page<=pdf.numPages)){toast('Attendez que la page du PDF soit disponible.');return;}
    dispose();
    const scan=active={docId,page,pdf,scale:calibrations[scaleKey(docId,page)]};
    if(!(Number.isFinite(scan.scale)&&scan.scale>0)){
      message(scan,'Définir l’échelle','Indiquez une distance connue sur cette page, puis relancez la détection pour obtenir les longueurs en mètres.','Définir l’échelle',()=>{if(valid(scan)){close();calibrate();}});
      return;
    }
    message(scan,'Détecter les gaines','En lançant l’analyse, vous envoyez une image de cette page entière à Cloudflare Workers AI. Vérifiez ensuite chaque tracé avant de l’ajouter. Les ouvrages existants sont conservés.','Analyser la page',()=>analyse(scan));
  });
}
