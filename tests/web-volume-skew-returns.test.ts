import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {skewReturns} from '../vercel-app/app/web/plan-reserve-workspace/volume-skew-returns';
import {refinePerimeters} from '../vercel-app/app/web/plan-reserve-workspace/volume-perimeter';

function fixture({angle=17,reverse=false,mirror=false,divider=false,broken=false,
  open=false,separated=false,continuation=true,blocked=false}={}){
  const width=298,height=274,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const r=angle*Math.PI/180,u=Math.cos(r),v=Math.sin(r),sign=mirror?-1:1;
  const at=(x:number,y:number)=>({x:(149+x*u-y*sign*v)*100/width,y:(136+x*v+y*sign*u)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>reverse?
    {a:at(X,Y),b:at(x,y)}:{a:at(x,y),b:at(X,Y)};
  const front=line(-46,0,36,0),side=line(36,0,36,73),stub=line(-46,-52,-46,-28);
  const door=line(-46,-28,-46,0);
  const doubled=line(-46,-4,42,4),across=line(3,-34,6.42,4),bridge=line(-43,-52,-46.8,0);
  const walls=[front,side,stub,doubled,across,bridge];
  for(let row=0;row<height;row++)for(let col=0;col<width;col++){
    const dx=col+.5-149,dy=row+.5-136;
    const x=dx*u+dy*v,y=(dy*u-dx*v)*sign;
    const band=Math.abs(y)<(separated?.65:5.1)&&x>=-47&&x<=36;
    const second=separated&&Math.abs(y+4-(x+46)*8/88)<.65;
    const support=Math.abs(x-36)<2&&y>=0&&y<74;
    const pier=Math.abs(x+46)<4&&y>=-54&&y< -28;
    const leaf=!open&&Math.abs(x+46)<(blocked?4:1.1)&&y>=-28&&y<=0;
    const mark=Math.abs(x-3-.09*(y+34))<(divider?2:.85)&&y> -35&&y<(continuation?23:4);
    if(band||second||support||pier||leaf||(divider&&mark))pixels[row*width+col]=0xff101010;
    else if(mark&&!broken)pixels[row*width+col]=0xff777777;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    footprints:[[at(-95,-72),at(95,-72),at(95,87),at(-95,87)]],doors:[door]};
  return {sheet:{width,height,pixels},level,front,side,stub,across,bridge,doubled,door,walls,line};
}

describe('Competing wall orientations in a rectangular wing',()=>{
  it.each([{angle:12},{angle:-27,mirror:true},{angle:36,reverse:true}])(
    'restores a detached corner only when both tips followed the removed stroke at $angle degrees',options=>{
      const {sheet,level,line,side}=fixture(options);
      const front=line(-46,0,34,0),echo=line(-46,-5,42,.4);
      const run=(openings:typeof side[])=>skewReturns(sheet,{...level,
        structuralWalls:[front,side,echo],openings});
      const [a,b]=run([]);
      expect(a).not.toBe(front);
      expect([a.a,a.b].some(p=>p===b.a||p===b.b)).toBe(true);
      expect(run([line(34,0,37,0)])).toEqual([front,side]);
    });
  it.each([{angle:17},{angle:-27,mirror:true},{angle:36,reverse:true}])(
    'retains the measured angled wall and both sides of the doorway at $angle degrees',options=>{
      const {sheet,level,front,side,stub,door,walls}=fixture(options);
      const result=skewReturns(sheet,level);
      expect(result).toEqual([front,side,stub]);
      expect(level.structuralWalls).toBe(walls);
      expect(level.doors).toEqual([door]);
      expect(skewReturns(sheet,{...level,structuralWalls:result})).toBe(result);
    });
  it.each([{divider:true},{continuation:false},{broken:true}])(
    'retains a real divider or an unverified grid line %#',options=>{
      const {sheet,level,across,doubled}=fixture(options);
      const result=skewReturns(sheet,level);
      expect(result).toContain(across);
      expect(result).not.toContain(doubled);
    });
  it('does not erase two genuinely separate wall strokes or a crossing on them',()=>{
    const {sheet,level,doubled,across}=fixture({separated:true});
    const result=skewReturns(sheet,level);
    expect(result).toContain(doubled);
    expect(result).toContain(across);
  });
  it.each([{open:true},{blocked:true}])('requires a thin leaf between the observed jambs %#',options=>{
    const {sheet,level,bridge}=fixture(options);
    expect(skewReturns(sheet,level)).toContain(bridge);
  });
  it('does not infer an opening or use a different end as a jamb',()=>{
    const {sheet,level,bridge,door,side}=fixture();
    for(const doors of [[],[{a:door.a,b:side.b}]]){
      expect(skewReturns(sheet,{...level,doors})).toContain(bridge);
    }
  });
  it('only removes a protruding second jamb that crosses the return into a basin corner',()=>{
    const {sheet,level,front,side,stub,door}=fixture();
    const at=(x:number,y:number)=>({
      x:front.a.x+(front.b.x-front.a.x)*(x+46)/82+(side.b.x-side.a.x)*y/73,
      y:front.a.y+(front.b.y-front.a.y)*(x+46)/82+(side.b.y-side.a.y)*y/73,
    });
    const jamb={a:at(31,0),b:at(36,0)},shadow={a:at(31,0.7),b:at(41,1.8)};
    const wall={a:at(36,-32),b:at(36,53)},opening={a:at(8,0),b:jamb.a};
    const basin=[at(41,2),at(41,14),at(49,14),at(49,2)];
    const base={...level,doors:[opening,door],structuralWalls:[stub,wall,jamb,shadow,{a:at(-56,43),b:at(30,43)}]};
    expect(skewReturns(sheet,base)).toContain(shadow);
    expect(skewReturns(sheet,{...base,basins:[basin]})).not.toContain(shadow);
    expect(skewReturns(sheet,{...base,basins:[basin],doors:[]})).toContain(shadow);
  });
  it('distinguishes a shorter counter from its structural backing only between two measured returns',()=>{
    const {sheet,level}=fixture();
    const p=(x:number,y:number)=>({x:x*100/sheet.width,y:y*100/sheet.height});
    const wall={a:p(80,90),b:p(223,90)},counter={a:p(126,95),b:p(174,95)};
    const left={a:p(124,90),b:p(124,164)},right={a:p(176,90),b:p(176,123)};
    const basin=(x:number)=>[p(x,95),p(x+12,95),p(x+12,103),p(x,103)];
    const base={...level,footprints:[[p(60,40),p(240,40),p(240,200),p(60,200)]],
      structuralWalls:[wall,counter,left,right],basins:[basin(134),basin(155)]};
    sheet.pixels.fill(0xffffffff);
    expect(skewReturns(sheet,base)).toContain(counter);
    sheet.pixels.fill(0xff111111,90*sheet.width+80,90*sheet.width+223);
    expect(skewReturns(sheet,base)).toEqual([wall,left,right]);
    expect(skewReturns(sheet,{...base,basins:[basin(134)]})).toContain(counter);
    expect(skewReturns(sheet,{...base,structuralWalls:[wall,counter,left]})).toContain(counter);
  });
  it('leaves invalid, unframed or unsupported geometry unchanged',()=>{
    const {sheet,level,walls}=fixture();
    expect(skewReturns({...sheet,width:0},level)).toBe(walls);
    expect(skewReturns({...sheet,pixels:new Uint32Array(sheet.pixels.length).fill(0xffffffff)},level)).toBe(walls);
    expect(skewReturns(sheet,{...level,footprints:[]})).toBe(walls);
    expect(skewReturns(sheet,{...level,footprints:[level.footprints![0].slice(0,3)]})).toBe(walls);
  });
});

describe('Independently printed inner returns',()=>{
  function read(gap:number,solid=false){
    const width=1632,height=900,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const at=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
    const rect=(x:number,y:number,w:number,h:number)=>[at(x,y),at(x+w,y),at(x+w,y+h),at(x,y+h)];
    const stroke=(x:number,y:number,w:number,h:number)=>{
      for(let j=y;j<=y+h;j++)pixels.fill(0xff111111,j*width+x,j*width+x+w+1);
    };
    stroke(298,150,solid?gap+4:4,270);
    stroke(298+gap,150,4,270);
    stroke(439,150,4,270);
    for(const y of [150,370,418])stroke(298,y,145,4);
    const inner={a:at(300+gap,152),b:at(300+gap,369)};
    const side={a:at(300,152),b:at(300,370)};
    const result=refinePerimeters({width,height,pixels},[rect(300,152,141,268),rect(540,152,120,240)],
      [inner,side],[{a:at(307,372),b:at(428,372)}],[],[],
      [326,407].map((x,i)=>({kind:'room',label:'',id:String(i),...at(x,222)})));
    expect(result.decks).toHaveLength(1);
    expect(result.walls).not.toContain(side);
    return result.walls.includes(inner);
  }
  it('keeps an existing long inner stroke across a pixel of mask drift and rejects single thick strokes',()=>{
    expect(read(9)).toBe(true);
    expect(read(10)).toBe(true);
    expect(read(9,true)).toBe(false);
  });
});
