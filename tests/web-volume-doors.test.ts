import {describe,expect,it} from 'vitest';
import {doorSpans,openDoors,parallelSpans} from '../vercel-app/app/web/plan-reserve-workspace/volume-doors';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

function symbol(angle=0,mode='door',gap=false){
  const width=1600,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const pt=(t:number,d:number)=>({x:(400.5+c*t-s*d)*100/width,y:(200.5+s*t+c*d)*100/height});
  const wall={a:pt(-25,0),b:pt(62,0)};
  for(let col=300;col<500;col++)for(let row=100;row<300;row++){
    const t=(col-400)*c+(row-200)*s,d=(row-200)*c-(col-400)*s;
    const theta=Math.atan2(t,d),r=Math.hypot(t,d);
    const jamb=Math.abs(t-18)<1.1&&d>0&&d<=10.5;
    const leaf=Math.abs(t)<.95&&d>0&&d<=18.5;
    const stroke=Math.abs(d)<1.4&&(!gap||t<=0||t>=18);
    const arc=theta>0&&theta<1.6&&Math.abs(r-18)<.75&&
      (mode==='continuous'||theta<.36||theta>.55&&theta<.98||theta>1.21);
    if((mode!=='leaf'&&leaf)||(mode!=='arc'&&arc)||(mode!=='jamb'&&jamb)||stroke)pixels[row*width+col]=0xff171717;
  }
  const level:VolumeLevel={id:'a',label:'L',width,height,rooms:[],pins:[],structuralWalls:[wall],
    footprints:[[pt(-50,-45),pt(85,-45),pt(85,65),pt(-50,65)]]};
  return {sheet:{width,height,pixels},wall,level,pt};
}
describe('Swing evidence on both open and closed wall traces',()=>{
  it.each([0,.31,-.42,Math.PI/2])('recognises solid arcs despite small contrast changes at %s',angle=>{
    const {sheet,wall}=symbol(angle,'continuous');
    for(let i=0;i<sheet.pixels.length;i++){
      const shade=(sheet.pixels[i]===0xffffffff?224:34)+i%17;
      sheet.pixels[i]=0xff000000|shade*0x010101;
    }
    for(const segment of [wall,{a:wall.b,b:wall.a}]){
      const found=doorSpans(sheet,segment);
      expect(found).toHaveLength(1);
      expect(Math.abs((found[0].hi-found[0].lo)*87-18)).toBeLessThan(3);
    }
    expect(openDoors(sheet,[wall])).toEqual([]);
  });
  it.each(['door','continuous'])('identifies each existing gap only once (%s)',mode=>{
    const {sheet,wall,pt}=symbol(.23,mode,true);
    const walls=[{a:wall.a,b:pt(0,0)},{a:pt(18,0),b:wall.b}];
    for(const traces of [walls,walls.map(({a,b})=>({a:b,b:a})).reverse()]){
      const result=openDoors(sheet,traces);
      expect(result).toHaveLength(1);
      const {a,b}=result[0];
      expect(Math.hypot((a.x-b.x)*16,(a.y-b.y)*5)).toBeCloseTo(18,-1);
    }
    expect(openDoors(sheet,[...walls,wall])).toEqual([]);
  });
  it('does not cut a second swing into a solid wall beside a clear opening',()=>{
    const {sheet,pt}=symbol(0,'continuous',true);
    for(let y=198;y<=202;y++){
      sheet.pixels.fill(0xffffffff,y*sheet.width+375,y*sheet.width+400);
      sheet.pixels.fill(0xff171717,y*sheet.width+400,y*sheet.width+480);
    }
    const a=pt(-1,0),b=pt(62,0);
    for(const segment of [{a,b},{a:b,b:a}]){
      expect(doorSpans(sheet,segment)).toEqual([]);
      expect(parallelSpans(sheet,segment)).toEqual([]);
    }
  });
  it.each(['arc','leaf','jamb'])('preserves unlabelled gaps missing the %s',mode=>{
    const {sheet,wall,pt}=symbol(.23,mode,true);
    expect(openDoors(sheet,[{a:wall.a,b:pt(0,0)},{a:pt(18,0),b:wall.b}])).toEqual([]);
  });
  it.each([false,true])('rejects a cupboard swing backed by a filled partition, gap %s',gap=>{
    const {sheet,wall,pt}=symbol(0,'continuous',gap);
    for(let y=187;y<=198;y++)sheet.pixels.fill(0xff171717,y*sheet.width+399,y*sheet.width+420);
    expect(doorSpans(sheet,wall)).toEqual([]);
    expect(openDoors(sheet,[{a:wall.a,b:pt(0,0)},{a:pt(18,0),b:wall.b}])).toEqual([]);
  });
});
describe('Interior doors hidden by a continuous stroke',()=>{
  it.each([0,.28,-.45,Math.PI/2])('opens just the measured passage in either direction at angle %s',angle=>{
    const {sheet,wall,level}=symbol(angle);
    for(const segment of [wall,{a:wall.b,b:wall.a}]){
      const source={...level,structuralWalls:[segment]};
      const found=doorSpans(sheet,segment);
      expect(found).toHaveLength(1);
      expect((found[0].hi-found[0].lo)*87).toBeCloseTo(18,-1);
      const out=auditVolume(sheet,source);
      expect(out.report.issues).toEqual([{kind:'door',status:'corrected',count:1}]);
      expect(out.level.structuralWalls).toHaveLength(2);
      expect(out.level.structuralWalls![0].a).toEqual(segment.a);
      expect(out.level.structuralWalls![1].b).toEqual(segment.b);
      expect(out.level.doors).toEqual([{a:out.level.structuralWalls![0].b,b:out.level.structuralWalls![1].a}]);
      expect(source.structuralWalls).toEqual([segment]);
      expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
      const floor=prepareVolumes([out.level],'a');
      const [view]=projectVolumes(floor,initialCamera,550,340,'a',false);
      expect(view.doors).toHaveLength(1);
      expect(view.openings).toHaveLength(0);
    }
  });
  it.each(['arc','leaf','jamb'])('keeps an ambiguous stroke without the %s',part=>{
    const {sheet,level}=symbol(0,part);
    const out=auditVolume(sheet,level);
    expect(out.level).toBe(level);
    expect(out.report.repaired).toEqual(0);
  });
  it('preserves both external and courtyard boundaries and the floor of a staircase',()=>{
    const {level,pt,sheet}=symbol();
    for(const extra of [
      {footprints:[[pt(-50,0),pt(85,0),pt(85,65),pt(-50,65)]]},
      {footprints:[...level.footprints!,[pt(7,-4),pt(7,-2),pt(10,-2),pt(10,-4)]]},
      {stairs:[[pt(4,1),pt(14,1),pt(14,45),pt(4,45)]]},
    ]){
      const source={...level,...extra};
      expect(auditVolume(sheet,source).level).toBe(source);
    }
  });
  it('reports the site without cutting when a conflicting interpretation is flagged',()=>{
    const {sheet,level}=symbol();
    const out=auditVolume(sheet,level,{watch:['door']});
    expect(out.level).toBe(level);
    expect(out.report.issues).toEqual([{kind:'door',status:'review',count:1}]);
    expect(out.report.sites?.[0].kind).toBe('door');
    expect(auditVolume(sheet,level,{conservative:true}).level).toBe(level);
  });
  it('does not draw a glazed pane or a solid wall over the threshold',()=>{
    const pixels=new Uint8ClampedArray(100*100*4);
    const mesh=lightBuffer(100,100,pixels,30,Math.PI/4,false,true);
    mesh.doorway({x:20,y:60},{x:70,y:60},6);
    mesh.finish();
    expect(pixels[4*(48*100+45)+3]).toBe(0);
    expect(pixels[4*(48*100+22)+3]).toBe(255);
    expect(pixels[4*(60*100+45)+3]).toBe(255);
  });
});

describe('Close inspection of interior symbols',()=>{
  it('distinguishes existing interior swings from corrections and rejects courtyard entrances',()=>{
    const {sheet,level,wall,pt}=symbol(.23,'continuous',true);
    const walls=[{a:wall.a,b:pt(0,0)},{a:pt(18,0),b:wall.b}];
    const input={...level,structuralWalls:walls};
    const out=auditVolume(sheet,input);
    expect(out.level.structuralWalls).toBe(walls);
    expect(out.report.repaired).toBe(0);
    expect(out.level.doors).toBeUndefined();
    expect(out.level.passages).toHaveLength(1);
    expect(auditVolume(sheet,out.level).level.passages).toHaveLength(1);
    const hole=[pt(4,-4),pt(4,-1),pt(10,-1),pt(10,-4)];
    expect(auditVolume(sheet,{...input,footprints:[...input.footprints!,hole]}).level.passages).toBeUndefined();
    expect(auditVolume(sheet,input,{watch:['door']}).level.passages).toBeUndefined();
  });
  it('cuts coincident strokes without double-counting a door',()=>{
    const {sheet,level,wall,pt}=symbol();
    const out=auditVolume(sheet,{...level,structuralWalls:[wall,{a:pt(-20,0),b:pt(53,0)}]});
    const single=auditVolume(sheet,level).level;
    expect(out.level.doors).toHaveLength(1);
    expect(out.level.doors).toEqual(single.doors);
    // Keep the entire measured opening and just one wall on either side.
    expect(out.level.structuralWalls).toHaveLength(2);
    expect(out.level.structuralWalls).toEqual(single.structuralWalls);
    expect(out.report.issues).toEqual([{kind:'door',status:'corrected',count:1},
      {kind:'wall',status:'corrected',count:2}]);
  });
  it('keeps an opening centered across rotation, zoom and split-view resizing',()=>{
    const {sheet,level}=symbol();
    const floors=prepareVolumes([auditVolume(sheet,level).level],'a');
    for(const [w,h,yaw,zoom] of [[320,510,0,3],[780,420,72,8],[1100,680,-135,12]]){
      const [scene]=projectVolumes(floors,{...initialCamera,yaw,zoom},w,h,'a',false,false,
        {id:'a',kind:'doors',index:0});
      const {a,b}=scene.doors[0];
      expect((a.x+b.x)/2).toBeCloseTo(w/2);
      expect((a.y+b.y)/2).toBeCloseTo(h/2);
    }
    const base=projectVolumes(floors,initialCamera,300,300,'a',false);
    expect(projectVolumes(floors,initialCamera,300,300,'a',false,false,{id:'a',kind:'doors',index:9})).toEqual(base);
  });
});

describe('Second reading of a complex sheet with no interior swings',()=>{
  function rooms(mode:string){
    const {sheet,level,pt}=symbol(0,mode);
    const walls=[{a:pt(-25,2.7),b:pt(62,2.7)},...Array.from({length:11},(_,i)=>({a:pt(-28+6*i,41),b:pt(-28+6*i,50)}))];
    const rooms=Array.from({length:4},(_,i)=>({kind:'room' as const,id:'r'+i,label:'room',...pt(i*10,20),polygon:level.footprints![0]}));
    const beds=[0,24].map(x=>[pt(x,22),pt(x+8,22),pt(x+8,38),pt(x,38)]);
    return {sheet,input:{...level,rooms,beds,structuralWalls:walls}};
  }
  it('re-reads a thin offset swing while keeping its wall and the source geometry aligned',()=>{
    const {sheet,input}=rooms('continuous');
    const out=auditVolume(sheet,input);
    expect(out.report.coverage?.secondPass).toBe(true);
    expect(out.level.doors).toHaveLength(1);
    expect(out.level.doors![0].a.y).toBeCloseTo(input.structuralWalls[0].a.y);
    expect(input.structuralWalls).toHaveLength(12);
    expect(auditVolume(sheet,input,{watch:['door']}).level.doors).toBeUndefined();
  });
  it('does not silently approve a furnished floor with no recognised access or reconstruct doors by count',()=>{
    const {sheet,input}=rooms('arc');
    const out=auditVolume(sheet,input);
    expect(out.report.coverage).toMatchObject({secondPass:true,interior:0});
    expect(out.report.issues).toContainEqual({kind:'door',status:'review',count:1});
    expect(out.report.remaining).toBeGreaterThan(0);
    expect(out.level.structuralWalls).toBe(input.structuralWalls);
    expect(out.level.doors).toBeUndefined();
  });
});

it('rechecks the sheet after removing a false tub rim, with vetoes for openings and user feedback',()=>{
  const pt=(x:number,y:number)=>({x:x/2,y:y/2});
  const lip={a:pt(64,53),b:pt(88,53)};
  const pixels=new Uint32Array(40000).fill(0xffffffff);
  for(const y of [41,53])pixels.fill(0xff000000,200*y+64,200*y+89);
  pixels[47*200+76]=0xff000000;
  const sheet={pixels,width:200,height:200};
  const input:VolumeLevel={id:'a',label:'L',width:200,height:200,rooms:[],pins:[],structuralWalls:[lip],
    footprints:[[pt(10,10),pt(190,10),pt(190,190),pt(10,190)]],
    baths:[[pt(60,40),pt(60,54),pt(92,54),pt(92,40)]]};
  const out=auditVolume(sheet,input);
  expect(out.report.issues).toContainEqual({kind:'sanitary',status:'corrected',count:1});
  expect(out.level.structuralWalls).toEqual([]);
  expect(auditVolume(sheet,out.level).report.repaired).toBe(0);
  expect(auditVolume(sheet,input,{watch:['sanitary']}).level.structuralWalls).toEqual([lip]);
  expect(auditVolume(sheet,{...input,openings:[lip]}).level.structuralWalls).toEqual([lip]);
});

function cornerFixture(skip:string){
  const width=2000,height=160,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(t:number,d:number)=>({x:(70.5+t)*100/width,y:(80.5+d)*100/height});
  const wall={a:point(-32,0),b:point(1,0)};
  for(let t=-40;t<10;t++)for(let d=-26;d<32;d++){
    const angle=Math.atan2(-t,d),radius=Math.hypot(t,d);
    const arc=Math.abs(radius-20)<=.72&&angle>0&&angle<1.6&&
      (angle<.38||angle>.54&&angle<.98||angle>1.17);
    const ink=Math.abs(d)<=1&&t<=1||skip!=='leaf'&&t>=0&&t<=3&&d>=0||
      skip!=='return'&&t>=-23&&t<=-20&&d<0&&d>-24||skip!=='arc'&&arc;
    if(ink)pixels[(80+d)*width+70+t]=0xff111111;
  }
  return {sheet:{width,height,pixels},wall};
}

it.each(['','arc','return','leaf'])('requires the complete dashed swing and opposing jamb at a wall corner (%s)',skip=>{
  const {sheet,wall}=cornerFixture(skip);
  for(const segment of [wall,{a:wall.b,b:wall.a}]){
    const spans=doorSpans(sheet,segment);
    expect(spans).toHaveLength(skip?0:1);
    if(!skip)expect(Math.abs((spans[0].hi-spans[0].lo)*33-20)).toBeLessThan(2);
  }
});

describe('Paired arcs at interior doors',()=>{
  function drawing(pair:'adjoining'|'opposed',omit='',angle=0){
    const width=2000,height=180,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const c=Math.cos(angle),s=Math.sin(angle);
    const pt=(t:number,d:number)=>({x:(100.5+t*c-d*s)*100/width,y:(80.5+t*s+d*c)*100/height});
    for(let x=-56;x<=56;x++)for(let y=-56;y<=56;y++){
      const t=x*c+y*s,d=y*c-x*s;
      const base=Math.abs(d)<1.25;
      let mark=base;
      if(pair==='adjoining'){
        const divider=Math.abs(t)<2.4&&d>0&&d<=28;
        const arc=Math.abs(Math.hypot(Math.abs(t)-2,d)-14)<.73&&Math.abs(t)>=2&&d>=0;
        mark||=divider&&omit!=='divider'||arc&&(omit!=='arc'||t<0);
        if(omit==='access'&&d>2&&d<14)mark=true;
      }else{
        const ray=Math.abs(t)<.85&&Math.abs(d)<=14.5;
        const arc=t>0&&Math.abs(Math.hypot(t,d)-14)<.73;
        mark||=arc&&(omit!=='arc'||d>0)||ray&&omit!=='leaf';
        if(omit==='access'&&t>=0&&t<14&&Math.abs(d)<6)mark=true;
      }
      if(mark)pixels[(80+y)*width+100+x]=0xff111111;
    }
    const sheet={width,height,pixels},wall={a:pt(-40,0),b:pt(40,0)};
    const split=[{a:wall.a,b:pt(0,0)},{a:pt(14,0),b:wall.b}];
    return {sheet,wall,split,pt};
  }
  it.each([0,.23,Math.PI/2])('keeps the divider and both jambs between adjacent doors (%s)',angle=>{
    const {sheet,wall}=drawing('adjoining','',angle);
    for(const segment of [wall,{a:wall.b,b:wall.a}]){
      const cuts=doorSpans(sheet,segment);
      expect(cuts).toHaveLength(2);
      expect(cuts[0].hi).toBeLessThan(.5);
      expect(cuts[1].lo).toBeGreaterThan(.5);
      for(const {lo,hi} of cuts)expect(Math.abs(80*(hi-lo)-14)).toBeLessThan(2);
    }
  });
  it.each([0,.23,Math.PI/2])('locates an opposed swing once, whether the gap is traced or open (%s)',angle=>{
    const {sheet,wall,split}=drawing('opposed','',angle);
    const cuts=doorSpans(sheet,wall);
    expect(cuts).toHaveLength(1);
    expect(Math.abs((cuts[0].hi-cuts[0].lo)*80-14)).toBeLessThan(2);
    expect(openDoors(sheet,split)).toHaveLength(1);
    expect(openDoors(sheet,[wall,...split])).toEqual([]);
  });
  it.each(['divider','arc','access'])('leaves the enclosure intact without the %s',missing=>{
    const {sheet,wall}=drawing('adjoining',missing);
    expect(doorSpans(sheet,wall)).toEqual([]);
  });
  it.each(['leaf','arc','access'])('rejects a partial opposed swing without the %s',missing=>{
    const {sheet,wall,split}=drawing('opposed',missing);
    expect(doorSpans(sheet,wall)).toEqual([]);
    expect(openDoors(sheet,split)).toEqual([]);
  });
});

describe('Sills between offset wall faces',()=>{
  it.each([0,.31,Math.PI/2])('registers a single existing passage on the printed sill (%s)',angle=>{
    const {sheet,pt}=symbol(angle,'continuous');
    const walls=[{a:pt(-25,-4),b:pt(0,-4)},{a:pt(18,4),b:pt(62,4)}];
    const gaps=openDoors(sheet,walls);
    expect(gaps).toHaveLength(1);
    const {a,b}=gaps[0],mid=pt(9,0);
    expect(Math.hypot((a.x+b.x-2*mid.x)*8,(a.y+b.y-2*mid.y)*2.5)).toBeLessThan(2);
    expect(openDoors(sheet,[...walls,{a:pt(0,0),b:pt(18,0)}])).toEqual([]);
  });
  it.each(['arc','jamb','leaf','sill'])('does not extrapolate a missing %s across a shift',part=>{
    const {sheet,pt}=symbol(0,part,part==='sill');
    expect(openDoors(sheet,[{a:pt(-25,-4),b:pt(0,-4)},{a:pt(18,4),b:pt(62,4)}])).toEqual([]);
  });
});
