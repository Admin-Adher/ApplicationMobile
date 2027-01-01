import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {withEnvelope} from '../vercel-app/app/web/plan-reserve-workspace/volume-envelope';
import {envelopeModel} from '../vercel-app/app/web/plan-reserve-workspace/volume-envelope-model';
import {paintEnvelope,exteriorView} from '../vercel-app/app/web/plan-reserve-workspace/volume-envelope-paint';

const p=(x:number,y:number)=>({x,y});
const rect=(x:number,y:number,w:number,h:number)=>[p(x,y),p(x+w,y),p(x+w,y+h),p(x,y+h)];
const lines=(...s:string[])=>s.map(x=>[50,50,x] as [number,number,string]);
const base:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width:1800,height:1200,footprints:[rect(5,10,75,31)]};
const halls={...base,stairs:[rect(32,44,4,5),rect(54,44,4,5)]};
const villa={...base,terracePools:[[p(10,55),p(10,21.358),p(14.2,21.358),p(14.2,55)]],
  decks:[rect(10,21,10.6,35)],sliders:[22,32,42,52].map(y=>({a:p(20,y),b:p(20,y+9.45)}))};
const titles=lines('GUESTBLOCKS','66.55','67.00','17.78','PLANTA DE LOSA');
const gardens=lines('BEACH VILLA','JARDIN','PISCINA','41.77','17.75','16.02','3.00','7.63','4.13');
describe('illustrative exterior',()=>{
  it('rejects partial, inconsistent and ambiguous plans',()=>{
    expect(withEnvelope(halls,titles,true)).toBe(halls);
    expect(withEnvelope(halls,titles.slice(1))).toBe(halls);
    expect(withEnvelope({...halls,stairs:[[],[]]},titles).envelope).toBeUndefined();
    expect(withEnvelope({...villa,decks:[[]]},gardens).envelope).toBeUndefined();
    expect(withEnvelope({...villa,sliders:villa.sliders.slice(1)},gardens).envelope).toBeUndefined();
    expect(withEnvelope(villa,gardens.slice(0,-1))).toBe(villa);
  });
  it('keeps the original level intact and renders recessed openings in both orientations',()=>{
    for(const level of [withEnvelope(halls,titles),withEnvelope(villa,gardens)]){
      const m=level.envelope!;
      expect(level.footprints).toBe(base.footprints);
      expect(m.kind).toBe(level.stairs?'pavilions':'garden');
      const faces=envelopeModel(m);
      expect(faces.every(f=>f.q.flat().every(Number.isFinite))).toBe(true);
      expect(faces.some(f=>f.finish==='glass')).toBe(true);
      if(m.kind==='pavilions'){
        expect(m.wings.map(t=>t[4])).toEqual([13,2,7,0,-24]);
        expect(faces.filter(f=>f.finish==='roof')).toHaveLength(30);
      }else{
        expect(faces.filter(f=>f.finish==='green').length).toBeGreaterThanOrEqual(12);
        const [a,b,,d]=faces.find(f=>f.finish==='water')!.q;
        expect(b[0]-a[0]).toBeCloseTo(m.pool);
        expect(d[1]-a[1]).toBeCloseTo(m.depth);
      }
      for(const quick of [false,true]){
        const width=quick?150:240,height=quick?240:150;
        let diversity=0;
        const ctx={createImageData:()=>({data:new Uint8ClampedArray(width*height*4)}),
          putImageData:(img:ImageData)=>{diversity=new Set(new Uint32Array(img.data.buffer)).size;}};
        const canvas={width,height,getContext:()=>ctx} as unknown as HTMLCanvasElement;
        paintEnvelope(canvas,faces,{...exteriorView(m.kind==='garden'),angle:quick?86:20},quick);
        expect(diversity).toBeGreaterThan(15);
      }
    }
  });
});
