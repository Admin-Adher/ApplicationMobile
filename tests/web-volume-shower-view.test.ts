import {describe,expect,it} from 'vitest';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {showerCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-shower-view';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

const rect=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const wall={a:{x:20,y:20},b:{x:30,y:20}};
const base:VolumeLevel={id:'a',label:'L',width:1000,height:1000,pins:[],footprints:[rect(5,5,80,80)],
  rooms:[{kind:'room',id:'s',x:25,y:23,label:'DUCHA',polygon:rect(20,20,30,26)}],structuralWalls:[wall]};
const pkt={version:1,width:1000,height:1000,items:[['shower',[[23,20.2],[26,20.2],[26,25.8],[23,25.8]]]]};
describe('Shower finishes and inspection',()=>{
  it('limits the tile face to the actual fixture wall and excludes holes in the floor',()=>{
    const f=fitServiceSymbols(base,pkt).fittings?.[0];
    expect(f?.showerFloor).toHaveLength(4);
    expect(f?.showerBacking).toHaveLength(2);
    const jamb={...wall,b:{x:26.3,y:20}};
    const next=fitServiceSymbols({...base,structuralWalls:[jamb]},pkt).fittings?.[0];
    expect(next?.showerBacking?.[1]??10).toBeLessThan(1.2);
    const hole=rect(21,22,22,23);
    const unsafe=fitServiceSymbols({...base,footprints:[...base.footprints!,hole]},pkt);
    expect(unsafe.fittings?.[0].showerFloor).toBeUndefined();
    expect(unsafe.fittings?.[0].showerBacking).toBeUndefined();
    expect(unsafe.footprints?.[1]).toBe(hole);
  });
  it('faces the controls and leaves room above the head in each orientation',()=>{
    const q=rect(23,21,26,25);
    for(let i=0;i<4;i++){
      q.push(q.shift()!);
      const level={...base,fittings:[{kind:'shower' as const,room:'DUCHA',ring:q,showerFloor:rect(20,20,30,26)}]};
      const plan=prepareVolumes([level],base.id),target={id:base.id,index:0,kind:'fittings' as const};
      for(const [w,h] of [[350,530],[920,670]]){
        const view=showerCamera(plan,target,w,h,false,0,0)!;
        const f=projectVolumes(plan,view,w,h,base.id,false,false,target)[0];
        const [a,,,d]=f.fittings[0].ring;
        expect(d.y).toBeGreaterThan(a.y);
        for(const p of f.fittings[0].showerFloor!){
          expect(p.x).toBeGreaterThan(0);expect(p.x).toBeLessThan(w);
          expect(p.y-.78*f.rise).toBeGreaterThan(0);expect(p.y).toBeLessThan(h);
        }
      }
    }
  });
  it('renders the flush floor only inside the measured room and leaves the entrance clear',()=>{
    const w=260,bytes=new Uint8ClampedArray(w*w*4);
    const mesh=lightBuffer(w,w,bytes,.001,Math.PI/2,false,true);
    mesh.fitting('shower',rect(100,50,160,195),rect(35,45,230,200),[-.8,1.8]);
    const alpha=(x:number,y:number)=>bytes[(w*y+x)*4+3];
    expect(alpha(45,180)).toBe(255);
    expect(alpha(32,56)).toBe(0);
    expect(alpha(130,206)).toBe(0);
  });
});
