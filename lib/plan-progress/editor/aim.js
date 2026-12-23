import {closedShape,isLoop,linkEnds} from './magnet-tools.js';
import {AimCamera} from './aim-camera.js';
import {aimPreview,exactAim,snapAim} from './aim-geometry.js';
import {distance,geometryProblem,orientedRectangle} from './geometry.js';
import {num,shapeQuantity} from './model.js';

const $=id=>document.getElementById(id);
const fmt=(n,unit='m')=>n==null?'—':num(n,3)+' '+unit;
const variants={
  line:[['path','Cheminement'],['segment','Segment']],
  area:[['polygon','Contour'],['rectangle','Rectangle'],['rotated','Rect. orienté']],
};
const fixed={segment:2,rectangle:2,rotated:3,calibrate:2,'mep-portion':2};
const same=(a,b)=>a&&b&&distance(a,b)<1e-7;

// Some WebViews drop a synthetic click right after a fast pan. Handle only
// an unambiguous single-finger tap that starts and ends on the same button.
// Prevent the matching browser click. Keyboard and mouse still use click.
function bindTouchButtons(root){
  let pending=null;
  root.addEventListener('touchstart',event=>{
    pending=null;
    const button=event.target.closest('button');
    if(!button||button.disabled||event.touches.length!==1)return;
    const {identifier,clientX,clientY}=event.touches[0];
    pending={button,identifier,clientX,clientY,moved:false};
  },{passive:true});
  const moved=t=>t.identifier!==pending.identifier||Math.hypot(t.clientX-pending.clientX,t.clientY-pending.clientY)>10;
  root.addEventListener('touchmove',event=>{
    if(pending&&(event.touches.length!==1||moved(event.touches[0])))pending.moved=true;
  },{passive:true});
  root.addEventListener('touchcancel',()=>{pending=null;},{passive:true});
  root.addEventListener('touchend',event=>{
    if(!pending||!event.cancelable)return;
    event.preventDefault();
    const t=event.changedTouches[0],{button}=pending;
    const accept=!pending.moved&&!event.touches.length&&t&&!moved(t)&&
      !button.disabled&&button.contains(document.elementFromPoint(t.clientX,t.clientY));
    pending=null;
    if(accept)button.click();
  },{passive:false});
}

// A single tentative target lives in plan coordinates. Pointer motion can only
// change that target. The two buttons separately accept a vertex and a shape.
export class TouchAim {
  constructor({viewer,drawing,toast,confirmAction,getPortion,initialSquare,onCancel,onVariant,onAlign}){
    Object.assign(this,{viewer,drawing,toast,confirmAction,getPortion,onCancel,onVariant,onAlign});
    this.enabled=navigator.maxTouchPoints>0||matchMedia('(pointer:coarse)').matches;
    this.camera=new AimCamera({viewer,overlay:drawing.overlay,viewport:viewer.viewport,onMove:p=>this.move(p)});
    bindTouchButtons($('aimDock'));
    $('aimAlign').value=initialSquare?'square':'auto';
    $('aimAlign').onchange=()=>{
      const value=$('aimAlign').value;this.onAlign(value);this.magnet.release();this.move(this.target);
    };
    $('aimVariant').onchange=async e=>{
      const next=e.target.value;e.target.value=this.variant;
      await this.onVariant(next);
    };
    $('aimEdit').onchange=e=>this.edit(e.target.value===''?-1:Number(e.target.value));
    $('aimPlace').onclick=()=>this.place();
    $('aimFinish').onclick=()=>this.finish(false);
    $('aimUndo').onclick=()=>this.undo();
    $('aimCancel').onclick=()=>this.cancel();
    $('aimFine').onclick=()=>this.fine($('aimNudges').hidden);
    for(const button of document.querySelectorAll('[data-aim-nudge]')){
      button.onclick=()=>this.nudge(...button.dataset.aimNudge.split(',').map(Number));
    }
    $('aimLength').onclick=()=>this.openLength();
    $('aimLengthForm').onsubmit=event=>{event.preventDefault();this.length();};
  }
  get magnet(){return this.drawing.magnet;}
  get points(){return this.portion?this.portion.points():this.drawing.points;}
  get scale(){return this.drawing.getScale();}
  get full(){return this.points.length>=this.limit&&this.index<0;}
  get bounds(){const b=this.drawing.overlay.viewBox.baseVal;return {width:b.width,height:b.height};}
  get before(){return this.index<0?this.points:this.points.slice(0,this.index);}
  get px(){return 1000/Math.max(1,this.drawing.overlay.getBoundingClientRect().width);}
  sync(mode,variant,pending){
    const wants=this.enabled&&['line','area','calibrate','mep-portion'].includes(mode);
    const portion=mode==='mep-portion'?this.getPortion():null;
    const active=!!(wants&&(mode!=='mep-portion'||portion));
    if(active===this.active&&(!active||(this.mode===mode&&this.variant===variant&&this.portion===portion))){
      if(active){if(this.index>=this.points.length)this.index=-1;this.paint();}
      return;
    }
    this.magnet?.release();
    this.active=active;
    document.body.classList.toggle('aiming',active);
    for(const id of ['aimHead','aimDock','aimPointCount'])$(id).hidden=!active;
    if(!active){
      this.camera.stop();this.portion=null;this.target=null;
      $('draftLayer').replaceChildren();return;
    }
    this.mode=mode;this.variant=variant;this.portion=portion;
    this.index=this.pick?.index??-1;this.guide='';this.limit=fixed[variant||mode]||Infinity;
    this.minimum=this.limit===Infinity?(mode==='line'?2:3):this.limit;
    $('aimUndo').hidden=$('aimFinish').hidden=!!this.pick;
    $('aimCancel').setAttribute('aria-label',this.pick?'Revenir aux ajustements':'Annuler le tracé');
    const list=this.pick?null:variants[mode];
    $('aimVariant').hidden=!list;
    $('aimTitle').hidden=!!list||pending;
    $('aimTitle').textContent=this.pick?'Replacer un point':portion?$('mepPortionTitle').textContent.split(' · ')[0]:'Étalonnage';
    if(list)$('aimVariant').replaceChildren(...list.map(([value,label])=>new Option(label,value,false,value===variant)));
    $('aimSkip').hidden=mode!=='calibrate'||!pending;
    $('aimAlign').hidden=!!portion||variant==='rectangle';
    $('aimStep').replaceChildren(...[1,5,10].map(v=>new Option(v+(this.scale?' cm':' px'),v)));
    const nudges=document.querySelectorAll('[data-aim-nudge]');
    for(const b of nudges)b.hidden=!!portion&&!!this.scale&&b.dataset.aimNudge.startsWith('0,');
    nudges[0].setAttribute('aria-label',portion?'Reculer sur la gaine':'À gauche');
    nudges[3].setAttribute('aria-label',portion?'Avancer sur la gaine':'À droite');
    this.fine(false);
    this.camera.start();
    this.target=portion?portion.start():this.points.at(this.index)||this.camera.current();
    this.paint();
  }
  fine(show){
    $('aimNudges').hidden=!show;
    $('aimFine').setAttribute('aria-expanded',String(show));
  }
  edit(index){
    this.magnet.release();
    this.index=index;
    this.target=this.points.at(index)||this.target;
    this.guide='';this.paint();
  }
  move(p,manual=false){
    if(!this.active)return;
    const previous=this.before;
    this.guide='';
    if(this.full){this.target=p;this.camera.paint(p,this.measure.shape);return;}
    if(this.portion)this.target=this.portion.project(p);
    else if(this.variant==='rotated'&&previous.length===2){
      const project=q=>orientedRectangle([...previous,q])[2];
      const selected=manual?null:this.magnet.resolve(p,previous,this.px,project);
      const q=project(selected||p);
      if(!this.inside(q))return;
      this.target=q;this.guide='90°';
    }else{
      const align=this.variant==='rectangle'?'off':$('aimAlign').value;
      const project=q=>snapAim(previous,q,align,6*this.px,this.bounds);
      const hit=this.magnet.resolve(p,previous,this.px,align==='square'?q=>project(q).point:null);
      const snap=hit?{point:hit,guide:''}:project(p);
      this.target=this.magnet.guide(snap.point,previous,this.px,align==='auto'&&!snap.guide);
      this.guide=snap.guide;
    }
    this.paint();
  }
  nudge(dx,dy){
    if(this.full)return;
    const delta=Number($('aimStep').value);
    const units=this.scale?delta/100/this.scale:delta*this.px;
    const p={x:this.target.x+dx*units,y:this.target.y+dy*units};
    // An oriented rectangle can only grow along the normal of its first side.
    if(this.variant==='rotated'&&this.before.length===2){
      const [a,b]=this.before,len=distance(a,b);
      const ux=-(b.y-a.y)/len,uy=(b.x-a.x)/len;
      const sign=Math.sign(dx*ux+dy*uy);
      if(!sign){this.toast('Utilisez les flèches perpendiculaires au premier côté.');return;}
      p.x=this.target.x+sign*units*ux;p.y=this.target.y+sign*units*uy;
    }
    if(this.portion&&this.scale){
      const next=this.portion.step(this.target,dx*delta/100);
      if(!next){this.toast('Limite du cheminement atteinte.');return;}
      this.target=next;
    }else if(this.portion||this.variant==='rotated'&&this.before.length===2){
      this.magnet.release();this.move(p,true);return;
    }else{
      if(!this.inside(p)){this.toast('Limite du plan atteinte.');return;}
      this.target=p;
    }
    this.magnet.release();this.guide='';this.paint();
  }
  inside(p){const b=this.bounds;return p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=b.width&&p.y>=0&&p.y<=b.height;}
  openLength(){
    if($('aimLength').disabled)return;
    $('aimMeters').value=this.measure.segment?String(+this.measure.segment.toFixed(5)).replace('.',','):'';
    const defaultDirection=same(this.before.at(-1),this.target);
    $('aimDirection').textContent=this.portion?'La distance suit les coudes du cheminement.':
      defaultDirection?'Le prochain point sera à droite. Déplacez le plan pour choisir une autre direction.':'La direction du viseur sera conservée.';
    $('aimError').textContent='';
    $('aimLengthDialog').showModal();$('aimMeters').focus();$('aimMeters').select();
  }
  length(){
    const raw=$('aimMeters').value.trim().replace(',','.'),m=Number(raw);
    if(!/^\d*\.?\d+$/.test(raw)||!Number.isFinite(m)||m<=0){
      $('aimError').textContent='Saisissez une longueur positive, par exemple 2,50.';return;
    }
    const before=this.before;
    let direction=this.target;
    if(this.variant==='rotated'&&before.length===2&&same(before[1],direction)){
      const [a,b]=before;direction={x:b.x-(b.y-a.y),y:b.y+(b.x-a.x)};
    }
    const p=this.portion?this.portion.exact(this.target,m,this.index):exactAim(before,direction,m/this.scale,this.bounds);
    if(!p||this.variant==='rotated'&&before.length===2&&!this.inside(orientedRectangle([...before,p])[3])){
      $('aimError').textContent=this.portion?'Cette longueur dépasse le cheminement.':'Cette longueur dépasse le bord du plan.';return;
    }
    this.magnet.release();this.target=p;this.guide='Cote saisie';this.paint();$('aimLengthDialog').close();
  }
  preview(points){
    if(this.portion)return this.portion.preview(this.target,this.index);
    const measure=aimPreview(this.mode,this.variant,points,this.scale);
    if(this.index>=0){
      measure.segment=this.index===0?null:aimPreview(this.mode,this.variant,points.slice(0,this.index+1),this.scale).segment;
    }
    return measure;
  }
  paint(){
    if(!this.active||!this.target)return;
    const pts=this.points,n=pts.length,edit=this.index>=0,full=this.full;
    const next=pts.slice();
    if(edit){
      next[this.index]=this.target;
      if(this.mode==='line'&&isLoop(pts))linkEnds(next,this.index);
    }
    else if(!full&&!same(this.target,pts.at(-1)))next.push(this.target);
    const measure=this.measure=this.preview(next);
    const {segment,total,shape}=measure;
    this.redraw();
    this.camera.paint(this.target,shape);
    const scale=this.scale,area=this.mode==='area',cal=this.mode==='calibrate';
    const count=$('aimPointCount'),selector=$('aimEdit');
    if(count.dataset.count!==String(n)||count.dataset.picking!==String(!!this.pick)){
      count.dataset.picking=String(!!this.pick);
      count.dataset.count=String(n);
      selector.replaceChildren(...(this.pick?[]:[new Option(n?n+' point'+(n>1?'s':''):'Départ','')]),...(this.mode==='line'&&isLoop(pts)?pts.slice(0,-1):pts).map((_,i)=>new Option('Point '+(i+1),i)));
    }
    selector.disabled=!n;selector.value=edit?String(this.index):'';
    const canLength=!!scale&&!full&&!cal&&(this.before.length>0||this.portion&&edit&&n===2);
    $('aimLength').disabled=!canLength;
    $('aimPartLabel').textContent=this.portion?'Portion':cal?'Référence':this.variant==='rectangle'?'Diagonale':this.variant==='rotated'&&this.before.length===2?'Largeur':area?'Côté':'Tronçon';
    $('aimTotalLabel').textContent=area?'Surface':cal?'Repères':this.portion?'Ouvrage':'Total';
    const pending=!full&&!edit&&next.length>n;
    if(!edit&&!full&&!pending&&n>1)$('aimPartLabel').textContent=area?'Dernier côté':'Dernier';
    const pixels=next.length>1?num(distance(next.at(-2),next.at(-1))/this.px,1)+' px':'—';
    $('aimSegment').textContent=!scale?(cal?pixels:'Sans échelle'):segment==null&&canLength?'Saisir':fmt(segment);
    $('aimTotal').textContent=cal?n+' / 2':fmt(total,area?'m²':'m');
    $('aimFine').disabled=full;
    $('aimUndo').disabled=!n;
    $('aimUndo').setAttribute('aria-label',edit?'Annuler le déplacement':'Retirer le dernier point');
    $('aimPlace').disabled=full||(!edit&&same(this.target,pts.at(-1)));
    if(this.magnet?.closing)$('aimPartLabel').textContent='Fermeture';
    $('aimPlace').textContent=this.magnet?.closing?'Fermer le tracé':edit?'Replacer':full?'Points posés':n===0?'Poser le départ':this.limit===n+1?'Poser la fin':'Poser le point';
    const ready=!edit&&n>=this.minimum&&(!this.portion||this.portion.canFinish());
    $('aimFinish').disabled=!ready;
    $('aimFinish').textContent=this.magnet?.closing&&!area?'Garder ouvert':this.portion?'Valider':cal?'Échelle':'Terminer';
    let hint=full?'Vérifiez les points ou choisissez un point à corriger.':
      edit?'Ajustez le point '+(this.index+1)+' puis touchez « Replacer ».':
      !n?'Glissez le plan sous la croix pour viser le départ.':
      cal?'Visez l’autre extrémité de la cote connue.':
      this.variant==='rectangle'?'Visez le coin opposé.':
      this.variant==='rotated'?(n===1?'Visez le bout du premier côté.':'Réglez la largeur du rectangle.'):
      this.portion?'Suivez le tracé pour viser la fin de la portion.':
      ready?'Posez un autre point ou terminez le tracé.':'Glissez le plan pour viser le point suivant.';
    if(this.portion&&full)hint=this.portion.hint()||hint;
    if(this.guide&&!full)hint=this.guide+' · '+(pending?'Aperçu avant la pose du point.':hint);
    $('aimHint').textContent=this.magnet?.closing?'Point de départ accroché. Vérifiez la fermeture.':hint;
    $('aimTotalLabel').textContent+=pending&&n&&!cal&&!this.portion?' visé':'';
  }
  redraw(){
    if(!this.active||!this.measure)return;
    const s=this.px,pts=this.points,shape=this.measure.shape;
    const tag=this.mode==='area'&&shape.length>2?'polygon':'polyline';
    const coords=shape.map(p=>p.x+','+p.y).join(' ');
    const path=shape.length<2?'':'<'+tag+' class="aim-path" points="'+coords+'" stroke-width="'+2*s+'" stroke-dasharray="'+6*s+' '+3*s+'"/>';
    this.drawing.layer.innerHTML=path+(this.portion?'':pts.map((p,i)=>'<circle class="draft-point" cx="'+p.x+'" cy="'+p.y+'" r="'+4*s+'" stroke-width="'+1.5*s+'" opacity="'+(i===this.index?.35:1)+'"/>').join(''))+(this.magnet?.svg(s)||'');
  }
  place(){
    if(!this.active||this.full)return;
    if(this.magnet.closing){void this.finish(true);return;}
    const pts=this.points.slice(),edit=this.index>=0;
    if(edit){
      pts[this.index]=this.target;
      if(this.mode==='line'&&isLoop(this.points))linkEnds(pts,this.index);
    }
    else pts.push(this.target);
    if(pts.length>1000){this.toast('Limite de 1 000 points atteinte.');return;}
    if(pts.some((p,i)=>i&&same(p,pts[i-1]))){this.toast('Séparez les deux points.');return;}
    if(this.mode==='calibrate'&&pts.length===2&&distance(...pts)<1){this.toast('Choisissez une référence plus longue.');return;}
    if(this.pick){this.pick.returnPoint(this.target,this.index);return;}
    if(this.variant==='polygon'&&!edit&&pts.length>3&&same(pts[0],this.target)){
      this.toast('Utilisez « Terminer » pour fermer le contour.');return;
    }
    if(this.portion){
      if(!this.portion.place(this.target,this.index))return;
    }else this.drawing.points=pts;
    this.magnet.accepted(pts.at(-2),edit);
    this.index=-1;this.guide='';
    if(edit)this.target=pts.at(-1);
    this.fine(false);this.paint();
  }
  undo(){
    if(this.pick){this.edit(this.index);return;}
    if(this.index>=0){this.edit(-1);return;}
    if(!this.points.length)return;
    this.magnet.release();
    const old=this.points.at(-1);
    if(this.portion)this.portion.undo();else this.drawing.points.pop();
    this.target=this.points.at(-1)||old;
    this.guide='';this.paint();
  }
  async cancel(){
    if(this.pick){this.pick.returnPoint(null);return;}
    if(this.points.length&&!await this.confirmAction('Annuler le tracé ?','<p>Les points de ce brouillon seront retirés.</p>','Abandonner'))return;
    if(this.portion)this.portion.cancel();else this.onCancel();
  }
  async finish(close=this.magnet.closing){
    if(!this.active||this.pick||$('aimFinish').disabled)return;
    if(this.portion){this.portion.finish();return;}
    if(close&&!this.magnet.closable)return;
    const points=(close?closedShape(this.variant,this.points):this.points).map(p=>({...p}));
    if(this.mode==='calibrate'){this.drawing.onCalibration(points);return;}
    const {shape}=aimPreview(this.mode,this.variant,points,this.scale);
    if(!close&&!this.full&&!same(points.at(-1),this.target)&&!(this.mode==='area'&&same(points[0],this.target))){
      const retained=this.scale?fmt(shapeQuantity(this.mode,shape,this.scale),this.mode==='area'?'m²':'m'):points.length+' points';
      if(!await this.confirmAction('Terminer sans le point visé ?','<p>Le point sous le viseur n’a pas été posé. Le tracé se terminera au dernier point validé.</p><p><strong>Mesure retenue · '+retained+'</strong></p>','Terminer ici'))return;
    }
    const problem=geometryProblem(this.mode,shape);
    if(problem||shape.some(p=>!this.inside(p))){this.toast(problem||'Ce rectangle dépasse le plan. Repositionnez un point.');return;}
    if(shapeQuantity(this.mode,shape,this.scale||(this.drawing.getAllowUnscaled()?1:0))<.001){
      this.toast('Tracé trop petit. Écartez les points.');return;
    }
    this.drawing.onGeometry(this.mode,shape);
  }
  key(event){
    if(event.key==='Escape'){event.preventDefault();if(this.index>=0&&!this.pick)this.edit(-1);else void this.cancel();return;}
    if(event.target.closest('button'))return;
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(delta){event.preventDefault();this.nudge(...delta);}
    if(event.key==='Enter'){event.preventDefault();if(!$('aimPlace').disabled)this.place();else this.finish();}
    if(['Backspace','Delete'].includes(event.key)||(event.ctrlKey||event.metaKey)&&event.key==='z'){event.preventDefault();this.undo();}
  }
}
