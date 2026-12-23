import {Magnet} from './magnet.js';
import {renderRound,bindQuick} from './rounds.js';
import {renderDuctSummary} from './duct-summary.js';
import {installDuctScan} from './duct-scan.js';
import {attachMepLayers} from './plan-layers.js';
import {createMepUI} from './mep-ui.js';
import {mepTransitionProblem} from './mep-transition.js';
import {plannedQuantity,mepUnit,isBlocking,physicalMeasurementImpact,lineRangeKey,lineWidth,quantityInput} from './mep-calculations.js';
import {GeometryEditor} from './geometry-editor.js';
import {geometryProblem,progressWeight} from './geometry.js';
import {boot,request,applyPermissions,canChangeStatus,canUndo} from './bridge.js';
import {fillIcons,icon} from './icons.js';
import {LOTS,STATUSES,loadState,summary,currentElements,quantity,geometricQuantity,shapeQuantity,lotFor,unitFor,documentPageName,num,money,escapeHtml as e,floorName,scaleKey,billedKey,roundMoney} from './model.js';
import {DimensionForm} from './dimension-form.js';
import {attachMobileViewport} from './mobile-viewport.js';
import {nearbyElements} from './selection.js';
import {renderTerrainInspector,workRows,terrainLabel} from './terrain-view.js';
import {PdfViewer,loadPdf} from './pdf-viewer.js';
import {TouchAim} from './aim.js';
import {DrawingController} from './drawing.js';
import {attachPlanNavigation} from './plan-navigation.js';
import {renderMetrics,renderLotFilters,renderElements,renderInspector,renderTracking,renderHistory} from './views.js';

const $=id=>document.getElementById(id);
attachMobileViewport();
let state=loadState(),view='plan',filter='all',mode='select',multi=false,selected=new Set(),currentPdf=null,loadId=0;
let aim;
let pendingGeometry=null,calibrationPoints=null,pendingTool=null,toastTimer;
let editingTargetId=null,editingMetaId=null;
let annotationWidth=0,mep,layers=null;
let workCandidates=null,preferList=true,movingPin=false;
const pendingQuantity=()=>$('quickWork')?.dataset.dirty==='true';
function switchDisplay(list){
  preferList=list;selected.clear();multi=false;
  document.body.classList.remove('enlarged-drawing');
  render();
  if(!list)requestAnimationFrame(()=>viewer.render());
}
$('leavePlan').addEventListener('click',()=>window.dispatchEvent(new Event('bt-progress-close')));
$('showList').onclick=()=>switchDisplay(true);
$('showDrawing').onclick=()=>switchDisplay(false);
$('enlargePlan').onclick=()=>{
  const large=document.body.classList.toggle('enlarged-drawing');
  $('enlargePlan').setAttribute('aria-pressed',String(large));
  $('enlargePlan').setAttribute('aria-label',large?'Réduire le plan':'Agrandir le plan');
  $('enlargePlan').querySelector('span').textContent=large?'Réduire':'Agrandir';
  requestAnimationFrame(()=>viewer.render());
};
$('movePin').onclick=()=>{
  if(pendingGeometry?.kind!=='point'||editingMetaId||editingTargetId)return;
  movingPin=true;
  $('elementDialog').dataset.completed='true';
  $('elementDialog').close();
  drawing.clear();updateMode();
};

const variants={area:'polygon',line:'segment'};
let rightAngles=boot.drawingPreference==='right_angles',allowUnscaled=false;
let adjustingId=null,progressTargetId=null,geometryAccepting=false;
const doc=()=>state.documents.find(d=>d.id===state.currentDoc)||state.documents[0];
const pageLabel=()=>documentPageName(doc(),state.currentPage);
const dimensionForm=new DimensionForm({root:$('elementForm'),getBase:()=>pendingGeometry?shapeQuantity(pendingGeometry.kind,pendingGeometry.points,state.calibrations[scaleKey(state.currentDoc,state.currentPage)]):0});

function storageWarning(message){$('storageNotice').textContent=message;$('storageNotice').hidden=false;}
let durableDocument=JSON.stringify({elements:state.elements,calibrations:state.calibrations,billed:state.billed});
let durableHistory=JSON.stringify(state.history),durableActivity=JSON.stringify(state.elementActivity||{});
let saving=false;
let noteSave=null;
let changingStatus=false;
let unconfirmed=false;
let pendingNote=null;
let closing=false;
window.addEventListener('bt-progress-close',async()=>{
  if(closing)return;closing=true;
  try{
    if(pendingQuantity()&&!unconfirmed)throw Error('Enregistrez la quantité ou annulez la saisie avant de quitter.');
    if(drawing.isDrawing()||geometry.active||mep?.placing||$('mepBlockerDialog').open||$('elementDialog').open||$('calibrationDialog').open)throw Error('Terminez ou annulez le tracé et sa fiche avant de quitter le plan.');
    if(unconfirmed){await request('exit',{unconfirmed:true});return;}
    const input=$('detailsDialog').open?$('elementNote'):null;
    const current=selected.size===1?state.elements.find(el=>selected.has(el.id)):null;
    const note=input&&current&&canChangeStatus([current],'progress')?{id:current.id,value:input.value.trim()}:pendingNote;
    if(note)pendingNote=note;
    flushPendingNote();
    const start=Date.now();while(saving&&Date.now()-start<40000)await new Promise(resolve=>setTimeout(resolve,30));
    if(saving||unconfirmed||(note&&state.elements.find(el=>el.id===note.id)?.note!==note.value))throw Error('La note n’est pas encore enregistrée. Conservez cet écran et réessayez.');
    await request('exit',{});
  }catch(error){await request('closeError',{message:error.message}).catch(()=>{});}
  finally{closing=false;}
});
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const sameDocument=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
let refreshAvailable=false;
window.addEventListener('bt-progress-refresh',()=>{refreshAvailable=true;});
setInterval(async()=>{
  if(!refreshAvailable||pendingQuantity()||saving||unconfirmed||closing||pendingNote||drawing.isDrawing()||geometry.active||document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select'))return;
  refreshAvailable=false;saving=true;document.body.setAttribute('data-progress-saving','');
  try{
    const value=await request('reload',{});
    if(value?.document){
      const next=JSON.stringify(value.document);
      if(!sameDocument(value.document,JSON.parse(durableDocument))){Object.assign(state,value.document);state.undo=[];selected.clear();}
      state.history=value.history||state.history;state.elementActivity=value.elementActivity||state.elementActivity;durableDocument=next;durableHistory=JSON.stringify(state.history);durableActivity=JSON.stringify(state.elementActivity);render();
      $('savedState').textContent='Synchronisé avec le chantier';
    }
  }catch(error){
    if(error.code==='LOCAL_SAVE_UNCONFIRMED'){unconfirmed=true;document.body.setAttribute('data-progress-uncertain','');storageWarning(error.message);}
    $('savedState').textContent='Actualisation indisponible · données locales conservées';
  }
  finally{saving=false;document.body.removeAttribute('data-progress-saving');}
},800);
function persist(noteOnly=false){
  const next=JSON.stringify({elements:state.elements,calibrations:state.calibrations,billed:state.billed});
  if(sameDocument(JSON.parse(next),JSON.parse(durableDocument)))return;
  if(saving)return;
  const before=durableDocument;
  const beforeHistory=durableHistory,beforeActivity=durableActivity;
  saving=true;document.body.setAttribute('data-progress-saving','');$('savedState').textContent='Enregistrement sur cet appareil…';
  if(noteOnly)document.body.setAttribute('data-progress-note-saving','');
  const recent=state.history.at(-1);
  const completion=request('save',{...JSON.parse(next),activity:recent?{title:recent.title,detail:recent.detail,icon:recent.icon}:undefined}).then(result=>{
    if(result.history)state.history=result.history;if(result.elementActivity)state.elementActivity=result.elementActivity;
    durableDocument=next;durableHistory=JSON.stringify(state.history);durableActivity=JSON.stringify(state.elementActivity);$('storageNotice').hidden=true;$('savedState').textContent=result.text;
  }).catch(error=>{
    if(error.code==='LOCAL_SAVE_UNCONFIRMED'){
      unconfirmed=true;document.body.setAttribute('data-progress-uncertain','');storageWarning(error.message);$('savedState').textContent='Enregistrement à vérifier';throw error;
    }
    Object.assign(state,JSON.parse(before));state.history=JSON.parse(beforeHistory);state.elementActivity=JSON.parse(beforeActivity);state.undo=[];selected.clear();if(geometry.active){geometry.stop();adjustingId=null;mode='select';}render();
    storageWarning(error.message+' La modification n’a pas été conservée.');$('savedState').textContent='Échec de l’enregistrement';
    throw error;
  }).finally(()=>{
    saving=false;document.body.removeAttribute('data-progress-saving');
    if(noteOnly){noteSave=null;document.body.removeAttribute('data-progress-note-saving');}
    flushPendingNote();
  });
  // Ordinary edits report failure through the existing storage notice. Status
  // actions also await note saves, and must distinguish failure from success.
  completion.catch(()=>{});
  if(noteOnly)noteSave=completion;
  return completion;
}
function flushPendingNote(){
  if(!pendingNote||saving||unconfirmed)return;
  const note=pendingNote;pendingNote=null;
  const current=state.elements.find(item=>item.id===note.id);
  if(current&&current.note!==note.value)record('Note de terrain enregistrée',`${current.reference} · ${current.name}`,()=>{current.note=note.value;},'file',true);
}

function toast(message,undoable=false){
  clearTimeout(toastTimer);
  $('toast').innerHTML=`<span>${e(message)}</span>${undoable&&canUndo(state)?'<button data-undo>Annuler</button>':''}`;
  $('toast').hidden=false;toastTimer=setTimeout(()=>{$('toast').hidden=true;},5500);
}
function record(title,detail,mutate,eventIcon='checkCircle',noteOnly=false){
  if(saving)return;
  const checkpoint=JSON.stringify({elements:state.elements,calibrations:state.calibrations,billed:state.billed});
  const undoEntry={title,snapshot:JSON.stringify({elements:state.elements,calibrations:state.calibrations,billed:state.billed,currentDoc:state.currentDoc,currentPage:state.currentPage})};
  mutate();
  const problem=mepTransitionProblem(JSON.parse(checkpoint),state,{requireBuilding:true,building:boot.plan?.mepBuilding??boot.plan?.building});
  if(problem){Object.assign(state,JSON.parse(checkpoint));render();toast(problem);return false;}
  state.undo.push(undoEntry);
  if(state.undo.length>12)state.undo.shift();
  // A click on a status blurs the note first. Include that note in the same
  // durable operation rather than dropping its deferred blur callback.
  if(pendingNote){const note=pendingNote;pendingNote=null;const current=state.elements.find(el=>el.id===note.id);if(current)current.note=note.value;}
  const previous=JSON.parse(state.undo.at(-1).snapshot),old=new Map(previous.elements.map(el=>[el.id,el]));
  const changes=state.elements.filter(el=>!sameDocument(old.get(el.id)||null,el)).map(el=>({target:'elements',key:el.id,before:old.get(el.id)||null,after:el}));
  for(const el of previous.elements)if(!state.elements.some(item=>item.id===el.id))changes.push({target:'elements',key:el.id,before:el,after:null});
  state.history.push({id:crypto.randomUUID(),time:new Date().toISOString(),title,detail,icon:eventIcon,changes:JSON.parse(JSON.stringify(changes)),planId:state.currentDoc,userId:boot.userId,author:(boot.people||[]).find(person=>person.id===boot.userId)?.name||'Utilisateur de cet appareil',pending:true});
  state.history=state.history.slice(-80);persist(noteOnly);render();toast(title,true);
}
async function undo(){
  if(saving)return;
  if(state.undo.length){const problem=mepTransitionProblem(state,JSON.parse(state.undo.at(-1).snapshot));if(problem){toast(problem);return;}}
  if(!canUndo(state))return;
  const action=state.undo.pop();if(!action)return;
  const previousDoc=state.currentDoc,previousPage=state.currentPage;
  Object.assign(state,JSON.parse(action.snapshot));selected.clear();
  state.history.push({id:crypto.randomUUID(),time:new Date().toISOString(),title:'Dernière modification annulée',detail:action.title,icon:'undo'});
  persist();render();toast('Modification annulée.');
  if(previousDoc!==state.currentDoc)await openDocument();else if(previousPage!==state.currentPage)await viewer.setPage(state.currentPage);
}

function renderDocumentControls(){
  $('documentSelect').innerHTML=state.documents.map(d=>`<option value="${e(d.id)}" ${d.id===state.currentDoc?'selected':''}>${e(d.name)}${state.documents.filter(other=>other.name===d.name).length>1?` — copie ${state.documents.filter(other=>other.name===d.name).findIndex(other=>other.id===d.id)+1}`:''}</option>`).join('');
  $('documentSelect').title=doc().name+(doc().revision?' · Indice '+doc().revision:'')+(doc().building?' · '+doc().building:'')+(doc().level?' · '+doc().level:'');
  $('pageSelect').innerHTML=Array.from({length:doc().pages},(_,i)=>`<option value="${i+1}" ${state.currentPage===i+1?'selected':''}>${documentPageName(doc(),i+1)}</option>`).join('');
  const scale=state.calibrations[scaleKey(state.currentDoc,state.currentPage)];
  $('documentDetail').textContent=`${doc().pages} page${doc().pages>1?'s':''} · ${pageLabel()} · PDF BuildTrack · ${scale?'Échelle définie':'Échelle à définir'}`;
  $('projectName').textContent=[boot.projectName,doc().name,doc().level].filter(Boolean).join(' · ');
  $('projectName').title=$('projectName').textContent;
  $('sourceContext').hidden=true;
  $('focusBuilding').hidden=!doc().viewRegion;$('focusDetail').hidden=!doc().detailRegion;
}
function applyWorkPermissions(){
  const works=state.elements.filter(el=>selected.has(el.id));
  applyPermissions(works,state);
  const blocked=works.some(isBlocking),controlled=works.some(el=>el.status==='checked');
  for(const button of document.querySelectorAll('button[data-status]')){
    const next=button.dataset.status;
    if(blocked&&(next==='installed'||next==='checked'))button.disabled=true;
    if(controlled&&next!=='checked'){
      const individual=works.length===1&&button.closest('#detailsDialog');
      if(next==='installed'?works.every(el=>el.status==='checked'):!individual)button.disabled=true;
    }
  }
}
function render(){
  document.body.classList.toggle('has-work-selection',selected.size>0);
  const oldFinancialTable=$('trackingView').querySelector('.table-scroll');
  const financialScroll=oldFinancialTable?{left:oldFinancialTable.scrollLeft,top:oldFinancialTable.scrollTop}:null;
  renderDuctSummary(state);
  renderDocumentControls();renderMetrics($('metrics'),state,state.currentDoc,state.currentPage);
  renderLotFilters($('lotFilters'),filter);
  $('terrainLotSelect').value=filter;
  renderElements($('elementsLayer'),state,state.currentDoc,state.currentPage,filter,selected,mep?.matches);
  if(editingTargetId)document.querySelector(`[data-element="${CSS.escape(editingTargetId)}"]`)?.classList.add('redraw-target');
  const previousWork=$('inspector').dataset.work;
  const chosen=selected.size===1?state.elements.find(el=>selected.has(el.id)):undefined;
  renderTerrainInspector($('inspector'),state,state.currentDoc,state.currentPage,selected);
  $('inspector').dataset.work=chosen?.id||'';
  if(previousWork!==$('inspector').dataset.work)$('inspector').scrollTop=0;
  bindQuick(chosen,state,saveProgress);
  renderTracking($('trackingView'),state,state.currentDoc,state.currentPage);
  const financialTable=$('trackingView').querySelector('.table-scroll');
  if(financialTable){const hint=document.createElement('p');hint.className='table-touch-hint';hint.textContent='Glissez le tableau de gauche à droite pour voir tous les montants.';financialTable.before(hint);}
  if(view==='tracking'&&financialScroll&&financialTable)financialTable.scrollTo({...financialScroll,behavior:'instant'});
  $('trackingView').querySelectorAll('input[type="number"]').forEach(input=>input.inputMode='decimal');
  renderHistory($('historyView'),state);
  $('historyCount').textContent=state.history.length;
  $('terrainUndo').disabled=!canUndo(state);
  $('terrainHint').textContent=multi?'Sélection multiple · touchez les ouvrages':currentElements(state,state.currentDoc,state.currentPage,filter).length?'Touchez un ouvrage · glissez pour déplacer':'Aucun ouvrage dans ce lot';
  $('menuMultiButton').innerHTML=icon('select')+(multi?'Terminer la sélection multiple':'Sélectionner plusieurs ouvrages');
  $('menuMultiButton').setAttribute('aria-pressed',String(multi));
  $('finishMultiSelection').hidden=!multi;
  $('multiButton').setAttribute('aria-pressed',String(multi));
  $('legend').innerHTML=Object.values(STATUSES).map(s=>`<span><b class="status-dot" style="background:${s.color}"></b>${s.label}</span>`).join('');
  fillIcons();updateMode();applyWorkPermissions();mep?.render();layers?.render();
  $('terrainUndo').hidden=$('terrainUndo').disabled;
  if(selected.size||mode!=='select'||multi)document.body.classList.remove('enlarged-drawing');
  if(!document.body.classList.contains('enlarged-drawing')){
    $('enlargePlan').setAttribute('aria-pressed','false');
    $('enlargePlan').setAttribute('aria-label','Agrandir le plan');
    $('enlargePlan').querySelector('span').textContent='Agrandir';
  }
  renderRound(state,filter,mep?.matches,preferList,selected.size,multi);
}
function setView(next){
  if(next!=='plan'&&(drawing.isDrawing()||geometry.active||mep?.placing)){toast('Terminez ou annulez le tracé avant de quitter le plan.');return;}
  document.body.dataset.view=next;
  $('returnPlanButton').hidden=next==='plan';
  $('addWorkButton').hidden=next!=='plan'||!boot.permissions.edit||!boot.groups.length;
  view=next;for(const name of ['plan','tracking','history','mep'])$(`${name}View`).hidden=name!==view;
  document.querySelectorAll('[data-view]').forEach(button=>{
    if(!button.classList.contains('tab')&&!button.classList.contains('rail-button'))return;
    button.classList.toggle('active',button.dataset.view===view);
    if(button.dataset.view===view)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  });
  if(view==='plan')setTimeout(()=>viewer.render(),0);
}
function updateMode(pointCount=drawing?.points.length||0){
  const tracing=['point','line','area','calibrate','focus','adjust','mep-blocker','mep-portion'].includes(mode);
  document.body.classList.toggle('is-drawing',tracing);
  document.body.classList.toggle('is-adjusting',mode==='adjust');
  $('addWorkButton').disabled=tracing;$('planMenuButton').disabled=tracing;
  for(const id of ['documentSelect','pageSelect','terrainLotSelect'])$(id).disabled=tracing;
  document.querySelectorAll('[data-tool]').forEach(button=>{const active=button.dataset.tool===mode&&(!button.dataset.lineVariant||button.dataset.lineVariant===variants.line);button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  $('planPaper').classList.toggle('drawing',['point','line','area','calibrate','focus'].includes(mode));
  $('planViewport').classList.toggle('pan-mode',mode==='pan');
  aim?.sync(mode,variants[mode],!!pendingTool);
  drawing.magnet?.sync(mode,variants[mode]);
  if(mode==='mep-blocker'||mode==='mep-portion'){$('shapeOptions').hidden=true;$('drawingMessage').hidden=true;$('drawingDock').hidden=true;return;}
  if(mode==='adjust'){$('shapeOptions').hidden=true;$('drawingMessage').hidden=true;$('drawingDock').hidden=true;return;}
  const instructions={point:movingPin?'Touchez le nouvel emplacement.':'Touchez son emplacement sur le plan.',pan:'Glissez pour déplacer le plan. Ctrl + molette pour zoomer.',line:variants.line==='path'?'Placez le départ, les coudes et l’arrivée, puis « Terminer ».':'Placez le départ, puis l’arrivée du segment droit.',area:variants.area==='rotated'?'Placez le départ du mur, sa direction, puis la largeur.':variants.area==='rectangle'?'Touchez deux coins opposés : le rectangle se ferme tout seul.':'Touchez les coins, puis « Terminer la surface ».',calibrate:'Placez deux points aux extrémités d’une distance connue.',focus:'Touchez deux coins opposés de la zone à agrandir.'};
  $('drawingMessage').hidden=mode==='select';
  $('drawingMessage').innerHTML=mode==='select'?'':`<span><strong>${editingTargetId?'Corriger le tracé':{point:movingPin?'Déplacer le point':'1 sur 2 · Où est l’équipement ?',line:'Tracer un cheminement',area:'Délimiter une surface',calibrate:'Régler l’échelle',focus:'Agrandir une zone',pan:'Déplacer le plan'}[mode]}</strong> ${instructions[mode]}<small class="touch-plan-hint">Deux doigts pour déplacer et zoomer.</small></span>${mode==='calibrate'&&['line','area'].includes(pendingTool)?'<button data-mep-unscaled>Tracer sans métrage</button>':''}${['area','line'].includes(mode)?'':'<button data-cancel-drawing>Annuler</button>'}`;
  if(!aim?.active&&['line','area','calibrate'].includes(mode)){
    $('drawingMessage').insertAdjacentHTML('beforeend','<button id="activateAim">Viseur</button>');
    drawing.magnet?.mount(false);
  }
  $('shapeOptions').hidden=!['area','line'].includes(mode);
  const options=mode==='area'?[['polygon','Contour'],['rectangle','Rectangle'],['rotated','Rect. orienté']]:[['segment','Segment'],['path','Cheminement']];
  $('shapeOptions').innerHTML=['area','line'].includes(mode)?options.map(([value,label])=>`<button data-variant="${value}" aria-pressed="${variants[mode]===value}" class="${variants[mode]===value?'active':''}">${label}</button>`).join('')+(mode==='line'&&variants.line==='path'?`<div class="angle-options" role="group" aria-label="Direction du cheminement"><button data-angle="free" aria-pressed="${!rightAngles}">Libre</button><button data-angle="right_angles" aria-pressed="${rightAngles}">Équerre</button></div>`:''):'';
  updateDraftUI();
}
function updateDraftUI(){
  if(drawing.aim?.active){$('drawingDock').hidden=true;$('nearFinish').hidden=true;return;}
  const active=['area','line'].includes(mode),points=drawing.points,count=points.length,canFinish=drawing.canFinish(),minimum=mode==='area'?3:2;
  $('drawingDock').hidden=!active;
  $('draftCount').textContent=`${count} point${count>1?'s':''}`;
  $('draftMeasure').textContent=allowUnscaled?`${count} point(s) · quantité à renseigner`:count>=minimum?`${num(shapeQuantity(mode,points,state.calibrations[scaleKey(state.currentDoc,state.currentPage)]),2)} ${mode==='area'?'m²':'m'} · référence mesurée`:mode==='area'&&variants.area==='rectangle'?'Deux coins opposés suffisent':`Placez au moins ${minimum} points`;
  $('finishDrawing').hidden=!canFinish;$('finishDrawing').disabled=count<minimum;
  $('finishDrawing').innerHTML=icon('check')+'<span class="finish-label">Terminer</span>';
  $('finishDrawing').setAttribute('aria-label',mode==='area'?'Terminer la surface':'Terminer le cheminement');
  if(canFinish&&count>=minimum)$('draftCount').textContent=`${count} points placés — prêt à terminer`;
  $('removeLastPoint').disabled=!count;
  $('nearFinish').hidden=!(canFinish&&count>=minimum)||Boolean(document.querySelector('dialog[open]'))||!$('planOverlay').getClientRects().length;
  if($('nearFinish').hidden)return;
  const panel=$('planView').querySelector('.plan-panel').getBoundingClientRect(),v=$('planViewport').getBoundingClientRect(),p=$('planOverlay').createSVGPoint();
  p.x=points.at(-1).x;p.y=points.at(-1).y;const screen=p.matrixTransform($('planOverlay').getScreenCTM());
  $('nearFinish').style.left=`${Math.max(v.left+10,Math.min(screen.x+22,v.right-195))-panel.left}px`;
  $('nearFinish').style.top=`${Math.max(v.top+10,Math.min(screen.y+18,v.bottom-75))-panel.top}px`;
  $('nearFinish').querySelector('button').innerHTML=icon('check')+(mode==='area'?'Fermer la surface':'Valider le cheminement');
  $('nearFinish').querySelector('span').textContent=mode==='area'?'ou touchez le premier point':'ou appuyez sur Entrée';
}
function setTool(next){
  if(['point','line','area','calibrate'].includes(next)&&(!boot.permissions.edit||saving||!LOTS.length))return;
  preferList=false;multi=false;allowUnscaled=false;
  selected.clear();drawing.clear();pendingGeometry=null;calibrationPoints=null;editingTargetId=null;editingMetaId=null;
  if((next==='line'||next==='area')&&!state.calibrations[scaleKey(state.currentDoc,state.currentPage)]){
    pendingTool=next;mode='calibrate';toast('Définissez d’abord une distance connue pour mesurer ce plan.');
  }else{pendingTool=null;mode=next;}
  render();
}
function traceWithoutScale(){
  const next=pendingTool;if(!['line','area'].includes(next)||!boot.permissions.edit||saving)return;
  $('calibrationDialog').dataset.completed='true';$('calibrationDialog').close();drawing.clear();calibrationPoints=null;pendingTool=null;allowUnscaled=true;mode=next;render();toast('Tracé sans métrage : renseignez ensuite le quantitatif prévu ou une estimation MEP.');
}
function clearSelection(){selected.clear();render();}
function selectElement(id,additive=false){
  const el=state.elements.find(item=>item.id===id);
  if(!el||el.docId!==state.currentDoc||el.page!==state.currentPage||(filter!=='all'&&el.lotId!==filter)||mep&&!mep.matches(el))return;
  if(multi||additive){if(selected.has(id))selected.delete(id);else selected.add(id);}else selected=new Set([id]);
  render();
}
async function changeStatus(status,fromDetails=false){
  if(changingStatus||unconfirmed)return false;
  const ids=new Set(selected);if(!ids.size)return false;
  const input=$('detailsDialog').open?$('elementNote'):null;
  const current=ids.size===1?state.elements.find(el=>ids.has(el.id)):null;
  if(input&&current&&canChangeStatus([current],'progress')&&current.note!==input.value.trim())pendingNote={id:current.id,value:input.value.trim()};
  changingStatus=true;
  try{
    // Blur may already have started saving the note before pointer-up/click.
    // Keep this action bound to its original works and wait for durable success.
    while(saving&&noteSave){
      document.body.setAttribute('data-progress-status-waiting','');
      await noteSave;
    }
    const elements=state.elements.filter(el=>ids.has(el.id));
    if(elements.length!==ids.size||!canChangeStatus(elements,status)||saving||unconfirmed){toast('Vous ne pouvez pas modifier cet avancement.');return false;}
    // Completing a mixed selection must never revoke an existing control,
    // or reset a partially installed line if its current state already matches.
    const targets=elements.filter(el=>el.status!==status&&!(el.status==='checked'&&status==='installed'));
    if(!targets.length){flushPendingNote();toast('Cet état est déjà renseigné.');return true;}
    if(['installed','checked'].includes(status)&&targets.some(el=>(el.blockers||[]).some(b=>b.blocksProgress&&!['resolved','closed'].includes(b.status)))){toast('Résolvez les points bloquants avant de terminer ou contrôler cet ouvrage.');return false;}
    if(targets.some(el=>el.status==='checked')){
      if(!fromDetails||targets.length!==1||ids.size!==1){toast('Modifiez un ouvrage contrôlé depuis sa fiche individuelle.');return false;}
      if(!await confirmAction('Reprendre un ouvrage contrôlé ?','<p>Le contrôle sera retiré et le montant validé sera recalculé.</p>','Reprendre l’ouvrage'))return false;
    }else if(status==='todo'&&targets.some(el=>el.kind==='line'&&el[lineRangeKey(el)]?.length)){
      if(!await confirmAction('Remettre à zéro ?','<p>Les portions réalisées sur les tracés sélectionnés seront effacées.</p>','Remettre à zéro'))return false;
    }
    if(saving||unconfirmed||!canChangeStatus(targets,status)||targets.some(el=>!state.elements.includes(el)))return false;
    const title=`${targets.length===1?targets[0].name:`${targets.length} ouvrages`} → ${terrainLabel(status)}`;
    const saved=record(title,`${doc().name} · ${pageLabel()} · ${targets.map(el=>el.reference).join(', ')}`,()=>{
      for(const el of targets){
        el.status=status;
        el.progressPercent=status==='progress'?50:null;
        if(el.kind==='line')el[lineRangeKey(el)]=status==='todo'?[]:status==='progress'?null:[[0,1]];
      }
    });
    if(saved===false)return false;
    return true;
  }catch{
    toast('L’état n’a pas été enregistré. Vérifiez la note avant de réessayer.');return false;
  }finally{
    changingStatus=false;document.body.removeAttribute('data-progress-status-waiting');
  }
}
async function showGeometry(kind,points){
  if(geometryAccepting)return;
  const lot=filter!=='all'?lotFor(filter):(LOTS.find(lot=>lot.kind===kind)||LOTS[0]),q=shapeQuantity(kind,points,state.calibrations[scaleKey(state.currentDoc,state.currentPage)]);
  if((!q&&!allowUnscaled)||!Number.isFinite(q)){toast('Ce tracé ne permet pas de calculer une quantité. Recommencez.');drawing.clear();return;}
  if(editingTargetId){
    const el=state.elements.find(el=>el.id===editingTargetId);if(!el)return;
    geometryAccepting=true;
    try{if(!await confirmMeasurements([{...el,points}],state.calibrations,'Corriger ce tracé ?',true))return;
    record('Tracé de l’ouvrage corrigé',`${el.reference} · ${num(q,2)} ${unitFor(kind)}`,()=>{el.points=points;},'edit');
    drawing.clear();editingTargetId=null;mode='select';selected=new Set([el.id]);render();return;
    }finally{geometryAccepting=false;}
  }
  if(movingPin&&kind==='point'&&pendingGeometry){
    pendingGeometry.points=points;movingPin=false;updateMode();$('elementDialog').showModal();return;
  }
  editingMetaId=null;
  pendingGeometry={kind,points,lotId:lot.id};
  $('elementDialog').classList.toggle('place-pin',kind==='point');
  $('movePin').hidden=kind!=='point';
  $('workNameLabel').textContent=kind==='point'?'Nom de l’équipement':'Nom de l’ouvrage';
  $('newElementTitle').textContent=kind==='point'?'Nouvel équipement':kind==='line'?(variants.line==='path'?'Nouveau cheminement':'Nouvelle longueur'):'Nouvelle surface';
  $('elementName').value='';
  $('elementName').placeholder={point:'Ex. Vanne d’arrêt',line:'Ex. Gaine de soufflage',area:'Ex. Carrelage'}[kind];$('elementPrice').value=lot.price;
  $('elementDialogEyebrow').textContent=kind==='point'?'2 sur 2 · Équipement':'Nouvel ouvrage';$('elementSubmit').textContent='Ajouter au plan';
  $('elementLot').innerHTML=LOTS.map(item=>`<option value="${e(item.id)}" ${item.id===lot.id?'selected':''}>${e(item.company)} · ${e(item.name)}</option>`).join('');
  $('newElementInfo').innerHTML=allowUnscaled?'<strong>Tracé sans échelle</strong><br>Renseignez le quantitatif prévu ou choisissez « Estimation manuelle ». Aucun métrage financier n’est calculé.':`<strong>Mesure du tracé : ${num(q,2)} ${unitFor(kind)}</strong><br>${kind==='area'?'Surface du contour':kind==='line'?'Longueur totale du tracé':'Équipement à l’unité'}`;
  dimensionForm.setElement({kind});mep?.setElement({kind});if(allowUnscaled)mep?.setUnscaled();
  $('advancedElementOptions').open=false;updateSimplePrice();
  $('elementDialog').showModal();
}
const drawing=new DrawingController({overlay:$('planOverlay'),layer:$('draftLayer'),getMode:()=>mode,getVariant:()=>variants[mode],getRightAngles:()=>rightAngles,getScale:()=>state.calibrations[scaleKey(state.currentDoc,state.currentPage)],getAllowUnscaled:()=>allowUnscaled,onGeometry:showGeometry,onCalibration:points=>{calibrationPoints=points;$('realDistance').value='';$('realDistance').setCustomValidity('');$('calibrationDialog').showModal();},onFocus:async region=>{drawing.clear();mode='select';render();await viewer.focus(region);updateZoom();},onPoints:updateMode,onPreview:updateDraftUI,onError:message=>toast(message)});
function confirmAction(title,body,label='Confirmer'){
  const dialog=$('decisionDialog');if(dialog.open)return Promise.resolve(false);
  $('decisionTitle').textContent=title;$('decisionBody').innerHTML=body;$('decisionConfirm').textContent=label;dialog.returnValue='';
  return new Promise(resolve=>{dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'),{once:true});dialog.showModal();dialog.querySelector('[value="cancel"]').focus();});
}
async function confirmMeasurements(nextElements,calibrations,title,controlledOnly=false){
  const nextState={...state,calibrations},updates=new Map(nextElements.map(el=>[el.id,el]));
  const affected=state.elements.flatMap(el=>{
    const next=updates.get(el.id);if(!next||controlledOnly&&el.status!=='checked')return [];
    const before=quantity(el,state),after=quantity(next,nextState),beforeValue=before*el.price,afterValue=after*next.price;
    const physical=physicalMeasurementImpact(el,next,state,nextState);
    if(!physical&&Math.abs(before-after)<1e-9&&unitFor(el)===unitFor(next)&&Math.abs(beforeValue-afterValue)<1e-7)return [];
    return [{el,next,before,after,beforeValue,afterValue,physical}];
  });
  if(!affected.length)return true;
  const controlled=affected.filter(row=>row.el.status==='checked').length;
  const rows=affected.slice(0,12).map(row=>`<div class="measurement-impact"><strong>${e(row.el.name)}</strong>${row.physical?`<span>Quantité physique MEP : ${row.physical.before.mode==='estimate'?'Estimation':num(row.physical.before.quantity||0,6)+' '+e(row.physical.before.unit)} → ${row.physical.after.mode==='estimate'?'Estimation':num(row.physical.after.quantity||0,6)+' '+e(row.physical.after.unit)}</span>`:''}${boot.permissions.export?`<span>Base financière : ${num(row.before,6)} ${unitFor(row.el)} → ${num(row.after,6)} ${unitFor(row.next)}</span><span>${num(row.beforeValue,2)} € HT → ${num(row.afterValue,2)} € HT</span>`:''}</div>`).join('');
  return confirmAction(title,`<p>${affected.length} ouvrage(s) changent de quantité ou de valeur.${controlled?` <strong>${controlled} ouvrage(s) sont déjà contrôlés et resteront contrôlés après confirmation.</strong>`:''}</p>${rows}${affected.length>12?'<p>Et '+(affected.length-12)+' autre(s) ouvrage(s).</p>':''}<p>Le montant déjà facturé reste inchangé.</p>`,'Confirmer les nouvelles mesures');
}
function cancelAdjustment(){
  const id=adjustingId;geometry.stop();adjustingId=null;mode='select';selected=new Set(id?[id]:[]);render();
}
function startAdjustment(){
  if(!boot.permissions.edit||saving||selected.size!==1)return;
  const element=state.elements.find(el=>selected.has(el.id));if(!element)return;
  clearTimeout(toastTimer);$('toast').hidden=true;
  $('precisionAim').hidden=element.kind==='point';
  drawing.clear();adjustingId=element.id;mode='adjust';multi=false;geometry.start(element);render();
  if(viewer.zoom<=1.05){const xs=element.points.map(p=>p.x),ys=element.points.map(p=>p.y),w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys),pad=Math.max(30,Math.max(w,h)*.25);void viewer.focus({x:Math.min(...xs)-pad,y:Math.min(...ys)-pad,w:w+2*pad,h:h+2*pad}).then(updateZoom).catch(()=>{});}
}
const geometry=new GeometryEditor({overlay:$('planOverlay'),layer:$('adjustLayer'),root:$('adjustDock'),toolbar:$('adjustToolbar'),loupe:$('precisionLoupe'),
  getScale:()=>state.calibrations[scaleKey(state.currentDoc,state.currentPage)],onCancel:cancelAdjustment,onMessage:message=>{$('precisionHint').textContent=message;},
  onPreview:points=>{
    const element=state.elements.find(el=>el.id===adjustingId);if(!element)return;
    const decimals=unitFor(element)==='m³'?6:3;
    $('precisionMeasure').innerHTML=`<span>Avant <strong>${num(quantity(element,state),decimals)} ${unitFor(element)}</strong></span><span>Après <strong>${num(quantity({...element,points},state),decimals)} ${unitFor(element)}</strong></span>`;
  },
  onApply:async points=>{
    if(saving||!boot.permissions.edit)return;
    const element=state.elements.find(el=>el.id===adjustingId);if(!element)return;
    const next={...element,points};if(!await confirmMeasurements([next],state.calibrations,'Valider ce tracé ajusté ?',true))return;
    record('Tracé ajusté',`${element.reference} · ${num(quantity(element,state),6)} → ${num(quantity(next,state),6)} ${unitFor(element)}`,()=>{element.points=points;},'edit');
    const id=adjustingId;geometry.stop();adjustingId=null;mode='select';selected=new Set([id]);render();
  },
});
// Suspend only the handles. The original, prior edits and undo stack stay
// in GeometryEditor until the user validates the complete adjustment.
$('precisionAim').onclick=()=>{
  if(!geometry.active||geometry.drag||geometry.applying||geometry.kind==='point')return;
  const previous=variants[geometry.kind],index=geometry.index;
  drawing.points=geometry.points.map(p=>({...p}));
  geometry.stop();
  mode=geometry.kind;variants[mode]=mode==='area'?'polygon':'path';
  aim.enabled=true;
  aim.pick={index,returnPoint:(point,i)=>{
    if(point){
      geometry.remember();geometry.index=i;geometry.moveVertex(i,point);
      geometry.inserting=false;geometry.whole=false;
    }
    aim.pick=null;
    variants[geometry.kind]=previous;
    drawing.points=[];mode='adjust';
    geometry.active=true;geometry.root.hidden=false;geometry.toolbar.hidden=false;
    render();geometry.paint();
  }};
  render();
};
function openPreciseProgress(){
  if(selected.size!==1||saving)return;const el=state.elements.find(el=>selected.has(el.id));
  if(!el||el.status==='checked'||!canChangeStatus([el],'progress'))return;
  progressTargetId=el.id;const q=el.mep?plannedQuantity(el,state):quantity(el,state),percent=progressWeight(el)*100;
  $('progressPercent').value=String(percent);$('progressQuantity').value=String(percent===100?quantityInput(q).shown:Number((q*percent/100).toPrecision(12)));
  $('progressQuantity').max=String(quantityInput(q).max);$('progressQuantityField').hidden=!(q>0);
  $('progressQuantityLabel').textContent=`Quantité réalisée (${el.mep?mepUnit(el):unitFor(el)})`;
  $('progressHint').textContent=el.mep?.quantityMode==='estimate'?"Estimation manuelle : aucun métrage automatique n’est revendiqué. Renseignez un pourcentage ; le contrôle reste distinct.":`Référence : ${num(q,6)} ${el.mep?mepUnit(el):unitFor(el)}. 100 % signifie Terminé ; le contrôle reste une action distincte.`;
  $('progressDialog').showModal();$('progressPercent').focus();
}
$('progressPercent').addEventListener('input',()=>{const el=state.elements.find(el=>el.id===progressTargetId);if(el&&Number.isFinite(Number($('progressPercent').value))){const q=el.mep?plannedQuantity(el,state):quantity(el,state),percent=Number($('progressPercent').value);$('progressQuantity').value=String(percent===100?quantityInput(q).shown:Number((q*percent/100).toPrecision(12)));}});
$('progressQuantity').addEventListener('input',()=>{const el=state.elements.find(el=>el.id===progressTargetId),q=el?(el.mep?plannedQuantity(el,state):quantity(el,state)):0;if($('progressQuantity').value===''){$('progressPercent').value='';return;}if(q>0){const pct=quantityInput(q).percent($('progressQuantity').valueAsNumber);$('progressPercent').value=pct===null?'':String(pct);}});
$('progressForm').addEventListener('submit',async event=>{
  event.preventDefault();const el=state.elements.find(el=>el.id===progressTargetId),percent=Number($('progressPercent').value);
  if(!$('progressForm').reportValidity())return;
  if(await saveProgress(el,percent)){$('progressDialog').close();progressTargetId=null;}
});
async function saveProgress(el,percent){
  if(!el||el.status==='checked'||saving||unconfirmed||selected.size!==1||!selected.has(el.id)||!state.elements.includes(el)||
    !canChangeStatus([el],'progress')||!Number.isFinite(percent)||percent<0||percent>100)return false;
  if(percent===100&&isBlocking(el)){toast('Résolvez les points bloquants avant de terminer cet ouvrage.');return;}
  if(el.kind==='line'&&el[lineRangeKey(el)]?.length&&percent<100&&Math.abs(percent-progressWeight(el)*100)>1e-8&&!await confirmAction('Remplacer les portions repérées ?',"<p>Cette saisie efface les portions repérées. Une position estimée sera affichée depuis le début du tracé. Pour conserver leur emplacement, utilisez « Marquer une portion réalisée » ou « Corriger une portion réalisée ».</p>",'Remplacer par ce pourcentage'))return;
  const previousPercent=progressWeight(el)*100;
  if(state.elements.find(item=>item.id===el.id)!==el||saving||unconfirmed)return false;
  return record('Avancement précis renseigné',`${el.reference} · ${num(percent,3)} % réalisé`,()=>{
    el.status=percent===0?'todo':percent===100?'installed':'progress';
    el.progressPercent=el.status==='progress'?percent:null;
    if(el.kind==='line'&&(percent===100||percent===0||Math.abs(percent-previousPercent)>1e-8)){
      // A quantity has no precise position. Preserve existing positions on a no-op.
      el[lineRangeKey(el)]=percent===0?[]:percent===100?[[0,1]]:null;
    }
  })!==false;
}

function refreshAnnotations(){
  const width=$('planPaper').getBoundingClientRect().width;
  $('planPaper').classList.toggle('real-overview',Boolean(doc().real&&width<1600));
  if(Math.abs(width-annotationWidth)>.1){
    annotationWidth=width;renderElements($('elementsLayer'),state,state.currentDoc,state.currentPage,filter,selected,mep?.matches);
    if(editingTargetId)document.querySelector(`[data-element="${CSS.escape(editingTargetId)}"]`)?.classList.add('redraw-target');
  }
}
const viewer=new PdfViewer({canvas:$('pdfCanvas'),paper:$('planPaper'),viewport:$('planViewport'),overlay:$('planOverlay'),loading:$('planLoading'),onPageSize:()=>{},onViewChange:()=>{refreshAnnotations();drawing.paint();geometry.paint();mep?.paintPortion();layers?.render();updateZoom();},onError:error=>{$('planError').textContent=`Le plan n’a pas pu être affiché. ${error.message||''}`;$('planError').hidden=false;}});
installDuctScan({
  onAxes:(scan,items)=>magnet.addAI(scan,items,'ducts'),
  getState:()=>state, getPdf:()=>currentPdf, record, toast,
  isBusy:()=>!!(saving||unconfirmed||closing||pendingNote||pendingQuantity()||drawing.isDrawing()||geometry.active||mep?.placing||movingPin),
  calibrate:()=>{setView('plan');setTool('calibrate');},
  onAdded:()=>{
    filter='all';preferList=false;selected.clear();multi=false;
    mep.resetFilters();setView('plan');render();
  }
});
layers=attachMepLayers({getState:()=>state,getViewer:()=>viewer,toast,isBusy:()=>saving||unconfirmed||drawing.isDrawing()||geometry.active||Boolean(mep?.placing)});
aim=new TouchAim({viewer,drawing,toast,confirmAction,getPortion:()=>mep?.aimPortion,
  initialSquare:rightAngles,onCancel:()=>setTool('select'),onVariant:changeVariant,
  onAlign:value=>{
    rightAngles=value==='square';
    void request('drawingPreference',{value:rightAngles?'right_angles':'free'}).catch(()=>toast('Réglage conservé pour cet écran uniquement.'));
  }
});
drawing.aim=aim;
const magnet=drawing.magnet=new Magnet({viewer,drawing,toast,
  getWorks:()=>currentElements(state,state.currentDoc,state.currentPage,filter)
    .filter(el=>el.id!==adjustingId&&el.id!==editingTargetId&&(!mep?.matches||mep.matches(el)))
});

attachPlanNavigation({viewport:$('planViewport'),overlay:$('planOverlay'),viewer,getMode:()=>mode,getTerrain:()=>true,onChange:updateZoom});

function updateSimplePrice(){
  const data=dimensionForm.element();
  $('simplePriceHint').textContent=`Prix unitaire : ${money(Number($('elementPrice').value)||0)} par ${unitFor(data)==='u'?'unité':unitFor(data)}. Modifiable dans « Dimensions et prix ».`;
}
function fillWorkList(){
  const normalize=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const search=normalize($('workSearch').value.trim());
  const available=currentElements(state,state.currentDoc,state.currentPage,filter).filter(el=>(!mep||mep.matches(el))&&(!workCandidates||workCandidates.includes(el.id)));
  const matches=available.filter(el=>normalize(`${el.name} ${el.reference} ${lotFor(el.lotId).company} ${el.room||''}`).includes(search));
  $('worksList').innerHTML=workRows(matches,state);$('worksEmpty').hidden=matches.length>0;fillIcons();
}
function openWorks(ids=null){
  workCandidates=ids;$('workSearch').value='';
  $('worksTitle').textContent=ids?'Plusieurs ouvrages ici':'Retrouver un ouvrage';
  $('worksHelp').textContent=ids?'Choisissez l’ouvrage à mettre à jour. Aucun état n’a été modifié.':'Ouvrages de la page et du lot affichés. Vous pouvez chercher par nom, repère ou entreprise.';
  fillWorkList();$('worksDialog').showModal();
}
$('workSearch').addEventListener('input',fillWorkList);
$('terrainLotSelect').addEventListener('change',event=>{filter=event.target.value;selected.clear();render();});

async function openDocument(loaded=null){
  const id=++loadId;$('planError').hidden=true;$('planLoading').hidden=false;
  try{
    let pdf=loaded;
    if(!pdf){
      const source=doc().source;
      if(!source)throw new Error('Le PDF n’est plus disponible dans ce navigateur. Réimportez-le avec le bouton « Importer un PDF ».');
      pdf=await loadPdf(source);
    }
    if(id!==loadId){await pdf.loadingTask.destroy();return;}
    const previous=currentPdf;currentPdf=pdf;
    doc().pages=pdf.numPages;state.currentPage=Math.min(state.currentPage,pdf.numPages);
    await viewer.setDocument(pdf,state.currentPage);
    if(id===loadId)magnet.prepare();
    if(doc().viewRegion)await viewer.focus(doc().viewRegion);
    if(previous&&previous!==pdf)await previous.loadingTask.destroy();
    if(id!==loadId)return;
    updateZoom();
    // A work can be edited in the list while a large PDF is still being decoded.
    if(pendingQuantity()||document.activeElement?.id==='doneQty')renderDocumentControls();
    else render();
    return true;
  }catch(error){
    if(id!==loadId)return;
    $('planLoading').hidden=true;$('planError').innerHTML=`<strong>Impossible d’ouvrir ce PDF</strong><p>${e(error.message||'Essayez un autre document PDF.')}</p><button class="button secondary" data-retry-pdf>Réessayer</button>`;$('planError').hidden=false;
    return false;
  }
}
async function setPage(page){
  preferList=true;
  state.currentPage=Math.max(1,Math.min(doc().pages,page));selected.clear();drawing.clear();mode='select';editingTargetId=null;editingMetaId=null;persist();render();
  $('planError').hidden=true;await viewer.setPage(state.currentPage);magnet.prepare();updateZoom();
}
async function changeVariant(value){
  if(variants[mode]===value)return;
  if(drawing.points.length&&!await confirmAction('Changer de type de tracé ?','<p>Les points placés seront retirés. Annuler permet de continuer le tracé actuel.</p>','Changer et retirer les points'))return;
  variants[mode]=value;drawing.clear();render();
}
function updateZoom(){$('zoomValue').textContent=`${Math.round(viewer.zoom*100)} %`;}
document.addEventListener('click',async event=>{
  const button=event.target.closest('button');
  if(!button)return;
  if(button.matches('#layersShortcut,#menuMultiButton')&&document.body.classList.contains('show-round'))switchDisplay(false);
  if(mep?.handleClick(button)){if(button.closest('#planMenuDialog'))$('planMenuDialog').close();if(button.hasAttribute('data-mep-project')||button.hasAttribute('data-mep-actions'))button.closest('dialog')?.close();return;}
  if(button.hasAttribute('data-mep-unscaled')){traceWithoutScale();return;}
  if(button.hasAttribute('data-open-add')){setView('plan');$('addWorkDialog').showModal();return;}
  if(button.hasAttribute('data-open-menu')){$('planMenuDialog').showModal();return;}
  if(button.hasAttribute('data-all-trades')){filter='all';$('mepResetFilters').click();return;}
  if(button.dataset.addKind){$('addWorkDialog').close();multi=false;variants.line='path';variants.area='polygon';setTool(button.dataset.addKind);return;}
  if(button.closest('#planMenuDialog')&&!button.hasAttribute('data-close-dialog'))$('planMenuDialog').close();
  if(button.dataset.proxy){$(button.dataset.proxy).click();return;}
  if(button.hasAttribute('data-open-works')){openWorks();return;}
  if(button.dataset.pickElement){
    preferList=button.closest('#roundRows')?true:preferList;
    $('worksDialog').close();selectElement(button.dataset.pickElement);
    $('terrainSelectionTitle')?.focus({preventScroll:true});
    const el=state.elements.find(el=>el.id===button.dataset.pickElement);
    if(el){
      const xs=el.points.map(p=>p.x),ys=el.points.map(p=>p.y),w=Math.max(...xs)-Math.min(...xs),h=Math.max(...ys)-Math.min(...ys),pad=Math.max(12,Math.max(w,h)*.2);
      await viewer.focus({x:Math.min(...xs)-pad,y:Math.min(...ys)-pad,w:w+2*pad,h:h+2*pad});updateZoom();
    }
    return;
  }
  if(button.hasAttribute('data-open-details')||button.hasAttribute('data-open-work-title')){renderInspector($('detailsContent'),state,state.currentDoc,state.currentPage,selected);applyWorkPermissions();$('detailsDialog').showModal();return;}
  if(button.dataset.status){
    if(await changeStatus(button.dataset.status,Boolean(button.closest('#detailsDialog')))){
      if(button.closest('#detailsDialog'))$('detailsDialog').close();
      ($('inspector').querySelector(`[data-status="${button.dataset.status}"]`)||$('inspector').querySelector('[data-open-details]'))?.focus({preventScroll:true});
    }
    return;
  }
  if(button.closest('#detailsDialog')&&!button.hasAttribute('data-close-dialog'))$('detailsDialog').close();
  if(button.dataset.view){setView(button.dataset.view);return;}
  if(button.dataset.filter){filter=button.dataset.filter;selected.clear();render();return;}
  if(button.dataset.tool){setView('plan');if(button.dataset.lineVariant)variants.line=button.dataset.lineVariant;setTool(button.dataset.tool);return;}
  if(button.dataset.angle){rightAngles=button.dataset.angle==='right_angles';magnet.release();drawing.hover=null;render();void request('drawingPreference',{value:button.dataset.angle}).catch(()=>toast('Réglage conservé pour cet écran uniquement.'));return;}
  if(button.dataset.variant){await changeVariant(button.dataset.variant);return;}
  if(button.id==='activateAim'){magnet.release();aim.enabled=true;drawing.hover=null;updateMode();return;}
  if(button.hasAttribute('data-adjust-element')){startAdjustment();return;}
  if(button.hasAttribute('data-precise-progress')){openPreciseProgress();return;}
  if(button.hasAttribute('data-undo')){await undo();return;}
  if(button.hasAttribute('data-clear-selection')){clearSelection();return;}
  if(button.hasAttribute('data-edit-element')){editSelected();return;}
  if(button.hasAttribute('data-edit-dimensions')){editSelected();$('advancedElementOptions').open=true;$('dimensionFields').scrollIntoView({block:'nearest'});(pendingGeometry?.kind==='area'?$('dimensionThickness'):$('dimensionWidth')).focus();return;}
  if(button.hasAttribute('data-redraw-element')){redrawSelected();return;}
  if(button.hasAttribute('data-delete-element')){deleteSelected();return;}
  if(button.hasAttribute('data-finish')){drawing.finish();return;}
  if(button.hasAttribute('data-cancel-drawing')){
    if(movingPin&&pendingGeometry){
      movingPin=false;drawing.points=pendingGeometry.points.slice();drawing.paint();updateMode();$('elementDialog').showModal();
    }else setTool('select');
    return;
  }
  if(button.hasAttribute('data-close-dialog')){button.closest('dialog').close();return;}
  if(button.hasAttribute('data-retry-pdf')){await openDocument();return;}
});
$('planOverlay').addEventListener('click',event=>{
  if(aim.active)return;
  if(mep?.handlePlanClick(event))return;
  const marker=event.target.closest('[data-mep-blocker]');if(marker){void mep.openMarker(marker.dataset.mepBlocker,marker.dataset.mepWork);return;}
  if(geometry.active){geometry.click(event);return;}
  if(mode!=='select'){drawing.click(event);return;}
  {
    const matrix=$('planOverlay').getScreenCTM();if(!matrix)return;
    const toScreen=p=>({x:matrix.a*p.x+matrix.c*p.y+matrix.e,y:matrix.b*p.x+matrix.d*p.y+matrix.f});
    const pixelsPerUnit=Math.hypot(matrix.a,matrix.b);
    const candidates=nearbyElements(currentElements(state,state.currentDoc,state.currentPage,filter).filter(el=>!mep||mep.matches(el)),{x:event.clientX,y:event.clientY},toScreen,{widthFor:el=>lineWidth(el,state,1/pixelsPerUnit).width*pixelsPerUnit});
    if(candidates.length>1)openWorks(candidates.map(hit=>hit.element.id));
    else if(candidates.length===1)selectElement(candidates[0].element.id);
    else if(!multi)clearSelection();
    return;
  }
});
$('planOverlay').addEventListener('keydown',event=>{
  if(mode==='select'&&(event.key==='Enter'||event.key===' ')){
    const marker=event.target.closest('[data-mep-blocker]');if(marker){event.preventDefault();event.stopPropagation();void mep.openMarker(marker.dataset.mepBlocker,marker.dataset.mepWork);return;}
    const target=event.target.closest('[data-element]');if(target){event.preventDefault();event.stopPropagation();selectElement(target.dataset.element,event.shiftKey);}
  }
});
$('multiButton').addEventListener('click',()=>{multi=!multi;mode='select';drawing.clear();render();toast(multi?'Sélectionnez plusieurs ouvrages sur le plan.':'Sélection simple activée.');});
$('documentSelect').addEventListener('change',async event=>{state.currentDoc=event.target.value;state.currentPage=1;selected.clear();drawing.clear();mode='select';filter='all';persist();render();await openDocument();});
$('pageSelect').addEventListener('change',event=>setPage(Number(event.target.value)));
$('trackingView').addEventListener('change',event=>{
  if(event.target.id==='trackingPage'){setPage(Number(event.target.value));return;}
  const lotId=event.target.dataset.billed;if(!lotId||!boot.permissions.export||!boot.permissions.edit||saving)return;
  const value=Number(event.target.value);if(!Number.isFinite(value)||value<0||value>1e9){toast('Saisissez un montant positif valide.');render();return;}
  const key=billedKey(state.currentDoc,state.currentPage,lotId),previous=state.billed[key]||0;
  if(roundMoney(value)===previous)return;
  record('Montant déjà facturé mis à jour',`${lotFor(lotId).company} · ${pageLabel()} · ${money(previous)} → ${money(value)}`,()=>{state.billed[key]=roundMoney(value);},'wallet');
});
document.addEventListener('focusout',event=>{
  if(event.target.id!=='elementNote'||selected.size!==1||!canChangeStatus(state.elements.filter(el=>selected.has(el.id)),'progress'))return;
  const el=state.elements.find(el=>selected.has(el.id));const value=event.target.value.trim();
  if(el&&el.note!==value){pendingNote={id:el.id,value};setTimeout(flushPendingNote,0);}
});
$('zoomIn').addEventListener('click',async()=>{await viewer.changeZoom(.5);updateZoom();});
$('zoomOut').addEventListener('click',async()=>{await viewer.changeZoom(-.5);updateZoom();});
$('fitButton').addEventListener('click',async()=>{await viewer.fit();updateZoom();});
$('focusBuilding').addEventListener('click',async()=>{await viewer.focus(doc().viewRegion);updateZoom();});
$('focusDetail').addEventListener('click',async()=>{await viewer.focus(doc().detailRegion);updateZoom();});
$('removeLastPoint').addEventListener('click',()=>drawing.removeLast());
$('elementLot').addEventListener('change',()=>{if(!editingMetaId)$('elementPrice').value=lotFor($('elementLot').value).price;updateSimplePrice();});
$('elementForm').addEventListener('input',updateSimplePrice);$('elementForm').addEventListener('change',updateSimplePrice);
$('shapeOptions').addEventListener('change',event=>{if(event.target.id==='rightAngles'){rightAngles=event.target.checked;drawing.hover=null;drawing.paint();}});
$('exportButton').addEventListener('click',async()=>{
  const button=$('exportButton');button.disabled=true;
  try{if(!boot.permissions.export)throw Error('Export non autorisé');const {exportWorkbook}=await import('./export.js');const result=await exportWorkbook(state);toast(`Excel téléchargé : ${result.elements} ouvrages, sur toutes les pages de ce PDF.`);}catch(error){toast(`Export impossible : ${error.message}`);}finally{button.disabled=false;}
});
$('helpButton').addEventListener('click',()=>$('helpDialog').showModal());
document.querySelector('.brand').addEventListener('click',event=>{event.preventDefault();setView('plan');});
$('realDistance').addEventListener('input',event=>event.target.setCustomValidity(''));
$('calibrationForm').addEventListener('submit',async event=>{
  event.preventDefault();if(!boot.permissions.edit||saving)return;const meters=Number($('realDistance').value.trim().replace(',','.'));
  if(!calibrationPoints||!Number.isFinite(meters)||meters<.01||meters>10000){$('realDistance').setCustomValidity('Indiquez une distance de 0,01 à 10 000 m.');$('realDistance').reportValidity();return;}
  const [a,b]=calibrationPoints,distance=Math.hypot(a.x-b.x,a.y-b.y);if(distance<1){toast('Les deux points sont trop proches.');return;}
  const nextCalibrations={...state.calibrations,[scaleKey(state.currentDoc,state.currentPage)]:meters/distance};
  if(!await confirmMeasurements(state.elements,nextCalibrations,'Modifier l’échelle de cette page ?'))return;
  const nextTool=pendingTool;
  record('Échelle du plan définie',`${doc().name} · ${pageLabel()} · distance de référence ${num(meters,2)} m`,()=>{state.calibrations[scaleKey(state.currentDoc,state.currentPage)]=meters/distance;},'ruler');
  $('calibrationDialog').dataset.completed='true';$('calibrationDialog').close();pendingTool=null;drawing.clear();mode=nextTool||'select';render();
});
$('elementForm').addEventListener('submit',async event=>{
  event.preventDefault();if(!pendingGeometry||!boot.permissions.edit||saving)return;
  const invalid=$('elementForm').querySelector(':invalid');
  if(invalid){invalid.closest('details')?.setAttribute('open','');$('elementForm').reportValidity();return;}
  const dimensionData=dimensionForm.read();if(!dimensionData)return;
  let mepData;try{mepData=mep.readElement(pendingGeometry.kind);}catch(error){toast(error.message);return;}
  const name=$('elementName').value.trim(),price=Number($('elementPrice').value);
  if(pendingGeometry.kind!=='point'&&!state.calibrations[scaleKey(state.currentDoc,state.currentPage)]&&(!mepData.mep||!['manual','estimate'].includes(mepData.mep.quantityMode)||price!==0)){toast('Sans échelle, choisissez un quantitatif prévu ou une estimation MEP, avec prix à zéro. Définissez l’échelle avant de valoriser financièrement ce tracé.');return;}
  if(!name){$('elementName').value='';$('elementName').reportValidity();return;}
  if(!Number.isFinite(price)||price<0||price>1e6)return;
  const geometry=pendingGeometry,lot=lotFor($('elementLot').value),id=editingMetaId||crypto.randomUUID();
  const prefix={point:'ELE',line:'CVC',area:'PEI'}[geometry.kind];
  const references=new Set(state.elements.filter(el=>el.docId===state.currentDoc&&el.page===state.currentPage).map(el=>el.reference));
  let next=1;while(references.has(`${prefix}-${String(next).padStart(3,'0')}`))next++;
  const element={id,docId:state.currentDoc,page:state.currentPage,lotId:lot.id,kind:geometry.kind,points:geometry.points,name,price,reference:`${prefix}-${String(next).padStart(3,'0')}`,status:'todo',note:'',room:'',dimensions:dimensionData.dimensions,priceBasis:dimensionData.priceBasis,...mepData};
  if(editingMetaId){
    const current=state.elements.find(el=>el.id===editingMetaId);
    if(current?.kind==='line'&&Boolean(current.mep)!==Boolean(mepData.mep)){
      const oldKey=lineRangeKey(current),ranges=current[oldKey];
      if(mepData.mep&&ranges?.length>100){toast('Ce tracé comporte plus de 100 portions. Regroupez-les avant de l’associer à un réseau.');return;}
      if(ranges!=null){mepData[oldKey]=null;mepData[lineRangeKey(mepData)]=ranges;}
    }
    if(current&&!mepData.mep&&(current.blockers||[]).length){toast('Conservez le réseau technique tant que cet ouvrage possède des points bloquants, y compris clos.');return;}
    if(current&&!await confirmMeasurements([{...current,price,lotId:lot.id,dimensions:dimensionData.dimensions,priceBasis:dimensionData.priceBasis,...mepData}],state.calibrations,'Modifier les mesures de cet ouvrage ?',true))return;
    if(current)record('Ouvrage modifié',`${current.reference} · ${name}`,()=>Object.assign(current,{name,price,lotId:lot.id,dimensions:dimensionData.dimensions,priceBasis:dimensionData.priceBasis,...mepData}),'edit');
  }else record('Un ouvrage a été ajouté au plan',`${name} · ${num(quantity(element,state),2)} ${unitFor(element)} · ${pageLabel()}`,()=>state.elements.push(element),'pin');
  $('elementDialog').dataset.completed='true';$('elementDialog').close();drawing.clear();allowUnscaled=false;pendingGeometry=null;editingMetaId=null;mode='select';filter=lot.id;selected=new Set([id]);render();
});
for(const dialog of document.querySelectorAll('dialog')){
  dialog.addEventListener('close',()=>{
    if(dialog.dataset.completed){delete dialog.dataset.completed;return;}
    if(aim.active&&(dialog.id==='elementDialog'||dialog.id==='calibrationDialog')){
      pendingGeometry=null;calibrationPoints=null;aim.paint();return;
    }
    if(dialog.id==='elementDialog'||dialog.id==='calibrationDialog'){drawing.clear();pendingGeometry=null;editingMetaId=null;calibrationPoints=null;pendingTool=null;editingTargetId=null;mode='select';render();}
  });
}
document.addEventListener('keydown',event=>{
  if(event.target.matches('input,textarea,select')||document.querySelector('dialog[open]'))return;
  if(event.key==='Enter'&&event.target.closest('button'))return;
  if(aim.active){aim.key(event);return;}
  if(event.key==='Enter'&&magnet.manual&&magnet.hit){event.preventDefault();drawing.commit(magnet.hit.point);return;}
  if(mep?.placing){if(event.key==='Escape'){event.preventDefault();mep.cancelGesture();}return;}
  if(geometry.active){if(event.key==='Escape'){event.preventDefault();cancelAdjustment();}else if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();geometry.root.querySelector('[data-precision-undo]').click();}return;}
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();if(drawing.isDrawing()&&drawing.points.length)drawing.removeLast();else undo();}
  if(event.key==='Escape'&&movingPin){$('drawingMessage').querySelector('[data-cancel-drawing]').click();return;}
  if(event.key==='Escape'){selected.clear();drawing.clear();editingTargetId=null;mode='select';render();}
  if((event.key==='Backspace'||event.key==='Delete')&&drawing.isDrawing()&&drawing.points.length){event.preventDefault();drawing.removeLast();}
  if(event.key==='Enter'&&drawing.canFinish()){event.preventDefault();drawing.finish();}
});
function editSelected(){
  if(!boot.permissions.edit||saving)return;
  if(selected.size!==1)return;const el=state.elements.find(el=>selected.has(el.id));if(!el)return;
  $('movePin').hidden=true;$('elementDialog').classList.remove('place-pin');
  $('workNameLabel').textContent='Nom de l’ouvrage';
  editingMetaId=el.id;pendingGeometry={kind:el.kind,points:el.points,lotId:el.lotId};
  $('elementDialogEyebrow').textContent=el.reference;$('newElementTitle').textContent='Modifier l’ouvrage';$('elementSubmit').textContent='Enregistrer';
  $('elementName').value=el.name;$('elementPrice').value=el.price;
  $('elementLot').innerHTML=LOTS.map(lot=>`<option value="${e(lot.id)}" ${el.lotId===lot.id?'selected':''}>${e(lot.company)} · ${e(lot.name)}</option>`).join('');
  const unscaled=el.kind!=='point'&&!state.calibrations[scaleKey(el.docId,el.page)];
  $('newElementInfo').textContent=unscaled?(el.mep?.quantityMode==='manual'?`Tracé sans échelle · prévu MEP : ${num(plannedQuantity(el,state),3)} ${mepUnit(el)} (quantitatif renseigné)`:el.mep?.quantityMode==='estimate'?'Tracé sans échelle · avancement par estimation manuelle':'Tracé sans échelle · définissez l’échelle pour obtenir un métrage.'):`Mesure du tracé : ${num(geometricQuantity(el,state),2)} ${unitFor(el.kind)}`;dimensionForm.setElement(el);mep.setElement(el);$('elementDialog').showModal();
  $('advancedElementOptions').open=false;updateSimplePrice();
}
function redrawSelected(){
  if(!boot.permissions.edit||saving)return;
  if(selected.size!==1)return;const el=state.elements.find(el=>selected.has(el.id));if(!el)return;
  if(el.kind==='line')variants.line=el.points.length>2?'path':'segment';
  setTool(el.kind);editingTargetId=el.id;filter='all';render();toast('Redessinez l’ouvrage. Son ancien tracé sera remplacé à la validation.');
}
function deleteSelected(){
  if(!boot.permissions.delete||saving)return;
  const ids=new Set(selected);if(!ids.size)return;
  const problem=mepTransitionProblem(state,{elements:state.elements.filter(el=>!ids.has(el.id))});if(problem){toast(problem);return;}
  record(`${ids.size} ouvrage${ids.size>1?'s':''} retiré${ids.size>1?'s':''}`,`${pageLabel()} · suppression annulable`,()=>{state.elements=state.elements.filter(el=>!ids.has(el.id));selected.clear();},'trash');
}
$('terrainLotSelect').innerHTML='<option value="all">Tous les lots</option>'+LOTS.map(lot=>`<option value="${e(lot.id)}">${e(lot.company)} · ${e(lot.name)}</option>`).join('');
mep=createMepUI({locateWork:async el=>{if(saving||unconfirmed||el.docId!==state.currentDoc)return;filter='all';setView('plan');await setPage(el.page);selectElement(el.id);},getState:()=>state,getSelected:()=>selected,getDoc:doc,record,toast,render,setView,isBusy:()=>saving||unconfirmed,clearSelection:()=>{selected.clear();},beginPositioning:()=>{mode='mep-blocker';document.body.classList.add('is-mep-positioning');setView('plan');render();},endPositioning:()=>{mode='select';document.body.classList.remove('is-mep-positioning');render();},beginPortion:()=>{mode='mep-portion';document.body.classList.add('is-mep-positioning','is-mep-portion');setView('plan');render();},endPortion:()=>{mode='select';document.body.classList.remove('is-mep-positioning','is-mep-portion');render();}});
// The menu keeps sync details available. Always expose pending and offline states.
const sync=$('savedState');
function syncLabel(){
  const text=sync.textContent;
  sync.parentNode.classList.toggle('quiet-sync',/synchronisé/i.test(text)&&!/(attente|hors ligne|erreur|indisponible|non synchronisé)/i.test(text));
  $('syncDetail').textContent=text;
}
new MutationObserver(syncLabel).observe(sync,{childList:true,subtree:true,characterData:true});
fillIcons();render();$('savedState').textContent=boot.syncText;syncLabel();if(!LOTS.length&&boot.permissions.edit)storageWarning('Ajoutez une entreprise au chantier pour pouvoir affecter vos ouvrages.');request('ready',{}).catch(()=>{});openDocument().then(loaded=>{if(loaded&&boot.initialMepAction)void mep.openActionTarget(boot.initialMepAction);});

// Disable mutation shortcuts while waiting for the durable host acknowledgement.
function isNoteStatusActivation(event){
  const button=event.target.closest?.('button[data-status]');
  return saving&&noteSave&&!changingStatus&&button&&!button.disabled&&
    (event.type==='click'||event.type==='keydown'&&['Enter',' '].includes(event.key));
}
for(const type of ['click','submit','change','keydown'])document.addEventListener(type,event=>{
  if(event.target.closest?.('#leavePlan'))return;
  if(saving&&!isNoteStatusActivation(event)||unconfirmed||closing){event.preventDefault();event.stopImmediatePropagation();}
},true);

function keepQuantity(event){
  if(!pendingQuantity()||document.querySelector('dialog[open]')||event.target.closest?.('#quickWork,#leavePlan'))return;
  if(event.type==='keydown'&&!['Escape','Delete','Backspace'].includes(event.key)&&!event.ctrlKey&&!event.metaKey)return;
  if(event.type==='click'&&!event.target.closest?.('button,select,#planOverlay'))return;
  event.preventDefault();event.stopImmediatePropagation();
  if(event.target.id==='pageSelect')event.target.value=String(state.currentPage);
  if(event.target.id==='terrainLotSelect')event.target.value=filter;
  $('quantityStatus').textContent='Enregistrez ou annulez cette saisie.';
  $('quickWork').scrollIntoView({block:'nearest'});
}
for(const type of ['click','change','keydown'])document.addEventListener(type,keepQuantity,true);
