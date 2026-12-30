import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { WallTrace } from './volume-walls';

// The front of a shallow U-shaped landing is sometimes traced as a full
// wall. Require a separately verified door, two returns continuing past
// its jambs, a single hairline and clear floor on both sides of that line.
// Never shorten a continuing wall or erase the jambs.
export function landingMarks(sheet:SheetPixels,walls:WallTrace[],doors:WallTrace[]){
  const found:WallTrace[]=[];
  const {pixels,width:w,height:h}=sheet,s=Math.max(w,h)/2000;
  if(s<.75||s>1.2||pixels.length!==w*h||walls.length>512||doors.length>64)return found;
  for(const door of doors){
    const x=door.a.x*w/100,y=door.a.y*h/100;
    const dx=door.b.x*w/100-x,dy=door.b.y*h/100-y,r=Math.hypot(dx,dy);
    if(!(r>=18*s&&r<=29*s))continue;
    const u=dx/r,v=dy/r;
    const coord=(p:WallTrace['a'])=>{
      const a=p.x*w/100-x,b=p.y*h/100-y;
      return {t:a*u+b*v,d:b*u-a*v};
    };
    const lines=walls.map(line=>({line,a:coord(line.a),b:coord(line.b)}));
    const tone=(t:number,d:number)=>{
      const i=Math.floor(x+t*u-d*v),j=Math.floor(y+t*v+d*u);
      if(i<0||i>=w||j<0||j>=h)return 0;
      const c=pixels[j*w+i];
      return ((c&255)+(c>>>8&255)+(c>>>16&255))/3;
    };
    const candidates=lines.filter(({a,b})=>{
      const depth=(a.d+b.d)/2,dist=Math.abs(depth);
      return dist>=.44*r&&dist<=.77*r&&Math.abs(a.d-b.d)<=1.4*s&&
        Math.abs(Math.min(a.t,b.t))<=.19*r&&Math.abs(Math.max(a.t,b.t)-r)<=.19*r&&
        Math.abs(a.t-b.t)>=.94*r&&Math.abs(a.t-b.t)<=1.31*r;
    });
    if(candidates.length!==1)continue;
    const {line,a,b}=candidates[0],sign=Math.sign(a.d),depth=Math.abs(a.d+b.d)/2;
    const jamb=(t:number)=>lines.some(({a:p,b:q})=>{
      const [front,back]=p.d*sign>q.d*sign?[p,q]:[q,p];
      return Math.abs(front.t-t)<=.2*r&&Math.abs(front.t-back.t)<.12*r&&
        Math.abs(front.d*sign-depth)<=2*s&&back.d*sign<-.5*r;
    });
    if(!jamb(0)||!jamb(r))continue;
    if(lines.some(({line:l,a:p,b:q})=>l!==line&&Math.min(p.t,q.t)<.85*r&&Math.max(p.t,q.t)>.15*r&&
      Math.max(sign*p.d,sign*q.d)>3*s&&Math.min(sign*p.d,sign*q.d)<depth+4*s))continue;
    let valid=0;
    for(let i=0;i<13;i++){
      const t=r*(.2+.05*i),d=a.d+(b.d-a.d)*(t-a.t)/(b.t-a.t);
      let ink=0;
      for(let j=-2;j<=2;j++)ink+=1-tone(t,d+j)/255;
      if(ink<.6*s||ink>1.85*s)continue;
      let clear=true;
      for(let j=3;j<=depth/s+5;j++){
        if(Math.abs(j-depth/s)>2&&tone(t,sign*j*s)<200)clear=false;
      }
      if(clear)valid++;
    }
    if(valid>=12&&!found.includes(line))found.push(line);
  }
  return found;
}
