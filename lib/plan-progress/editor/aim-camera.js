// The SVG coordinate is the source of truth. A browser's integer scroll
// position must never quantize a fine adjustment or a length entered in cm.
export class AimCamera {
  constructor({viewer,overlay,viewport,onMove}){
    Object.assign(this,{viewer,overlay,viewport,onMove});
    this.hud=document.createElement('div');
    this.hud.className='aim-hud';this.hud.hidden=true;
    this.hud.setAttribute('aria-hidden','true');
    this.hud.innerHTML='<div id="aimReticle"></div><canvas id="aimLoupe" width="240" height="240"></canvas>';
    this.loupe=this.hud.querySelector('canvas');
    viewport.append(this.hud);
    this.points=[];this.dx=0;this.dy=0;
    this.resize=new ResizeObserver(()=>this.layout());
    this.followScroll=()=>this.refresh();
  }
  bound(p){
    const box=this.overlay.viewBox.baseVal;
    return {x:Math.min(box.width,Math.max(0,p.x)),y:Math.min(box.height,Math.max(0,p.y))};
  }
  current(){
    if(this.target)return {...this.target};
    const m=this.overlay.getScreenCTM(),v=this.viewport.getBoundingClientRect();
    if(!m?.a||!m.d||!v.width||!v.height)return {x:500,y:this.overlay.viewBox.baseVal.height/2};
    const p=this.overlay.createSVGPoint();p.x=v.left+v.width/2;p.y=v.top+v.height/2;
    return this.bound(p.matrixTransform(m.inverse()));
  }
  start(){
    if(this.active)return;
    this.target=this.current();this.active=true;this.viewer.aim=this;
    this.viewport.classList.add('aim-active');
    this.hud.hidden=false;
    this.layout();this.resize.observe(this.viewport);
    window.addEventListener('scroll',this.followScroll,true);
  }
  stop(){
    if(!this.active)return;
    this.active=false;this.viewer.aim=null;
    this.resize.disconnect();this.hud.hidden=true;
    window.removeEventListener('scroll',this.followScroll,true);
    this.viewport.classList.remove('aim-active');
    this.viewport.style.removeProperty('--aim-padding');
    this.viewer.paper.style.removeProperty('transform');
    this.dx=this.dy=0;
    this.viewer.centerOn(this.target.x,this.target.y);
    this.viewer.rememberLayout();
    this.target=null;this.points=[];
    cancelAnimationFrame(this.frame);this.frame=0;
  }
  layout(){
    if(!this.active)return;
    const rect=this.viewport.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    // Leave half a viewport outside every page edge, including at 50% zoom.
    this.viewport.style.setProperty('--aim-padding',`${rect.height/2+2}px ${rect.width/2+2}px`);
    this.center(this.target);
  }
  center(point){
    if(!this.active||!Number.isFinite(point?.x)||!Number.isFinite(point?.y))return;
    this.target=this.bound(point);
    const v=this.viewport.getBoundingClientRect(),m=this.overlay.getScreenCTM();
    if(!v.width||!v.height||!m?.a||!m.d)return;
    const x=this.viewport.scrollLeft+m.e-this.dx+m.a*this.target.x-v.left-v.width/2;
    const y=this.viewport.scrollTop+m.f-this.dy+m.d*this.target.y-v.top-v.height/2;
    this.viewport.scrollTo({left:x,top:y,behavior:'instant'});
    // Distribute motion over the scroll container and a subpixel residue.
    // The translation applies to the PDF and SVG together.
    this.dx=this.viewport.scrollLeft-x;this.dy=this.viewport.scrollTop-y;
    this.viewer.paper.style.transform=`translate(${this.dx}px,${this.dy}px)`;
    this.refresh();
  }
  paint(point,points=[]){
    if(!this.active)return;
    this.points=points;
    if(point&&(point.x!==this.target.x||point.y!==this.target.y))this.center(point);
    else this.refresh();
  }
  move(point){
    if(!this.active)return;
    const target=this.target;
    this.onMove(this.bound(point));
    if(this.active&&target===this.target)this.center(this.target);
  }
  refresh(){
    if(!this.active||this.frame)return;
    this.frame=requestAnimationFrame(()=>{
      this.frame=0;
      const v=this.viewport.getBoundingClientRect();
      if(!this.active||!v.width||!v.height)return;
      Object.assign(this.hud.style,{left:v.left+'px',top:v.top+'px',width:v.width+'px',height:v.height+'px'});
      const side=Math.floor(Math.min(112,(v.width-60)/2,v.height-12));
      this.loupe.hidden=side<40;
      if(side>=40)this.magnify(v,side);
    });
  }
  magnify(v,side){
    const lens=this.loupe,ctx=lens.getContext('2d'),matrix=this.overlay.getScreenCTM();
    if(!ctx||!matrix)return;
    lens.style.width=lens.style.height=side+'px';
    const size=lens.width,ratio=size/side;
    ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);
    const cx=v.left+v.width/2,cy=v.top+v.height/2;
    ctx.setTransform(3*ratio,0,0,3*ratio,size/2,size/2);
    // Draw the live PDF tile. The optional reference layer has its own affine
    // alignment, so its transformed bounding box alone would be incorrect.
    const paper=this.viewer.paper;
    for(const canvas of paper.querySelectorAll('canvas')){
      if(!canvas.width||!canvas.height)continue;
      ctx.save();
      if(canvas.classList.contains('mep-reference-layer')){
        const p=paper.getBoundingClientRect(),css=getComputedStyle(canvas);
        const t=css.transform==='none'?new DOMMatrix():new DOMMatrix(css.transform);
        ctx.translate(p.left-cx,p.top-cy);ctx.transform(t.a,t.b,t.c,t.d,t.e,t.f);
        ctx.globalAlpha=Number(css.opacity);ctx.globalCompositeOperation='multiply';
        ctx.drawImage(canvas,0,0,canvas.clientWidth,canvas.clientHeight);
      }else{
        const r=canvas.getBoundingClientRect();
        ctx.drawImage(canvas,r.left-cx,r.top-cy,r.width,r.height);
      }
      ctx.restore();
    }
    ctx.beginPath();
    for(const [i,p] of this.points.entries()){
      const x=matrix.a*p.x+matrix.e-cx,y=matrix.d*p.y+matrix.f-cy;
      if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
    }
    ctx.strokeStyle='#003082';ctx.lineWidth=.85;ctx.stroke();
    ctx.setTransform(ratio,0,0,ratio,size/2,size/2);
    ctx.beginPath();
    for(let i=0;i<4;i++){ctx.moveTo(3,0);ctx.lineTo(13,0);ctx.rotate(Math.PI/2);}
    ctx.strokeStyle='white';ctx.lineWidth=3.5;ctx.stroke();
    ctx.strokeStyle='#b84206';ctx.lineWidth=1.6;ctx.stroke();
  }
}
