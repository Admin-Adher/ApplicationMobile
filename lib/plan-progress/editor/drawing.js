import {closedShape} from './magnet-tools.js';
import {num,shapeQuantity} from './model.js';
import {distance,orthogonalPoint,orientedRectangle,geometryProblem} from './geometry.js';
export class DrawingController {
  constructor({overlay,layer,getMode,getVariant,getRightAngles,getScale,getAllowUnscaled=()=>false,onGeometry,onCalibration,onFocus,onPoints,onPreview,onError}){
    Object.assign(this,{overlay,layer,getMode,getVariant,getRightAngles,getScale,getAllowUnscaled,onGeometry,onCalibration,onFocus,onPoints,onPreview,onError});
    this.points=[];this.hover=null;this.invalid=false;
    overlay.addEventListener('pointermove',event=>{if(!this.isDrawing()||this.aim?.active)return;this.hover=this.position(event);this.paint();});
    overlay.addEventListener('pointerleave',()=>{if(this.isDrawing()&&!this.aim?.active&&!this.magnet?.manual){
      this.hover=null;
      // Preserve alternative candidates when moving to the toolbar. Leaving
      // the paper must never turn a plain Finish click into a closure.
      if(this.magnet){this.magnet.hit=null;this.magnet.guides=[];this.magnet.live();}
      this.paint();
    }});
    overlay.addEventListener('dblclick',event=>{if(!this.aim?.active&&this.canFinish()){event.preventDefault();this.finish();}});
  }
  isDrawing(){return ['point','line','area','calibrate','focus'].includes(this.getMode());}
  canFinish(){return (this.getMode()==='area'&&this.getVariant()==='polygon')||(this.getMode()==='line'&&this.getVariant()==='path');}
  fitsAngle(points,p){
    if(!this.getRightAngles()||points.length<2)return true;
    return distance(orthogonalPoint(points,p),p)<1e-6;
  }
  position(event){
    const point=this.overlay.createSVGPoint();point.x=event.clientX;point.y=event.clientY;
    const local=point.matrixTransform(this.overlay.getScreenCTM().inverse());
    const box=this.overlay.viewBox.baseVal;
    const result={x:Math.max(0,Math.min(box.width,local.x)),y:Math.max(0,Math.min(box.height,local.y))};
    const square=this.getMode()==='line'&&this.getVariant()==='path'&&this.getRightAngles()&&this.points.length;
    const rotated=this.getVariant()==='rotated'&&this.points.length===2;
    if(this.magnet?.active){
      const px=1000/Math.max(1,this.overlay.getBoundingClientRect().width);
      const hit=this.magnet.resolve(result,this.points,px,square?q=>orthogonalPoint(this.points,q):
        rotated?q=>orientedRectangle([...this.points,q])[2]:null);
      if(hit||!square)return this.magnet.guide(hit||result,this.points,px,!square&&!rotated);
    }
    if(square){
      const adjusted=orthogonalPoint(this.points,result);
      if(adjusted.x>=0&&adjusted.x<=box.width&&adjusted.y>=0&&adjusted.y<=box.height)return this.magnet?.guide(adjusted,this.points,1000/Math.max(1,this.overlay.getBoundingClientRect().width),false)||adjusted;
    }
    return result;
  }
  pixelDistance(a,b){return Math.hypot(a.x-b.x,a.y-b.y)*this.overlay.getBoundingClientRect().width/1000;}
  clear(){this.magnet?.release();this.points=[];this.hover=null;this.invalid=false;this.layer.innerHTML='';this.onPoints(0);this.onPreview?.();}
  removeLast(){this.magnet?.release();this.points.pop();this.hover=null;this.invalid=false;this.onPoints(this.points.length);this.paint();}
  rectangle(points){const [a,b]=points;return [{x:a.x,y:a.y},{x:b.x,y:a.y},{x:b.x,y:b.y},{x:a.x,y:b.y}];}
  click(event){
    const mode=this.getMode();if(!this.isDrawing()||event.detail>1)return;
    this.commit(this.position(event));
  }
  commit(point){
    const mode=this.getMode();
    if(!this.isDrawing())return;
    if(this.magnet?.closing){this.finish(true);return;}
    if(mode==='point'){this.points=[point];this.paint();this.onGeometry('point',this.points.slice());return;}
    if(mode==='area'&&this.getVariant()==='polygon'&&this.points.length&&this.pixelDistance(point,this.points[0])<=(this.magnet?0.001:16)){
      if(this.points.length>=3)this.finish();else if(this.points.length>1)this.onError('Ajoutez un troisième sommet avant de fermer le contour.');
      return;
    }
    if(this.points.length&&(this.magnet?.manual?distance(point,this.points.at(-1))<1e-7:this.pixelDistance(point,this.points.at(-1))<2))return;
    if(this.points.length>=1000){this.onError('Limite de 1 000 points atteinte.');return;}
    this.magnet?.accepted(this.points.at(-1),false);this.hover=null;this.points.push(point);this.invalid=false;this.onPoints(this.points.length);this.paint();
    if(mode==='calibrate'&&this.points.length===2)this.onCalibration(this.points.slice());
    if(mode==='focus'&&this.points.length===2){const [a,b]=this.points;this.onFocus({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(b.x-a.x),h:Math.abs(b.y-a.y)});}
    if(mode==='line'&&this.getVariant()==='segment'&&this.points.length===2)this.onGeometry('line',this.points.slice());
    if(mode==='area'&&this.getVariant()==='rotated'&&this.points.length===3){
      const points=orientedRectangle(this.points),problem=geometryProblem('area',points);
      if(problem||points.some(p=>p.x<0||p.x>this.overlay.viewBox.baseVal.width||p.y<0||p.y>this.overlay.viewBox.baseVal.height)){this.onError(problem||'Ce rectangle dépasse le plan. Retirez le dernier point.');return;}
      this.onGeometry('area',points);
    }
    if(mode==='area'&&this.getVariant()==='rectangle'&&this.points.length===2){
      const points=this.rectangle(this.points);
      if(shapeQuantity('area',points,this.getScale()||(this.getAllowUnscaled()?1:0))<.001){this.onError('Ce rectangle est trop petit. Recommencez avec deux coins opposés.');this.clear();return;}
      this.onGeometry('area',points);
    }
  }
  finish(close=false){
    const mode=this.getMode();if(!this.canFinish()||this.points.length<(mode==='area'?3:2))return;
    const points=close?closedShape(this.getVariant(),this.points):this.points.slice();
    const problem=geometryProblem(mode,points);
    if(problem){this.invalid=true;this.paint();this.onError(problem);return;}
    if(shapeQuantity(mode,points,this.getScale()||(this.getAllowUnscaled()?1:0))<.001){this.onError('Le tracé est trop petit pour être mesuré.');return;}
    this.onGeometry(mode,points);
  }
  paint(){
    if(this.aim?.active){this.aim.redraw();return;}
    const mode=this.getMode();if(!this.isDrawing()){this.layer.innerHTML='';this.onPreview?.();return;}
    let points=[...this.points];if(this.hover)points.push(this.hover);
    if(!points.length){this.layer.innerHTML='';this.onPreview?.();return;}
    if((mode==='focus'||mode==='area'&&this.getVariant()==='rectangle')&&points.length>=2)points=this.rectangle([points[0],points.at(-1)]);
    if(mode==='area'&&this.getVariant()==='rotated'&&points.length>=3)points=orientedRectangle(points.slice(0,3));
    const coords=points.map(p=>`${p.x},${p.y}`).join(' '),scale=1000/Math.max(1,this.overlay.getBoundingClientRect().width);
    const shape=mode==='area'||mode==='focus'?`<polygon class="drawing-cross" points="${coords}"/>`:`<polyline class="drawing-cross" points="${coords}" fill="none"/>`;
    let label='',firstTarget='';
    if(points.length>=2&&(mode==='line'||mode==='area')){
      const q=shapeQuantity(mode,points,this.getScale()),p=points.at(-1);
      label=`<text class="draft-distance" x="${p.x+12*scale}" y="${p.y-12*scale}" style="font-size:${12*scale}px;stroke-width:${4*scale}px">${num(q,2)} ${mode==='line'?'m':'m²'}</text>`;
    }
    if(!this.magnet&&mode==='area'&&this.getVariant()==='polygon'&&this.points.length>=3){
      const p=this.points[0];firstTarget=`<circle class="close-target" cx="${p.x}" cy="${p.y}" r="${15*scale}" stroke-width="${2*scale}"/><text class="close-target-label" x="${p.x+21*scale}" y="${p.y-14*scale}" style="font-size:${11*scale}px;stroke-width:${4*scale}px">Fermer ici</text>`;
    }
    this.layer.innerHTML=`<g ${this.invalid?'class="invalid-draft"':''}>${shape}${this.points.map(p=>`<circle class="draft-point" cx="${p.x}" cy="${p.y}" r="${4*scale}" stroke-width="${1.5*scale}"/>`).join('')}${firstTarget}${label}${this.magnet?.svg(scale)||''}</g>`;
    this.onPreview?.();
  }
}
