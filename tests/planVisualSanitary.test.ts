import {describe,expect,it} from 'vitest';
import {forQuestion,locateWithPins,suggestZones,type PlanAnalysis,type Interior} from '../lib/copilot/plan-intelligence';
import {visualSanitary} from '../lib/copilot/plan-bowl';
import {bowlScore} from '../lib/copilot/plan-bowl-weights';
function drawing(size:number,object:string,rotation=0){
  const width=800,height=800;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const u=Math.cos(rotation),v=Math.sin(rotation);
  const P=(x:number,y:number)=>({x:50+(u*x-v*y)*size/8,y:50+(v*x+u*y)*size/8});
  const polygon=[P(-1,0),P(1,0),P(1,2.4),P(-1,2.4)];
  for(let i=300;i<500;i++)for(let j=300;j<500;j++){
    const x=((i+.5-400)*u+(j+.5-400)*v)/size;
    const y=((j+.5-400)*u-(i+.5-400)*v)/size;
    const bowl=(y<.7?Math.abs(x):Math.hypot(x,y-.7))-.30;
    const circle=Math.hypot(x,y-.55)-.3;
    const rect=Math.max(Math.abs(x)-.30,Math.abs(y-.5)-.50);
    const s=object==='wc'?bowl:object==='table'?circle:object==='cabinet'?rect:2;
    const ink=Math.min(Math.abs(y),Math.abs(y-2.4),Math.abs(Math.abs(x)-1),y>0?Math.abs(s):2);
    const value=Math.round(255*Math.min(1,Math.max(0,ink*size-.45)));
    pixels[j*width+i]=0xff000000+value*0x010101;
  }
  return {sheet:{width,height,pixels},polygon};
}

describe('Visual fixture evidence',()=>{
  it('distinguishes the rounded nose from a table or box in rotated rooms',()=>{
    for(const angle of [0,.14,.4,Math.PI/2]){
      for(const object of ['wc','table','cabinet','none']){
        const {sheet,polygon}=drawing(14,object,angle);
        const original=sheet.pixels.slice();
        expect(visualSanitary(sheet,polygon)).toBe(object==='wc');
        expect(original.every((p,i)=>p===sheet.pixels[i])).toBe(true);
      }
    }
  });
  it('declines empty, truncated or malformed input',()=>{
    for(const a of [[],[255],Array(224).fill(0),Array(224).fill(NaN),Array(224).fill(-1)])
      expect(bowlScore(a)).toBeLessThan(.88);
    const {sheet,polygon}=drawing(14,'wc');
    expect(visualSanitary({...sheet,width:400},polygon)).toBe(false);
  });
  it('keeps new labels tentative, localized and separate from user examples',()=>{
    const polygon=[{x:20,y:20},{x:30,y:20},{x:30,y:30},{x:20,y:30}];
    const pin={number:1,title:'Example',status:'open',x:25,y:25};
    const mem={version:0,revisions:[]};
    for(const area of [{clue:'closed',sanitary:true},{clue:'door',wet:true}] as const){
      const shape:Interior={...area,polygon,x:25,y:25};
      const a:PlanAnalysis={width:500,height:500,features:[],lines:[],zones:[],interiors:[shape]};
      const {features,pinRooms}=locateWithPins(a,mem,[pin]);
      const rows=(['fr','en','es'] as const).map(lang=>suggestZones(a,mem,features,[pin],lang)[0]);
      expect(rows.every(r=>r.inferred&&r.candidate&&!r.confirmed&&!r.learned)).toBe(true);
      expect(new Set(rows.map(r=>r.id)).size).toBe(1);
      expect(new Set(rows.map(r=>r.label)).size).toBe(3);
      expect(suggestZones(a,{version:1,revisions:[{feature:rows[0],action:'reject'}]},[],[pin],'fr')).toEqual([]);
      expect(pinRooms[0].room).toBeUndefined();
      expect(forQuestion(a)).not.toHaveProperty('interiors');
    }
  });
});
