import {boot,request} from './bridge.js';
import {magnetFailure,magnetScan} from './duct-scan.js';
import {distance} from './geometry.js';
import {buildMagnet} from './magnet-geometry.js';
import {detectPlanLines} from './magnet-source.js';
import {canClose,guidesFor} from './magnet-tools.js';

const $=id=>document.getElementById(id);
const labels={end:'Extrémité',cross:'Intersection',middle:'Milieu',line:'Sur le trait',
  axis:'Axe de gaine',corner:'Angle',work:'Repère existant',close:'Point de départ',ai:'Suggestion IA',
  guides:'Guides',follow:'Suivi du trait'};
const key='bt.plan.magnet.v1';
function settings(){
  let saved;
  try{saved=JSON.parse(localStorage.getItem(key));}catch{}
  return {
    mode:['off','smart','precise'].includes(saved?.mode)?saved.mode:'smart',
    range:[6,10,16].includes(saved?.range)?saved.range:10,
    types:Object.keys(labels).filter(k=>!Array.isArray(saved?.types)||saved.types.includes(k))
  };
}
const segments=(works,kind)=>works.flatMap(({points,kind:type})=>{
  if(!points?.length)return [];
  const pairs=points.slice(1).map((b,i)=>({a:points[i],b,kind}));
  if(type==='area'||points.length===1)pairs.push({a:points.at(-1),b:points[0],kind});
  return pairs;
});
const stroke=(a,b,name)=>'<line class="'+name+'" x1="'+a.x+'" y1="'+a.y+'" x2="'+b.x+'" y2="'+b.y+'"/>';
const circle=(p,s,r,style)=>'<circle class="'+style+'" cx="'+p.x+'" cy="'+p.y+'" r="'+r*s+'" stroke-width="'+2*s+'"/>';

export class Magnet {
  constructor({viewer,drawing,toast,getWorks}){
    Object.assign(this,{viewer,drawing,toast,getWorks});
    this.pages=new Map();
    this.config=settings();
    this.bar=$('magnetBar');
    this.release();
    $('magnetTypes').innerHTML=Object.entries(labels).map(([id,name])=>
      '<label><input type="checkbox" value="'+id+'">'+(id==='close'?'Fermeture':name)+'</label>').join('');
    for(const input of $('magnetTypes').querySelectorAll('input')){
      input.checked=this.config.types.includes(input.value);
      input.onchange=()=>{
        this.config.types=[...$('magnetTypes').querySelectorAll(':checked')].map(i=>i.value);
        this.changed();
      };
    }
    const preset=axes=>{
      for(const input of $('magnetTypes').querySelectorAll('input')){
        if(!['close','follow','guides'].includes(input.value))input.checked=!axes||input.value==='axis';
      }
      if(!this.enabled)this.config.mode='smart';
      $('magnetTypes').querySelector('input').onchange();
    };
    $('magnetAxes').onclick=()=>preset(true);
    $('magnetAll').onclick=()=>preset(false);
    $('magnetToggle').onclick=()=>{
      if(this.enabled){this.last=this.config.mode;this.config.mode='off';}
      else this.config.mode=this.last||'smart';
      this.changed();
    };
    $('magnetSettings').onclick=()=>{
      this.region=this.visibleRegion();
      $('magnetCrop').disabled=!this.region;
      $('magnetCrop').checked=!!this.region;
      this.render();this.aiStatus();$('magnetDialog').showModal();};
    $('magnetMode').onchange=e=>{this.config.mode=e.target.value;this.changed();};
    $('magnetRange').onchange=e=>{this.config.range=Number(e.target.value);this.changed();};
    $('magnetDone').onclick=()=>$('magnetDialog').close();
    $('magnetCycle').onclick=()=>this.preview(this.hits,(this.index+1)%this.hits.length);
    $('magnetFollow').onclick=()=>this.preview(this.turns,0);
    $('magnetAccept').onclick=()=>{
      if(!this.aim&&this.hit)this.drawing.commit(this.hit.point);
    };
    $('magnetClose').onclick=()=>{
      if(!this.closable)return;
      if(this.aim){
        this.preview([{kind:'close',point:this.drawing.points[0]}],0);
        void this.aim.finish(true);
      }else this.drawing.finish(true);
    };
    $('magnetAssist').hidden=!boot.permissions.edit||!boot.groups.length;
    $('magnetCrop').onchange=()=>this.aiStatus();
    $('magnetTarget').onchange=()=>this.aiStatus();
    $('magnetAnalyze').onclick=()=>this.analyze();
    this.badge=document.createElement('span');
    this.badge.id='magnetBadge';this.badge.hidden=true;
    document.querySelector('.aim-hud').append(this.badge);
  }
  get aim(){return this.drawing.aim?.active?this.drawing.aim:null;}
  get closable(){return this.active&&!this.aim?.pick&&!(this.aim?.index>=0)&&canClose(this.variant,this.drawing.points);}
  get enabled(){return this.config.mode!=='off';}
  get closing(){return this.hit?.kind==='close';}
  get bounds(){const b=this.drawing.overlay.viewBox.baseVal;return {width:b.width,height:b.height};}
  atCorner(p){
    const {width,height}=this.bounds;
    return Math.min(p.x,width-p.x)<.001&&Math.min(p.y,height-p.y)<.001;
  }
  get precision(){return this.config.mode==='precise';}
  has(k){return this.enabled&&this.config.types.includes(k);}
  mount(touch){
    if(touch)$('aimOptions').prepend(this.bar);
    else $('drawingMessage').append(this.bar);
  }
  sync(mode,variant){
    const changed=this.mode!==mode||this.variant!==variant;
    if(changed)this.release();
    this.mode=mode;this.variant=variant;
    this.active=['line','area','calibrate'].includes(mode);
    this.bar.hidden=!this.active;
    this.mount(true);
    if(this.active&&changed)this.indexWorks();
    this.render();
  }
  changed(){
    try{localStorage.setItem(key,JSON.stringify(this.config));}catch{}
    const raw=this.raw;
    this.release();
    if(raw&&this.aim)this.aim.move(raw);
    else if(this.aim)this.aim.paint();
    else {this.drawing.hover=null;this.drawing.paint();}
    this.render();
  }
  // Keep the PDF index independent of the editable work index. Reopening a
  // page or switching tools must not re-render or re-scan the PDF.
  async prepare(){
    const {doc,pageNumber}=this.viewer;
    if(this.doc!==doc){this.pages.clear();this.doc=doc;}
    this.pending?.abort();
    if(this.scan){this.scan.disposed=true;this.scan.task?.cancel();this.scan=null;}
    this.release();
    let page=this.pages.get(pageNumber);
    if(page?.ready){this.page=page;this.render();return;}
    this.pending=new AbortController();
    const {signal}=this.pending;
    page=this.page={ai:new Map(),source:'loading'};
    this.pages.set(pageNumber,page);
    if(this.pages.size>4)this.pages.delete(this.pages.keys().next().value);
    this.render();
    try{
      const data=await detectPlanLines(this.viewer,{signal});
      if(signal.aborted||page!==this.page)return;
      page.engine=buildMagnet(data.lines,this.bounds);
      page.source=data.source;page.count=data.lines.length;page.ready=true;
    }catch{if(signal.aborted)return;page.source='none';}
    this.render();
    if($('magnetDialog').open)this.aiStatus();
  }
  indexWorks(){
    const lines=segments(this.getWorks(),'work');
    this.works=lines.length?buildMagnet(lines,this.bounds):null;
  }
  visibleRegion(){
    const m=this.viewer.overlay.getScreenCTM(),v=this.viewer.viewport.getBoundingClientRect();
    if(!m?.a||!m?.d)return null;
    const {width,height}=this.bounds;
    const x=Math.max(0,(v.left-m.e)/m.a),y=Math.max(0,(v.top-m.f)/m.d);
    const w=Math.min(width,(v.right-m.e)/m.a)-x,h=Math.min(height,(v.bottom-m.f)/m.d)-y;
    if(w<2||h<2||w*h>=width*height*.97)return null;
    return {x,y,w,h};
  }
  get crop(){return $('magnetCrop').checked?this.region:null;}
  scanKey(target,region){
    return region?target+':'+[region.x,region.y,region.w,region.h].map(Math.round).join(','):target;
  }
  aiStatus(message){
    const stored=this.page?.ai.get(this.scanKey($('magnetTarget').value,this.crop));
    $('magnetAnalyze').textContent=this.crop?'Analyser la zone visible':'Analyser la page';
    $('magnetAnalyze').disabled=!!this.scan||!!stored||!this.page?.engine;
    $('magnetTarget').disabled=!!this.scan;
    $('magnetCrop').disabled=!!this.scan||!this.region;
    $('magnetAI').textContent=message||(this.scan?'Analyse en cours…':stored?
      (stored.length?stored.length+(stored.length===1?' tracé proposé sur cette page.':' tracés proposés sur cette page.'):'Aucun tracé confirmé. Zoomez sur la zone à vérifier.'):'');
  }
  addAI(scan,items,target){
    if(!this.page||scan.pdf!==this.doc||scan.page!==this.viewer.pageNumber)return;
    const engine=this.page.engine;
    if(!engine)return;
    const verified=[],keys=new Set();
    const tolerance=Math.min(12,(scan.region?.w||1000)*.025);
    for(const {a,b} of segments(items,'ai')){
      const points=engine.support(a,b,target,tolerance);
      if(!points)continue;
      const key=points.map(p=>p.x.toFixed(2)+','+p.y.toFixed(2)).sort().join('/');
      if(!keys.has(key)){verified.push({points});keys.add(key);}
    }
    this.page.ai.set(this.scanKey(target,scan.region),verified);
    if(this.page.ai.size>16)this.page.ai.delete(this.page.ai.keys().next().value);
    this.page.assisted=buildMagnet(segments([...this.page.ai.values()].flat(),'ai'),this.bounds);
    this.aiStatus();
  }
  async analyze(){
    if(this.scan||!this.page||$('magnetAnalyze').disabled||$('magnetAssist').hidden)return;
    const target=$('magnetTarget').value;
    const scan=this.scan={region:this.crop,page:this.viewer.pageNumber,pdf:this.doc,scale:1,docId:boot.plan.id};
    this.aiStatus();
    let message='';
    try{
      const items=await magnetScan(scan,target);
      if(!scan.disposed){
        this.addAI(scan,items,target);
        if(this.page.ai.get(this.scanKey(target,scan.region))?.length&&!this.has('ai'))message='Activez l’aimant et « Suggestion IA » pour viser ces tracés.';
      }
    }catch(error){message=magnetFailure(error);}
    finally{
      if(scan.canvas)scan.canvas.width=scan.canvas.height=0;
      if(this.scan===scan){this.scan=null;this.aiStatus(message);}
    }
  }
  release(){
    this.manual=false;this.hits=[];this.index=0;this.hit=null;this.raw=null;this.guides=[];
    this.turns=[];this.track=null;
  }
  accepted(previous,edit){
    const hit=this.hit;
    this.release();
    if(!edit&&this.has('follow')&&hit?.line&&this.variant==='path'){
      this.track=hit.line;
      const points=this.drawing.points.slice();
      if(points.at(-1)!==hit.point)points.push(hit.point);
      this.turns=hit.engine.next(hit,previous).filter(h=>this.has(h.kind)&&this.drawing.fitsAngle(points,h.point))
        .map(h=>({...h,engine:hit.engine}));
    }
    this.render();
  }
  choose(hits,index){
    const wasClosing=this.closing;
    this.hits=hits;this.index=index;this.hit=hits[index];
    if(!wasClosing&&this.closing){
      if(window.ReactNativeWebView)void request('closureFeedback',{}).catch(()=>{});
      else try{navigator.vibrate?.(12);}catch{}
    }
  }
  preview(hits,index){
    if(!hits[index])return;
    this.guides=[];
    const p=hits[index].point;
    if(this.closable&&this.has('close')&&distance(p,this.drawing.points[0])<1e-7)
      hits=hits.map((h,i)=>i===index?{point:p,kind:'close'}:h);
    this.choose(hits,index);
    this.manual=true;
    if(this.aim){
      this.aim.guide='';this.aim.target=p;this.aim.paint();
    }else{
      this.drawing.hover=p;this.drawing.paint();
    }
  }
  resolve(p,before,px,constrain){
    this.manual=false;
    this.raw=p;this.guides=[];
    const radius=px*this.config.range*(this.precision?1.45:1);
    const hits=[];
    if(this.closable&&this.has('close')&&distance(p,before[0])<=radius*1.35&&
        distance(p,before.at(-1))>distance(p,before[0]))hits.push({kind:'close',point:before[0]});
    // A user dragging beyond the page must be able to reach its exact corner.
    const border=this.atCorner(p);
    if(this.enabled&&!border){
      const options={types:this.config.types,precision:this.precision,before};
      const found=[];
      for(const engine of [this.works,this.page?.assisted,this.page?.engine]){
        if(!engine)continue;
        for(const hit of engine.query(p,radius,options)){
          if(constrain&&distance(hit.point,constrain(hit.point))>1e-6)continue;
          const bonus=hit.line===this.track && hit.distance<=radius*.8 ? Math.min(radius*.22,hit.distance*.24+.2) : 0;
          found.push({...hit,engine,score:hit.score-bonus});
        }
      }
      found.sort((a,b)=>a.score-b.score);
      for(const h of found){
        if(!hits.some(other=>distance(h.point,other.point)<Math.max(.00001,radius*.012)))hits.push(h);
      }
    }
    this.choose(hits,0);
    return this.hit?.point;
  }
  guide(p,points,px,align){
    if(!this.has('guides')||!points.length)return p;
    this.guides=guidesFor(points,p,px*3);
    if(this.atCorner(p))return p;
    const q=this.guides[0]?.b;
    if(!q||this.hit||!align||q.x<0||q.y<0||q.x>this.bounds.width||q.y>this.bounds.height||
       distance(q,points.at(-1))<1e-7)return p;
    return q;
  }
  render(){
    const {mode,range}=this.config;
    const toggle=$('magnetToggle');
    toggle.setAttribute('aria-pressed',String(this.enabled));
    toggle.dataset.precise=String(this.precision);
    toggle.querySelector('span').textContent=this.precision?'Précision':'Aimant';
    $('magnetMode').value=mode;$('magnetRange').value=String(range);
    $('magnetHelp').textContent=!this.enabled?'Aucun accrochage. L’alignement et la fermeture directe restent disponibles.':
      this.precision?'Rayon renforcé pour les cibles cochées.':'Accroche les cibles cochées à proximité du viseur.';
    const source=this.page?.source;
    $('magnetSource').textContent=({vector:'PDF vectoriel',mixed:'PDF mixte',raster:'Détection sur image',none:'Aucun trait détecté'})[source]||'Préparation des traits…';
    if(this.page?.count)$('magnetSource').textContent+=' · '+this.page.count.toLocaleString('fr-FR')+' traits';
    this.live();
  }
  live(){
    const cycle=$('magnetCycle'),follow=$('magnetFollow');
    const lock=this.closing&&this.closable;
    document.body.classList.toggle('magnet-closing',lock);
    $('magnetClose').hidden=!this.closable||lock;
    cycle.hidden=this.hits.length<2;
    if(!cycle.hidden){
      const label='↻ '+(this.index+1)+'/'+this.hits.length;
      if(cycle.textContent!==label)cycle.textContent=label;
    }
    follow.hidden=!this.turns.length||lock;
    $('magnetAccept').hidden=!!this.aim||!this.manual||!this.hit;
    if(!$('magnetAccept').hidden)$('magnetAccept').textContent=lock?'Fermer le tracé':'Poser ce point';
    const title=this.hit?labels[this.hit.kind]:'';
    this.badge.hidden=!title;
    if(this.badge.textContent!==title)this.badge.textContent=title;
  }
  svg(px){
    if(!this.active)return '';
    this.live();
    const hit=this.hit;
    let svg=this.guides.map(g=>stroke(g.a,g.b,'mag-guide')).join('');
    if(hit?.line)svg+=stroke(hit.line.a,hit.line.b,'mag-ink');
    if(this.closable&&(this.has('close')||this.closing)){
      const a=this.drawing.points[0];
      svg+=circle(a,px,this.closing?14:8,'mag-target');
      if(this.closing)svg+=circle(a,px,7,'mag-lock');
      svg+='<text x="'+(a.x+12*px)+'" y="'+(a.y-10*px)+'" style="fill:#006b49;paint-order:stroke;stroke:white;stroke-width:'+3*px+'px;font-size:'+12*px+'px;font-weight:700">A</text>';
    }
    if(this.has('ai')&&this.page){
      for(const items of this.page.ai.values())for(const item of items){
        svg+=stroke(...item.points,'mag-ai');
      }
    }
    if(this.turns.length&&!hit){
      for(const turn of this.turns)svg+=circle(turn.point,px,4,'mag-target');
    }
    if(hit&&!this.closing)svg+=circle(hit.point,px,5,'mag-target');
    if(hit&&!this.aim)svg+='<text class="draft-distance" x="'+(hit.point.x+10*px)+'" y="'+(hit.point.y+20*px)+'" style="font-size:'+12*px+'px;stroke-width:'+4*px+'px">'+labels[hit.kind]+'</text>';
    return svg;
  }
}
