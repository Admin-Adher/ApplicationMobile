import {describe,expect,it} from 'vitest';
import {adjacentInteriors} from '../lib/copilot/plan-infill';
import {forQuestion,locateWithPins,suggestZones,type PlanAnalysis,type PlanFeature} from '../lib/copilot/plan-intelligence';

function drawing(gap=10,detail=true){
  const width=1000,height=800;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,w:number,h:number,ink=0xff000000){
    for(let i=y;i<y+h;i++)pixels.fill(ink,i*width+x,i*width+x+w);
  }
  paint(300,300,100,3);paint(300,397,100,3);
  paint(300,300,3,100);paint(397,300,3,100);
  if(gap)paint(300,340,3,gap,0xffffffff);
  if(detail)for(let y=320;y<=375;y+=10)paint(316,y,65,2,0xffb0b0b0);
  const known:PlanFeature[]=[];
  function room(x:number,y:number,w:number,h:number){
    const id='unit-'+known.length;
    const point=(i:number,j:number)=>({x:i/10,y:j/8});
    const polygon=[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
    known.push({...point(x+w/2,y+h/2),kind:'room',label:'Unit U'+known.length,id,polygon});
  }
  room(300,220,100,80);room(400,300,80,100);room(300,400,100,80);
  for(let i=0;i<6;i++)room(100+110*i,80,95,85);
  return {sheet:{width,height,pixels},known};
}

describe('Infill between printed rooms',()=>{
  it('only suggests the unnamed space and preserves the original drawing and memberships',()=>{
    const {sheet,known}=drawing();
    const before=sheet.pixels.slice();
    const interiors=adjacentInteriors(sheet,known);
    expect(interiors).toHaveLength(1);
    expect(interiors[0]).toMatchObject({clue:'closed',supplement:true,x:35,y:43.75});
    expect(sheet.pixels.every((x,i)=>x===before[i])).toBe(true);
    const plan:PlanAnalysis={width:1000,height:800,lines:[],features:known,interiors,zones:[]};
    const mem={version:0,revisions:[]};
    const pins=[{id:'one',number:1,title:'Example',status:'open' as const,x:35,y:43.75}];
    const {features,pinRooms}=locateWithPins(plan,mem,pins);
    expect(pinRooms[0].room).toBeUndefined();
    const suggestions=suggestZones(plan,mem,features,pins,'fr');
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({candidate:true,pins:[1]});
    expect(suggestions[0].inferred).not.toBe(true);
    expect(forQuestion(plan)?.interiors).toBeUndefined();
  });
  it('rejects closed boxes, open sides and empty cells',()=>{
    for(const {sheet,known} of [drawing(0),drawing(30),drawing(10,false)]){
      expect(adjacentInteriors(sheet,known)).toEqual([]);
    }
  });
  it('requires independently labelled neighbours, excludes overlays and rejects invalid pixels',()=>{
    const {sheet,known}=drawing();
    expect(adjacentInteriors(sheet,[])).toEqual([]);
    expect(adjacentInteriors(sheet,known.slice(1))).toEqual([]);
    expect(adjacentInteriors(sheet,known.map((f,i)=>({...f,label:'Table '+i})))).toEqual([]);
    expect(adjacentInteriors(sheet,known.map(f=>({...f,candidate:true})))).toEqual([]);
    expect(adjacentInteriors(sheet,known.map(f=>({...f,reference:'overlay'})))).toEqual([]);
    expect(adjacentInteriors({...sheet,pixels:new Uint32Array(0)},known)).toEqual([]);
  });

  it('does not turn a schedule, interrupted grid or repeated reference into a room',()=>{
    for(const mode of ['grid','split','reference']){
      const {sheet,known}=drawing();
      for(let y=303;y<397;y++)for(let x=303;x<397;x++){
        if(mode==='grid'&&(y%12<2||x%20<2))sheet.pixels[y*sheet.width+x]=0xff000000;
        if(mode==='split'&&x>=349&&x<=352)sheet.pixels[y*sheet.width+x]=0xff000000;
      }
      if(mode==='reference')for(const feature of known)feature.id='same';
      expect(adjacentInteriors(sheet,known)).toEqual([]);
    }
  });

  it('can use nearby coded leader points only with enough independent neighbours',()=>{
    const {sheet,known}=drawing();
    const points=known.map((f,i)=>({...f,label:'Office S'+(i+1),polygon:undefined})) as PlanFeature[];
    Object.assign(points[0],{x:35,y:37});
    Object.assign(points[1],{x:40.5,y:43.75});
    Object.assign(points[2],{x:35,y:50.5});
    expect(adjacentInteriors(sheet,points)).toHaveLength(1);
    expect(adjacentInteriors(sheet,points.slice(1))).toEqual([]);
    points[0].polygon=known[0].polygon;
    expect(adjacentInteriors(sheet,points.filter((_,i)=>i!==2))).toHaveLength(1);
    const duplicate=points.map(f=>({...f,label:'Office S4'}));
    expect(adjacentInteriors(sheet,duplicate)).toEqual([]);
    const cutting=points.map(f=>({...f}));
    cutting[0].polygon=[{x:33,y:30},{x:36,y:30},{x:36,y:39},{x:33,y:39}];
    expect(adjacentInteriors(sheet,cutting)).toEqual([]);
  });
  it('only offers a possible outline for one untouched, uncoded mention',()=>{
    const {sheet,known}=drawing();
    const text:PlanFeature={id:'hint',kind:'room',x:35,y:43.75,label:'Waiting area'};
    expect(adjacentInteriors(sheet,[...known,text])[0]).toMatchObject({outlineFor:'hint',supplement:true});
    for(const entry of [{...text,confirmed:true},{...text,label:'Waiting area N6'},{...text,originalPoint:{x:1,y:1}}]){
      expect(adjacentInteriors(sheet,[...known,entry])).toEqual([]);
    }
    expect(adjacentInteriors(sheet,[...known,text,{...text,id:'other'}])).toEqual([]);
  });

  it('only accepts a shared primary wall around a single coded neighbour',()=>{
    const {sheet,known}=drawing();
    const points=known.filter((_,i)=>i!==2).map(p=>({...p,polygon:undefined})) as PlanFeature[];
    Object.assign(points[0],{x:35,y:37});
    Object.assign(points[1],{x:40.5,y:43.75});
    const p={x:35,y:31,polygon:known[0].polygon,clue:'closed' as const};
    expect(adjacentInteriors(sheet,points)).toEqual([]);
    expect(adjacentInteriors(sheet,points,[p])).toHaveLength(1);
    expect(adjacentInteriors(sheet,points,[{...p,supplement:true}])).toEqual([]);
    expect(adjacentInteriors(sheet,[...points,{...points[0],x:32,id:'other'}],[p])).toEqual([]);
  });
});
