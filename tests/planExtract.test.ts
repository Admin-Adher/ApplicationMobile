import { describe, expect, it } from 'vitest';
import { extractPlan } from '../lib/copilot/plan-extract';
import { locate } from '../lib/copilot/plan-intelligence';

const page={width:400,height:300,transform:[1,0,0,-1,0,300],scale:1};
const noPaths={fnArray:[],argsArray:[]};
function text(str:string,x:number,y:number,width=24) {
  return {str,width,height:10,transform:[10,0,0,10,x-width/2,300-y-3.6]};
}
function sheet() {
  const pixels=new Uint32Array(400*300).fill(0xffffffff);
  function stroke(x0:number,y0:number,x1:number,y1:number) {
    for(let y=y0;y<=y1;y++) for(let x=x0;x<=x1;x++) pixels[y*400+x]=0xff000000;
  }
  return {width:400,height:300,pixels,stroke};
}

describe('local plan extraction',()=>{
  it('uses the displayed crop and page rotation for text, and keeps numbered notes separate',()=>{
    const rotated={...page,transform:[0,1,1,0,-20,-10]};
    const tag={str:'CTA-9',width:20,height:10,transform:[0,10,-10,0,88.6,110]};
    const index=extractPlan(rotated,[tag,tag],noPaths);
    expect(index.lines).toEqual([[25,25,'CTA-9']]);
    expect(index.features[0]).toMatchObject({kind:'equipment',x:25,y:25,label:'CTA-9'});
    expect(index.features[0].confirmed).toBeUndefined();
    const notes=extractPlan(page,[text('52',30,20),text('Consultar el manual.',100,20)],noPaths);
    expect(notes.lines.map(line=>line[2])).toEqual(['52','Consultar el manual.']);
    expect(notes.features).toEqual([]);
  });

  it('links stacked room codes and keeps the original measured area in the index',()=>{
    const index=extractPlan(page,[
      text('12 m²',90,108),text('TALLER',90,82),text('B123',90,95),
      text('SALLE',240,60),text('DE RÉUNION',240,72),text('A10',240,86),
      text('CHAMBRE',240,170),text('C8',300,184),text('https://private.invalid/',300,210),
    ],noPaths);
    expect(index.features.map(f=>f.label)).toEqual(['TALLER B123','SALLE DE RÉUNION A10','CHAMBRE']);
    expect(index.lines[0][2]).toBe('12 m²');
    expect(JSON.stringify(index)).not.toContain('private.invalid');
  });

  it('keeps fragments of technical notes out of the room list',()=>{
    const index=extractPlan(page,[
      text('VENTILACIÓN DE',100,70),text('CUARTO DE',100,82),text('MÁQUINAS,',100,94),
      text('PLANTA DE CUBIERTA',350,100),text('SUITE PRINCIPAL',350,210),
    ],noPaths);
    expect(index.lines).toHaveLength(5);
    expect(index.features).toEqual([]);
  });

  it('counts only numbers enclosed by two opposed arcs in a transformed PDF form',()=>{
    const upper=[0,10,0,2,10,5.52285,5.52285,10,0,10,2,-5.52285,10,-10,5.52285,-10,0];
    const lower=[0,-10,0,2,-10,-5.52285,-5.52285,-10,0,-10,2,5.52285,-10,10,-5.52285,10,0];
    const numbers=[text('53',100,90,11),text('53',200,90,11)];
    const paths=(a:number[])=>[20,[a]];
    const count=(second:number[])=>extractPlan(page,numbers,{
      fnArray:[74,91,91,75],argsArray:[[[1,0,0,1,100,210]],paths(upper),paths(second),[]],
    }).features;
    expect(count(lower)).toMatchObject([{label:'53',kind:'symbol',x:25,y:30}]);
    expect(count(upper)).toEqual([]);
    const full=[...upper,...lower.slice(3),4];
    expect(extractPlan(page,numbers,{fnArray:[12,91],argsArray:[[1,0,0,1,100,210],paths(full)]}).features).toHaveLength(1);
  });

  it('traces an enclosed L-shaped room without filling the missing corner',()=>{
    const r=sheet();
    r.stroke(50,50,151,50); r.stroke(50,50,50,151); r.stroke(50,151,100,151);
    r.stroke(151,50,151,100); r.stroke(100,100,151,100); r.stroke(100,100,100,151);
    const index=extractPlan(page,[text('Kitchen',85,80)],noPaths,r);
    expect(index.features[0].polygon).toHaveLength(6);
    const [room]=locate(index,{version:0,revisions:[],metersPerWidth:40},[]);
    expect(room.area).toBeCloseTo(74,0);
    expect(room.length).toBeCloseTo(40,0);
    const ambiguous=extractPlan(page,[text('Kitchen',85,80),text('Office',75,130)],noPaths,r);
    expect(ambiguous.features.every(f=>!f.polygon)).toBe(true);
    r.pixels.fill(0xffffffff);
    expect(extractPlan(page,[text('Kitchen',85,80)],noPaths,r).features[0].polygon).toBeUndefined();
  });

  it('requires two edges before suggesting the common run of a network',()=>{
    const r=sheet(),items=[text('500×300 SA',200,150,50)];
    r.stroke(110,135,300,135);
    expect(extractPlan(page,items,noPaths,r).features[0].polygon).toBeUndefined();
    r.stroke(100,165,280,165);
    const index=extractPlan(page,items,noPaths,r);
    expect(index.features[0]).toMatchObject({kind:'network',polygon:[{x:27.5,y:50},{x:70,y:50}]});
  });

  it('marks empty scans and bounded Unicode payloads as partial without fabricating labels',()=>{
    expect(extractPlan(page,[],noPaths)).toMatchObject({partial:true,lines:[],features:[]});
    const many=Array.from({length:4000},(_,i)=>text('測'.repeat(390)+i,i/10,100));
    const index=extractPlan(page,many,noPaths);
    expect(index.partial).toBe(true);
    expect(index.lines.every(line=>line[2].length<=360)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(index.lines)).length).toBeLessThanOrEqual(90000);
  });
});
