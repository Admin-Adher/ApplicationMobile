import {describe,expect,it} from 'vitest';
import {longDining} from '../vercel-app/app/web/plan-reserve-workspace/volume-long-dining';
import {contours} from '../vercel-app/app/web/plan-reserve-workspace/volume-seat-dining';

function drawing(n:number,angle:number,pitch:number,fault=''){
  const width=480,height=300,mask=new Uint8Array(width*height);
  const u=Math.cos(angle),v=Math.sin(angle),span=(n-1)/2;
  const half=span+.73,weight=.035;
  function seat(side:number,d:number){
    const t=Math.abs(side);
    if(t>.36+weight||d<-.05||d>.67+weight)return false;
    return Math.abs(t-.36)<weight||fault!=='backs'&&(Math.abs(d-.52)<weight||Math.abs(d-.67)<weight);
  }
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const dx=(x+.5-240)/pitch,dy=(y+.5-140)/pitch;
    const s=dx*u+dy*v,t=dy*u-dx*v,a=Math.abs(s),b=Math.abs(t);
    const side=Math.abs(b-.81)<weight&&a<=half+weight;
    const end=Math.abs(a-half)<weight&&b<=.81+weight;
    const k=Math.round(s+span);
    const row=k>=0&&k<n&&!(fault==='seat'&&k===1&&t<0)&&seat(s+span-k,b-.81);
    const head=!(fault==='end'&&s>0)&&seat(t,a-half);
    // Keep the seat closed even when the tabletop is missing one end.
    const edge=end&&(fault!=='edge'||s<0||b<.39);
    if(side||edge||row||head)mask[y*width+x]=1;
  }
  const ink=(x:number,y:number)=>!!mask[y*width+x];
  const shapes=contours({left:0,top:0,right:width,bottom:height},ink);
  const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
  const local=(p:{x:number;y:number})=>{
    const dx=(p.x*width/100-240)/pitch,dy=(p.y*height/100-140)/pitch;
    return {s:dx*u+dy*v,t:dy*u-dx*v};
  };
  const scene=longDining(ink,point,p=>{
    const {s,t}=local(p);
    if(fault==='no slab')return false;
    if(fault==='seat void')return !(s>half+.2&&Math.abs(t)<.5);
    if(fault==='centre void')return Math.hypot(s,t)>.2;
    return true;
  },shapes);
  return {...scene,local,span,half};
}

describe('Long tables with two rows and two end chairs',()=>{
  it.each([[5,.12,16],[6,0,20],[7,Math.PI/2,23],[8,1.8,20],[10,-.18,20]])
    ('measures %i places per side at %f radians with pitch %i',(n,angle,pitch)=>{
      const {tables,chairs,local,span,half}=drawing(n,angle,pitch);
      expect(tables).toHaveLength(1);
      expect(chairs).toHaveLength(2*n+2);
      for(const {s,t} of tables[0].map(local)){
        expect(Math.abs(Math.abs(s)-half)).toBeLessThan(.12);
        expect(Math.abs(Math.abs(t)-.81)).toBeLessThan(.12);
      }
      const places=[{s:half+.34,t:0},{s:-half-.34,t:0}];
      for(let k=0;k<n;k++)for(const t of [-1.15,1.15])places.push({s:k-span,t});
      for(const chair of chairs){
        const [back,front,opposite]=chair.map(local);
        expect(Math.hypot(back.s,back.t)).toBeGreaterThan(Math.hypot(front.s,front.t));
        const s=(back.s+opposite.s)/2,t=(back.t+opposite.t)/2;
        const i=places.findIndex(p=>Math.hypot(s-p.s,t-p.t)<.14);
        expect(i).toBeGreaterThanOrEqual(0);
        places.splice(i,1);
      }
      expect(places).toHaveLength(0);
    });

  it.each(['seat','end','backs','edge','no slab','centre void','seat void'])
    ('does not complete a group with missing evidence or support (%s)',fault=>{
      const {tables,chairs}=drawing(6,0,20,fault);
      expect(tables).toEqual([]);
      expect(chairs).toEqual([]);
    });
});
