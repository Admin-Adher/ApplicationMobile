import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import type {BedContext} from '../vercel-app/app/web/plan-reserve-workspace/volume-bed-frames';
import {traceBeds} from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture';

function drawing(rotate=false,mode='normal'){
  const width=rotate?280:1600,height=rotate?1600:280;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(rotate?width-y:x)*100/width,y:(rotate?x:y)*100/height});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const put=(x:number,y:number)=>{pixels[rotate?x*width+width-1-y:y*width+x]=0xffaaaaaa;};
  const sheet={width,height,pixels};
  const context:BedContext={footprints:[box(20,25,400,240)],structuralWalls:[],openings:[],stairs:[]};
  const rooms:PlanFeature[]=[];
  for(const x of [100,270]){
    const label=mode==='hall'?'Hall':'Bedroom';
    rooms.push({kind:'room',label,id:String(x),...point(x+20,160),polygon:box(x-35,65,x+95,195)});
    if(mode!=='floating')context.structuralWalls.push(line(x-35,79,x+95,79));
    if(mode==='opening'&&x>200)context.openings.push(line(x-20,119,x+80,119));
    if(mode==='wall'&&x>200)context.structuralWalls.push(line(x+9,82,x+9,180));
    if(mode==='void'&&x>200)context.footprints.push(box(x+10,100,x+14,105));
    if(mode==='missing'&&x>200)continue;
    for(let i=0;i<=41;i++){put(x+i,90);put(x+i,141);}
    for(let i=90;i<=141;i++){put(x,i);put(x+41,i);}
    for(let i=45;i<=64;i++)for(let j=90;j<=101;j++){
      if(i===45||i===64||j===90||j===101||mode!=='plain'&&(i+j)%5===0)put(x+i,j);
    }
  }
  return {sheet,context,rooms,point};
}

describe('Closed, unadorned bed symbols',()=>{
  it.each([false,true])('measures repeated beds with a hatched unit and backs them onto a wall, rotated=%s',rotate=>{
    const {sheet,context,rooms,point}=drawing(rotate);
    const {beds,structuralWalls,footprints}=traceBeds(sheet,rooms,context.footprints,context);
    expect(beds).toHaveLength(2);
    expect(structuralWalls).toBe(context.structuralWalls);
    expect(footprints).toBe(context.footprints);
    const [a,b,,d]=beds[0];
    const head=point(121,91),foot=point(121,141);
    expect((a.x+b.x)/2).toBeCloseTo(head.x,2);
    expect((a.y+b.y)/2).toBeCloseTo(head.y,2);
    expect(Math.abs(a.x-d.x)).toBeCloseTo(Math.abs(head.x-foot.x),2);
    expect(Math.abs(a.y-d.y)).toBeCloseTo(Math.abs(head.y-foot.y),2);
  });
  it.each(['hall','floating','opening','wall','void','missing','plain'])('rejects unsupported or obstructed rectangles, %s',mode=>{
    const {sheet,context,rooms}=drawing(false,mode);
    expect(traceBeds(sheet,rooms,context.footprints,context).beds).toEqual([]);
  });
});
