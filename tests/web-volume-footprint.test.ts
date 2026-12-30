import { describe, expect, it } from 'vitest';
import type { PlanFeature, Point } from '../lib/copilot/plan-intelligence';
import { readVolumeRaster, volumeFootprint, volumeSupportedRooms } from '../vercel-app/app/web/plan-reserve-workspace/volume-footprint';
import { insideRoom } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const analysis = {width:400,height:400,features:[],lines:[]};
function rectangle(left:number,top:number,right:number,bottom:number):Point[] {
  return [{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}];
}
function room(left:number,top:number,right:number,bottom:number):PlanFeature {
  return {id:'r',label:'',kind:'room',x:(left+right)/2,y:(top+bottom)/2,polygon:rectangle(left,top,right,bottom)};
}
function drawing() {
  const width=400,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function stroke(x:number,y:number,length:number,depth:number) {
    for(let row=4*y;row<4*(y+depth);row++) pixels.fill(0xff000000,row*width+4*x,row*width+4*(x+length));
  }
  function outline(l:number,t:number,r:number,b:number) {
    stroke(l,t,r-l,1);
    stroke(l,b-1,r-l,1);
    stroke(l,t,1,b-t);
    stroke(r-1,t,1,b-t);
  }
  const raster={width,height,pixels};
  const get=(...rooms:PlanFeature[])=>volumeFootprint(raster,analysis,rooms);
  return {stroke,outline,get,raster};
}
const covered=(rings:Point[][],x:number,y:number)=>rings.filter(ring=>insideRoom({x,y},ring)).length%2===1;

describe('Slab derived from the printed wall network',()=>{
  it('joins contiguous rooms with their actual walls and preserves a re-entrant corner',()=>{
    const {outline,get}=drawing();
    outline(10,10,40,40);
    outline(39,10,70,40);
    outline(10,39,40,75);
    const rooms=[room(11,11,39,39),room(40,11,69,39),room(11,40,39,74)];
    const rings=get(...rooms);
    expect(rings).toHaveLength(1);
    expect(covered(rings,39.5,23)).toBe(true);
    expect(covered(rings,55,60)).toBe(false);
    expect(rooms.every(p=>covered(rings,p.x,p.y))).toBe(true);
  });
  it('keeps an inner courtyard void even inside one accepted perimeter',()=>{
    const {outline,get}=drawing();
    outline(10,10,80,80);
    outline(30,30,60,60);
    const rings=get(room(11,11,79,29),room(11,61,79,79),room(11,29,29,61),room(61,29,79,61));
    expect(rings).toHaveLength(2);
    expect(covered(rings,20,45)).toBe(true);
    expect(covered(rings,45,45)).toBe(false);
  });
  it('does not use axes, labels, a border or a title block to join detached wings',()=>{
    const {outline,get,stroke}=drawing();
    outline(1,1,99,99);
    outline(71,75,99,99);
    outline(10,15,37,48);
    outline(50,15,80,48);
    stroke(5,30,90,.25);
    stroke(36,20,14,.25);
    const rings=get(room(11,16,36,47),room(51,16,79,47),{...room(72,76,98,98),kind:'label'});
    expect(rings).toHaveLength(2);
    expect(covered(rings,42,30)).toBe(false);
    expect(covered(rings,77,80)).toBe(false);
    expect(covered(rings,35,25)).toBe(true);
    expect(covered(rings,64,25)).toBe(true);
  });
  it('does not turn a sheet frame, a missing wall or an unverified room into an envelope',()=>{
    const {outline,get,stroke}=drawing();
    outline(2,2,98,98);
    const r=room(21,21,49,49);
    expect(get(r)).toEqual([]);
    stroke(20,20,1,30);
    stroke(49,20,1,30);
    stroke(20,20,30,1);
    expect(get(r)).toEqual([]);
    stroke(20,49,30,1);
    expect(get()).toEqual([]);
    expect(get({...r,axis:true})).toEqual([]);
    expect(get({...r,polygon:undefined})).toEqual([]);
  });
  it('supports independent sloping suites without extruding an unsubstantiated grid rectangle',()=>{
    const {raster,stroke}=drawing();
    function suite(x:number,y:number):PlanFeature {
      const room:PlanFeature={id:'sloping',label:'',kind:'room',x,y,polygon:[
        {x:x-10,y},{x,y:y-10},{x:x+10,y},{x,y:y+10},
      ]};
      for (let j=0;j<400;j++) for(let i=0;i<400;i++) {
        const d=Math.abs(i-4*x)+Math.abs(j-4*y);
        if (d>=40 && d<=45) raster.pixels[j*400+i]=0xff000000;
      }
      return room;
    }
    const a=suite(25,36), b=suite(65,36), falseLabel=room(17,21,78,53);
    stroke(2,34,94,.25);
    stroke(2,38,94,.25);
    const confirmed={...room(77,70,83,79),confirmed:true as const};
    expect(volumeSupportedRooms(raster,analysis,[a,b,falseLabel,confirmed])).toEqual([a,b,confirmed]);
    expect(volumeSupportedRooms(undefined,analysis,[a,b,falseLabel])).toEqual([a,b,falseLabel]);
    const rings=volumeFootprint(raster,analysis,[a,b]);
    expect(rings).toHaveLength(2);
    expect(covered(rings,25,36)).toBe(true);
    expect(covered(rings,65,36)).toBe(true);
    expect(covered(rings,35,46)).toBe(false);
    expect(covered(rings,45,36)).toBe(false);
    expect(rings.every(r=>r.length<=512)).toBe(true);
  });
  it('keeps a terrace adjacent to its rooms while discarding unrelated closed marks',()=>{
    const {outline,raster}=drawing();
    outline(10,10,40,40);
    outline(10,39,40,52);
    outline(70,80,85,90);
    const rooms=[room(11,11,39,39)];
    const terraces=[room(11,40,39,51),room(71,81,84,89)].map(({x,y,polygon})=>({
      x,y,polygon,clue:'closed' as const,terrace:true as const,
    }));
    const contours=volumeFootprint(raster,{...analysis,interiors:terraces},rooms);
    expect(contours).toHaveLength(1);
    expect(covered(contours,25,47)).toBe(true);
    expect(covered(contours,77,85)).toBe(false);
    expect(rooms).toHaveLength(1);
  });
  it('rejects mismatched and out-of-range rasters and never opens a remote URL',async()=>{
    const {outline,raster}=drawing();
    const r=room(31,21,59,59);
    outline(30,20,60,60);
    expect(volumeFootprint(undefined,analysis,[r])).toEqual([]);
    expect(volumeFootprint(raster,{...analysis,height:300},[r])).toEqual([]);
    expect(volumeFootprint({...raster,width:399},analysis,[r])).toEqual([]);
    expect(volumeFootprint(raster,analysis,[room(-1,15,63,62)])).toEqual([]);
    expect(await readVolumeRaster('https://example.invalid/plan.jpg')).toBeUndefined();
    expect(await readVolumeRaster('data:image/svg+xml,test')).toBeUndefined();
  });
});

describe('Mixed orthogonal and rotated rooms',()=>{
  it('repairs a notch on the slab only with a matching closed contour and preserves a manual edit',()=>{
    const {stroke,raster}=drawing();
    stroke(10,10,30,1);
    stroke(10,39,30,1);
    stroke(10,10,1,30);
    stroke(39,10,1,12);
    stroke(39,25,1,15);
    const door=room(11,11,39,39);
    door.polygon!.splice(2,0,{x:39,y:20},{x:30,y:20},{x:30,y:27},{x:39,y:27});
    const diagonal={...room(60,55,75,74),id:'wing',polygon:[{x:60,y:60},{x:70,y:55},{x:75,y:68},{x:65,y:74}]};
    const clue={x:25,y:25,clue:'door' as const,polygon:door.polygon};
    const extra={x:25,y:25,clue:'closed' as const,polygon:rectangle(11,11,39,39)};
    const floor=(interiors:(typeof clue|typeof extra)[])=>volumeFootprint(raster,{...analysis,interiors},[door,diagonal]);
    const original=JSON.stringify(door);
    expect(covered(floor([clue]),35,24)).toBe(false);
    expect(covered(floor([clue,extra]),35,24)).toBe(true);
    expect(covered(floor([clue,extra]),45,24)).toBe(false);
    expect(covered(floor([clue,{...extra,polygon:rectangle(14,11,48,39)}]),35,24)).toBe(false);
    expect(JSON.stringify(door)).toBe(original);
    door.confirmed=true;
    expect(covered(floor([clue,extra]),35,24)).toBe(false);
  });
});
