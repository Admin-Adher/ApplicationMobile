import {describe,expect,it} from 'vitest';
import {slabSectors} from '../lib/copilot/plan-slab';
import {forQuestion,locateWithPins,suggestZones,withLocalAreas,type PlanAnalysis} from '../lib/copilot/plan-intelligence';

function sheet(cross=true,display=true) {
  const width=512,height=512,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const fnArray:number[]=[],argsArray:unknown[][]=[];
  const view={width,height,transform:[.5,0,0,.5,20,20]};
  const pct=(v:number)=>v*100/width;
  const lines:PlanAnalysis['lines']=[
    [pct(275),pct(230),'FFL +0.10'],[10,12,'EL -0.02'],[90,8,'N -0,25'],
    [pct(247),pct(245),'1.5%'],[pct(247),pct(265),'2 %'],
  ];
  function path(x:number,y:number,u:number,v:number,paint=true){
    fnArray.push(91);
    argsArray.push([20,[[0,(x-20)*2,(y-20)*2,1,(u-20)*2,(v-20)*2]]]);
    if(paint)for(let i=0;i<=100;i++){
      pixels[Math.floor(y+(v-y)*i/100)*width+Math.floor(x+(u-x)*i/100)]=0xff000000;
    }
  }
  // Two basins sharing a horizontal edge. A central cross and dashed
  // diagonals alone are insufficient without the visible outlines.
  for(const y of [240,260]){
    path(240,y,260,y,display);path(240,y+20,260,y+20,display);
    path(240,y,240,y+20,display);path(260,y,260,y+20,display);
    for(const s of [-1,1])for(let i=0;i<8;i++){
      const p=i*2.6,q=Math.min(20,p+1.8);
      path(240+p,y+10+s*(p-10),240+q,y+10+s*(q-10));
    }
    if(cross){path(249,y+10,251,y+10);path(250,y+9,250,y+11);}
  }
  const notch=[[240,210],[280,210],[280,255],[261,255],[261,239],[240,239]];
  const zones=[notch.map(([x,y])=>({x:pct(x),y:pct(y)}))];
  return {view,ops:{fnArray,argsArray},raster:{width,height,pixels},lines,zones,path,pct};
}

describe('Slab sectors are a technical review layer',()=>{
  it('uses the PDF frame, keeps a shared edge and only returns the original adjacent level contour',()=>{
    const {view,ops,raster,lines,zones}=sheet();
    const before=raster.pixels.slice();
    const result=slabSectors(view,ops,raster,lines,zones);
    expect(result.map(r=>r.kind)).toEqual(['slope','slope','level']);
    expect(result[0].polygon[2]).toEqual(result[1].polygon[1]);
    expect(result[2].polygon).toEqual(zones[0]);
    expect(raster.pixels.every((p,i)=>p===before[i])).toBe(true);
  });
  it('does not infer a slab from a crosshatch, invisible paths, missing vectors or a generic plan',()=>{
    for(const data of [sheet(false),sheet(true,false)]){
      const {view,ops,raster,lines,zones}=data;
      expect(slabSectors(view,ops,raster,lines,zones)).toEqual([]);
    }
    const {view,ops,raster,lines,zones}=sheet();
    expect(slabSectors(view,undefined,raster,lines,zones)).toEqual([]);
    expect(slabSectors(view,ops,raster,[],zones)).toEqual([]);
    raster.pixels.fill(0xffffffff);
    expect(slabSectors(view,ops,raster,lines,zones)).toEqual([]);
  });
  it('only adds repeated, visible level details with edge band, cross and nearby elevation',()=>{
    for(const mode of ['valid','single','open','no cross','no band','no level','clipped','offset']){
      const {view,ops,raster,lines,zones,path,pct}=sheet();
      for(const x of mode==='single'?[90]:[90,140]){
        path(x,320,x+14,320,mode!=='clipped');
        path(x+14,320,x+14,334);
        path(x+14,334,x,334);
        if(mode!=='open')path(x,334,x,320);
        if(mode!=='no band')path(x,332,x+14,332);
        if(mode!=='no cross'){
          const cx=x+(mode==='offset'?3:7);
          path(cx-1,333,cx+1,333);
          path(cx,332,cx,334);
        }
        if(mode!=='no level')lines.push([pct(x),pct(313),'EL +0.16']);
      }
      const result=slabSectors(view,ops,raster,lines,zones);
      expect(result.length,mode).toBe(mode==='valid'?5:3);
      if(mode!=='valid')continue;
      const analysis={width:view.width,height:view.height,lines,features:[],slab:result};
      const memory={version:0,revisions:[]};
      const pins=result.slice(3).map(({x,y},i)=>({number:i+1,x,y,status:'open',title:'Check'}));
      const {features,pinRooms}=locateWithPins(analysis,memory,pins);
      const review=suggestZones(analysis,memory,features,pins,'fr');
      expect(review.slice(3).map(f=>[f.kind,f.candidate,f.pins])).toEqual([['room',true,[]],['room',true,[]]]);
      expect(withLocalAreas(pinRooms,review)).toEqual(pinRooms);
      expect(forQuestion(analysis)).not.toHaveProperty('slab');
    }
  });
  it('keeps printed data, rejected areas and pin ownership separate from technical hypotheses',()=>{
    const {view,ops,raster,lines,zones}=sheet();
    const slab=slabSectors(view,ops,raster,lines,zones);
    const analysis={width:view.width,height:view.height,lines,features:[],slab};
    const memory={version:0,revisions:[]};
    const pins=slab.map(({x,y},i)=>({number:i+1,x,y,status:'open',title:'Check'}));
    const {features,pinRooms}=locateWithPins(analysis,memory,pins);
    const suggestions=suggestZones(analysis,memory,features,pins,'en');
    expect(suggestions.map(f=>f.kind)).toEqual(['network','network','room']);
    expect(suggestions.every(f=>f.candidate&&!f.inferred&&!f.pins.length)).toBe(true);
    expect(withLocalAreas(pinRooms,suggestions)).toEqual(pinRooms);
    expect(forQuestion(analysis)).not.toHaveProperty('slab');
    const without=suggestZones(analysis,{version:1,revisions:[{action:'reject',feature:suggestions[0]}]},features,pins,'es');
    expect(without.map(q=>q.id)).toEqual(suggestions.slice(1).map(q=>q.id));
    const registered={...suggestions[0],id:'registered',kind:'room' as const,candidate:undefined,reference:'detail'};
    expect(suggestZones(analysis,memory,[registered],pins,'fr').some(q=>q.id===suggestions[0].id)).toBe(false);
  });
});
