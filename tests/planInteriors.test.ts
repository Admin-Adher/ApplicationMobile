import {describe,it,expect} from 'vitest';
import {classifyInteriors} from '../lib/copilot/plan-interiors';
import {extractPlan} from '../lib/copilot/plan-extract';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,sectorSummary,
  type PlanAnalysis,type PlanMemory,type PlanReview,type Interior} from '../lib/copilot/plan-intelligence';
import type {Fixture} from '../lib/copilot/plan-fixtures';

const mem:PlanMemory={version:0,revisions:[]};
const box=(x:number,y:number,d=6)=>[{x,y},{x:x+d,y},{x:x+d,y:y+d},{x,y:y+d}];
const space=box(10,10);
const bed:Fixture={kind:'bed',x:12,y:12,size:3};
const bed2:Fixture={...bed,x:14};
const pan:Fixture={kind:'wc',x:19,y:12,size:1};
const base:Interior={x:13,y:13,polygon:space,clue:'bed'};
const sheet:PlanAnalysis={width:500,height:500,features:[],lines:[],interiors:[base],zones:[space]};
const pin={number:1,status:'open',title:'Test',x:13,y:13};

describe('automatic local review of unlabelled drawings',()=>{
  it('finds an empty double-wall room on a scan before any marker exists',()=>{
    const width=400,height=300,pixels=new Uint32Array(width*height).fill(0xffffffff);
    for(const d of [0,3])for(let i=40+d;i<=130-d;i++){
      for(const q of [40+d,130-d]){pixels[i*width+q]=0xff000000;pixels[q*width+i]=0xff000000}
    }
    const a=extractPlan({width,height,transform:[1,0,0,1,0,0],scale:1},[],undefined,{width,height,pixels});
    expect(a.features).toEqual([]);
    expect(a.zones).toBeDefined();
    expect(suggestZones(a,mem,[],[],'en')).toMatchObject([{candidate:true,pins:[],label:'Unnamed space'}]);
    expect(forQuestion(a)).not.toHaveProperty('interiors');
    expect(forQuestion(a)).not.toHaveProperty('zones');
  });
  it('uses the interior of a real shape and rejects merged sleeping and sanitary zones',()=>{
    expect(classifyInteriors([space],[bed,bed2],1)).toMatchObject([{clue:'beds',polygon:space}]);
    expect(classifyInteriors([space],[bed,{...pan,x:11}],1).every(a=>!a.polygon)).toBe(true);
    expect(classifyInteriors([box(11,11,2)],[bed],1)[0].polygon).toBeUndefined();
    expect(classifyInteriors([space],[{...pan,x:12,kind:'bath',size:3}],1)[0].clue).toBe('bath');
  });
  it('distinguishes connecting doors, small adjoining spaces and independent rooms',()=>{
    const doors:Fixture[]=[13,16,19].map(x=>({kind:'door',x,y:10,size:2}));
    expect(classifyInteriors([box(13,10)],doors,1)[0].clue).toBe('lobby');
    const door:Fixture={kind:'door',x:16,y:13,size:2.5};
    const pair=[space,box(16.1,10)];
    const areas=classifyInteriors(pair,[door,pan],1);
    expect(areas.map(a=>a.clue)).toContain('annex');
    expect(classifyInteriors(pair,[pan],1).map(a=>a.clue)).not.toContain('annex');
  });
  it('never promotes a double vanity outline or a point to a measured or assigned room',()=>{
    const basins:Fixture[]=[11,13].map(x=>({kind:'basin',x,y:11,size:1}));
    const interiors=classifyInteriors([box(10.75,10,2.5)],basins,1);
    expect(classifyInteriors([space],basins,1)[0].clue).toBe('wash');
    const a={...sheet,zones:[],interiors};
    const only=classifyInteriors([],basins,1);
    expect(interiors).toEqual(only);
    expect(only).toEqual([{clue:'wash',x:12,y:11}]);
    const [local]=suggestZones(a,mem,[],[pin],'fr');
    expect(local.pins).toEqual([]);
    expect(local.polygon).toBeUndefined();
    const rows=locateWithPins(a,{...mem,metersPerWidth:100},[pin]).pinRooms;
    expect(withLocalAreas(rows,[local])[0].sector).toBeUndefined();
  });
  it('keeps printed labels, approved changes and registered boundaries ahead of guesses',()=>{
    const [f]=suggestZones(sheet,mem,[],[pin],'fr');
    const {id,label,kind,x,y,polygon}=f;
    const saved={id,label,kind,x,y,polygon};
    const revision:PlanReview={action:'correct',feature:saved};
    const memory={...mem,revisions:[revision]};
    const {features,pinRooms}=locateWithPins(sheet,memory,[pin]);
    expect(pinRooms[0].room?.confirmed).toBe(true);
    expect(suggestZones(sheet,memory,features,[pin],'fr')).toEqual([]);
    expect(suggestZones(sheet,mem,[{...saved,pins:[],polygon:undefined}],[],'en')).toEqual([]);
    const ref={...saved,id:'detail',reference:'axes',candidate:true as const};
    expect(suggestZones(sheet,{...mem,references:[ref]},[],[pin],'en').map(s=>s.id)).toEqual(['detail']);
    expect(suggestZones(sheet,{...mem,revisions:[{action:'reject',feature:saved}]},[],[pin],'es')).toEqual([]);
  });
  it('retains the localized clue in review only, including after a WebView round trip',()=>{
    const a=JSON.parse(JSON.stringify(sheet));
    const {features,pinRooms}=locateWithPins(a,mem,[pin]);
    expect(features).toEqual([]);
    const ids=new Set<string>();
    for(const lang of ['fr','es','en'] as const){
      const areas=suggestZones(a,mem,features,[pin],lang);
      expect(areas).toHaveLength(1);
      const [row]=withLocalAreas(pinRooms,areas);
      expect(row.room).toBeUndefined();
      expect(row.candidates).toHaveLength(0);
      expect(row.sector?.inferred).toBe(true);
      expect(sectorSummary(row,lang)).toContain(areas[0].label);
      ids.add(areas[0].id);
    }
    expect(ids.size).toBe(1);
    expect(forQuestion({...a,zones:undefined})).not.toHaveProperty('interiors');
    expect(pinRooms[0].sectors).toEqual([]);
  });
  it('keeps multiple options when a rounded marker could lie on both sides',()=>{
    const page={...sheet,interiors:[base,{...base,x:19,polygon:box(16.2,10)}]};
    const p={...pin,x:16};
    const areas=suggestZones(page,mem,[],[p],'fr');
    const [row]=withLocalAreas(locateWithPins(page,mem,[p]).pinRooms,areas);
    expect(row.sectors).toHaveLength(2);
    expect(row.sector).toBeUndefined();
    expect(row.room).toBeUndefined();
  });
});
