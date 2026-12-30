import {describe,expect,it} from 'vitest';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';
const polygon=[{x:10,y:10},{x:90,y:10},{x:90,y:90},{x:10,y:90}];
const zone={polygon,terrace:true as const,clue:'closed' as const,x:50,y:50};
function fixture(frame=true,disc=true,rotate=false){
  const pixels=new Uint32Array(160*160).fill(0xffffffff);
  for(let x=0;x<160;x++)for(let y=0;y<160;y++){
    const cushion=x>=44&&x<=61&&y>=60&&y<=99&&(x===44||x===61||y===60||y===99);
    const border=frame&&x>=40&&x<=61&&y>=56&&y<=103&&(x===40||x===61||y===56||y===103);
    const circle=disc&&Math.abs(Math.hypot(x-73,y-90)-5)<.64;
    if(cushion||border||circle)pixels[rotate?x*160+y:y*160+x]=0xffbbbbbb;
  }
  return {pixels,width:160,height:160};
}
describe('Paired terrace symbols',()=>{
  it.each([true,false])('keeps the measured table and cushion once, transposed=%s',rotate=>{
    const scene=traceOutdoor(fixture(true,true,rotate),[zone,zone]);
    expect(scene.loungers).toHaveLength(1);
    expect(scene.tables).toHaveLength(1);
    const [a,b]=scene.loungers[0];
    expect(rotate?a.y:a.x).toBeLessThan(rotate?b.y:b.x);
  });
  it('rejects a square cabinet in place of a round side table',()=>{
    const s=fixture(true,false);
    for(let i=68;i<=78;i++)for(let j=85;j<=95;j++)if(i===68||i===78||j===85||j===95)
      s.pixels[j*160+i]=0xffbbbbbb;
    expect(traceOutdoor(s,[zone]).loungers).toEqual([]);
  });
  it('rejects a plain rectangle, a missing table, a non-terrace or a mismatched sheet',()=>{
    for(const s of [fixture(false),fixture(true,false),{...fixture(),width:64}]){
      expect(traceOutdoor(s,[zone])).toEqual({loungers:[],tables:[]});
    }
    expect(traceOutdoor(fixture(),[{...zone,terrace:undefined}]).tables).toEqual([]);
  });
});

describe('Unlabelled balconies',()=>{
  const pt=(x:number,y:number)=>({x:x/3,y:y/3});
  const glass={a:pt(75,170),b:pt(227,170)};
  const slab=[pt(70,50),pt(230,50),pt(230,228),pt(70,228)];
  function balcony(chairs=true,coffee=true){
    const pixels=new Uint32Array(300*300).fill(0xffffffff);
    for(let x=0;x<300;x++)for(let y=0;y<300;y++){
      const rect=(l:number,t:number,r:number,b:number)=>x>=l&&x<=r&&y>=t&&y<=b&&
        (x===l||x===r||y===t||y===b);
      if(rect(84,181,101,220)||rect(80,177,101,224)||(coffee&&rect(110,187,125,214))||
        Math.abs(Math.hypot(x-194,y-200)-10)<.65||
        (chairs&&(rect(174,196,183,205)||rect(205,196,214,205))))pixels[y*300+x]=0xffbbbbbb;
    }
    return {pixels,width:300,height:300};
  }
  it('places each seat once facing the measured table, even with repeated glazing',()=>{
    const result=traceOutdoor(balcony(),[],[glass,glass],[slab]);
    expect(result.loungers).toHaveLength(1);
    expect(result.coffeeTables).toHaveLength(1);
    expect(result.tables).toHaveLength(1);
    expect(result.chairs).toHaveLength(2);
    const [left,right]=result.chairs!;
    expect(left[0].x).toBeLessThan(left[1].x);
    expect(right[0].x).toBeGreaterThan(right[1].x);
  });
  it('requires four printed sides when an annotation cuts across the low table',()=>{
    const marked=balcony();
    // The label and the open notch remove exactly the same number of
    // clear pixels. Only the marked table retains its straight left edge.
    for(let y=195;y<=206;y++)marked.pixels.fill(0xff333333,y*300+114,y*300+122);
    const result=traceOutdoor(marked,[],[glass],[slab]);
    expect(result.coffeeTables).toHaveLength(1);
    expect(result.loungers).toHaveLength(1);
    expect(result.tables).toHaveLength(1);
    expect(result.chairs).toHaveLength(2);
    const notched=balcony();
    for(let y=195;y<=206;y++){
      notched.pixels[y*300+110]=0xffffffff;
      notched.pixels[y*300+118]=0xff333333;
      if(y===195||y===206)notched.pixels.fill(0xff333333,y*300+110,y*300+118);
    }
    expect(traceOutdoor(notched,[],[glass],[slab]).loungers).toEqual([]);
  });
  function annotated(kind:'label'|'divider'|'inside'|'notch'){
    const sheet=balcony();
    // A diagonal line of type cuts through an otherwise closed table.
    // The ink extends beyond one side and varies along the seating axis.
    const from=kind==='inside'?110:103;
    for(let x=from;x<=125;x++){
      const y=kind==='divider'?200:199+Math.floor((x-110)/5);
      sheet.pixels[y*sheet.width+x]=0xff333333;
      if(x%3!==0)sheet.pixels[(y+1)*sheet.width+x]=0xff333333;
    }
    if(kind==='notch')for(let y=191;y<199;y++)sheet.pixels[y*sheet.width+110]=0xffffffff;
    return sheet;
  }
  it('recovers the whole setting once when text divides the low table',()=>{
    const found=traceOutdoor(annotated('label'),[],[glass,glass],[slab]);
    expect(found.coffeeTables).toHaveLength(1);
    expect(found.loungers).toHaveLength(1);
    expect(found.tables).toHaveLength(1);
    expect(found.chairs).toHaveLength(2);
  });
  it('measures a divided table in the rotated axes of the glazing',()=>{
    const source=annotated('label'),{width,height}=source;
    const angle=Math.PI/24,u=Math.cos(angle),v=Math.sin(angle);
    const turn=({x,y}:{x:number;y:number})=>({
      x:50+(x-50)*u-(y-50)*v,y:50+(x-50)*v+(y-50)*u,
    });
    const pixels=new Uint32Array(width*height).fill(0xffffffff);
    for(let i=0;i<source.pixels.length;i++){
      const x=i%width+.5-width/2,y=Math.floor(i/width)+.5-height/2;
      const a=Math.floor(width/2+x*u+y*v),b=Math.floor(height/2+y*u-x*v);
      if(a>=0&&a<width&&b>=0&&b<height)pixels[i]=source.pixels[b*width+a];
    }
    const edge={a:turn(glass.a),b:turn(glass.b)};
    const found=traceOutdoor({width,height,pixels},[],[edge],[slab.map(turn)]);
    expect(found.coffeeTables).toHaveLength(1);
    const [a,b]=found.coffeeTables![0];
    expect((b.y-a.y)/(b.x-a.x)).toBeCloseTo(v/u);
    expect(found.loungers).toHaveLength(1);
    expect(found.tables).toHaveLength(1);
    expect(found.chairs).toHaveLength(2);
  });
  it.each(['inside','divider','notch'] as const)('does not rejoin a doubtful %s pattern',kind=>{
    expect(traceOutdoor(annotated(kind),[],[glass],[slab])).toEqual({loungers:[],tables:[]});
  });
  it('requires a projecting slab and separate supporting symbols',()=>{
    expect(traceOutdoor(balcony(),[],[],[slab]).loungers).toEqual([]);
    expect(traceOutdoor(balcony(),[],[glass],[]).loungers).toEqual([]);
    expect(traceOutdoor(balcony(false),[],[glass],[slab]).tables).toEqual([]);
    expect(traceOutdoor(balcony(true,false),[],[glass],[slab]).loungers).toEqual([]);
    expect(traceOutdoor(balcony(),[],[glass],[polygon]).loungers).toEqual([]);
  });
});
