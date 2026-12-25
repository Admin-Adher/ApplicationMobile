import { describe, expect, it } from 'vitest';
import { comparePlans, locateWithPins, suggestZones, type PlanAnalysis, type PlanFeature,
  type PlanMemory, type Point } from '../lib/copilot/plan-intelligence';

const empty:PlanMemory={version:0,revisions:[]};
function rectangle(x:number,y:number,w=2,h=2):Point[]{
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}
function sheet(features:PlanFeature[]):PlanAnalysis{
  return {width:1600,height:900,lines:[],features};
}
const room:PlanFeature={id:'a',kind:'room',label:'Hall',x:3,y:3,polygon:rectangle(1,1,4,4)};
const lamp:PlanFeature={id:'b',kind:'equipment',label:'Lamp',x:5,y:3};
const pin={number:1,title:'Check',status:'open',x:5,y:3};

describe('Plan geometry during opening and comparison',()=>{
  it('keeps ambiguous walls, confirmed rooms and the pin review margin',()=>{
    const adjacent={...room,id:'c',label:'Room',x:7,polygon:rectangle(5,1,4,4)};
    const page=sheet([room,adjacent,lamp]);
    const shared=locateWithPins(page,empty,[pin]);
    expect(shared.features[2].room).toBeUndefined();
    expect(shared.pinRooms[0].room).toBeUndefined();
    expect(shared.pinRooms[0].candidates.map(f=>f.id)).toEqual(['a','c']);
    const reviewed=locateWithPins(page,{version:1,revisions:[{action:'confirm',feature:room}]},[]);
    expect(reviewed.features[2].room).toBe('Hall');
    const near=locateWithPins(sheet([room]),empty,[{...pin,x:5.2},{...pin,x:5.201}]);
    expect(near.pinRooms.map(r=>r.candidates.length)).toEqual([1,0]);
    const detail={...room,reference:'overlay'};
    const broad=locateWithPins(sheet([detail]),empty,[{...pin,x:5.69},{...pin,x:5.71}]);
    expect(broad.pinRooms.map(r=>r.candidates.length)).toEqual([1,0]);
  });

  it('keeps precise intersection checks in a concave outline and at touching edges',()=>{
    const bent={...room,polygon:[{x:1,y:1},{x:7,y:1},{x:7,y:2},{x:2,y:2},{x:2,y:7},{x:1,y:7}]};
    const page=sheet([bent]);
    page.interiors=[
      {x:4,y:4,polygon:rectangle(3,3),clue:'closed'},
      {x:8,y:2,polygon:rectangle(7,1),clue:'closed'},
      {x:6,y:4,polygon:rectangle(5,3),clue:'closed'},
    ];
    const {features}=locateWithPins(page,empty,[]);
    const propose=()=>suggestZones(page,empty,features,[],'fr').map(f=>f.x);
    expect(propose()).toEqual([4]);
    for(const p of bent.polygon)p.x+=20;
    expect(propose()).toEqual([4,8]);
  });

  it('avoids scanning each distant polygon for every proposal',()=>{
    let reads=0;
    const outlines=Array.from({length:80},(_,i)=>({...room,id:String(i),
      polygon:rectangle(i+1,1,.6).map(p=>({get x(){reads++;return p.x;},y:p.y}))}));
    const page=sheet(outlines);
    page.interiors=Array.from({length:40},(_,i)=>({x:i+1.3,y:11,polygon:rectangle(i+1,10,.6),clue:'closed'}));
    const {features}=locateWithPins(page,empty,[]);
    reads=0;
    expect(suggestZones(page,empty,features,[],'fr')).toHaveLength(40);
    expect(reads).toBeLessThan(80*4*4);
  });

  it('prioritizes exact matches then uses stable proximity ties and the original movement threshold',()=>{
    const item=(id:string,x:number):PlanFeature=>({...lamp,id,x});
    const left=[item('one',5),item('two',4),item('three',6.5),item('four',10),{...item('axis',8),axis:true as const}];
    const right=[item('a',4),item('b',6),item('c',4),item('d',10.5),item('extra',23)];
    const {common,added,moved,removed}=comparePlans(left,right);
    expect(common).toBe(2);
    expect(moved.map(({from,to})=>[from.id,to.id])).toEqual([['one','b'],['three','c']]);
    expect(added.map(f=>f.id)).toEqual(['extra']);
    expect(removed).toEqual([]);
  });

  it('normalizes each label once, including repeated accented labels',()=>{
    let reads=0;
    const make=(offset:number):PlanFeature[]=>Array.from({length:64},(_,i)=>({...lamp,
      id:String(i),x:i+(i%2)*offset,get label(){reads++;return offset?'lumiere':'Lumière';}}));
    expect(comparePlans(make(0),make(.5)).common).toBe(64);
    expect(reads).toBe(128);
  });
});
