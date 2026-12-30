import {describe,expect,it} from 'vitest';
import {traceSeating} from '../vercel-app/app/web/plan-reserve-workspace/volume-seating';

type Change='two pillows'|'plain rectangles'|'no return'|'no table'|'broken frame'|'single strip';
const slab=[{x:0,y:0},{x:100,y:0},{x:100,y:100},{x:0,y:100}];
const empty={sofas:[],armchairs:[],lowTables:[],sideTables:[],rugs:[]};
function drawing(size:number,turn=false,mirror=false,reverse=false,change?:Change){
  const n=300,pixels=new Uint32Array(n*n).fill(0xffffffff);
  for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const u=.5+(x-150)*(mirror?-1:1)/size,v=.34+(y-150)*(reverse?-1:1)/size;
    const rect=(l:number,b:number,r:number,t:number)=>u>l&&u<r&&v>b&&v<t;
    const frame=rect(-.013,-.04,1.013,.406)||rect(-.013,0,.365,.69);
    const back=rect(0,-.027,1,.027)&&(change==='single strip'||u<.35||u>.368);
    const chaise=change!=='no return'&&rect(0,.04,.35,.675)&&(u<.065||v>.285);
    const seat=rect(.37,.04,1,.39)&&(u<.415||v>.25||change==='broken frame'&&u>.93);
    const breach=change==='broken frame'&&v>.22&&v<.3&&u>.93;
    const pillows=[.21,.53,.85].some((center,i)=>{
      if(i===1&&change==='two pillows')return false;
      const a=(u-center)/.075,b=(v-.169)/.064;
      return change==='plain rectangles'?Math.max(Math.abs(a),Math.abs(b))<1:a*a+b*b<1;
    });
    const table=change!=='no table'&&rect(.49,.49,.89,.71)&&!rect(.502,.502,.878,.698);
    if(frame&&!back&&!seat&&!chaise&&!pillows&&!breach||table)pixels[turn?x*n+y:y*n+x]=0xffaaaaaa;
  }
  return {width:n,height:n,pixels};
}

describe('Sectional sofa and matching low table',()=>{
  it.each([[120,false,false,false],[160,false,true,true],[150,true,false,true],[140,true,true,false]] as const)
    ('keeps the common seat depth facing the measured table, scale %i turn %s mirror %s reverse %s',
      (size,turn,mirror,reverse)=>{
        const result=traceSeating(drawing(size,turn,mirror,reverse),[slab],[]);
        expect(result.sofas).toHaveLength(1);
        expect(result.lowTables).toHaveLength(1);
        const [back,,front]=result.sofas[0],table=result.lowTables[0][0];
        const across=(p:typeof back)=>turn?p.y:p.x;
        const along=(p:typeof back)=>(turn?p.x:p.y)*(reverse?-1:1);
        expect(Math.abs(across(front)-across(back))*3).toBeCloseTo(size,-1);
        expect(along(front)).toBeGreaterThan(along(back));
        expect(along(table)).toBeGreaterThan(along(front));
        expect((along(front)-along(back))*3/size).toBeLessThan(.45);
      });
  it.each(['two pillows','plain rectangles','no return','no table','broken frame','single strip'] as const)
    ('ignores ambiguous furniture with %s',change=>{
      expect(traceSeating(drawing(120,false,false,false,change),[slab],[])).toEqual(empty);
    });
  it.each([false,true])('measures two back-to-back sets independently, one damaged=%s',damaged=>{
    const top=drawing(120,false,true,true);
    const bottom=drawing(120,false,false,false,damaged?'two pillows':undefined);
    const sheet=drawing(120);
    sheet.pixels.fill(0xffffffff);
    sheet.pixels.set(top.pixels.subarray(50*300,200*300));
    sheet.pixels.set(bottom.pixels.subarray(100*300,250*300),150*300);
    const inset=slab.map(p=>({x:10+.8*p.x,y:12+.76*p.y}));
    const result=traceSeating(sheet,[inset],[]);
    expect(result.sofas).toHaveLength(damaged?1:2);
    expect(result.lowTables).toHaveLength(result.sofas.length);
    expect(result.sofas[0][0].y).toBeGreaterThan(result.sofas[0][3].y);
    if(!damaged)expect(result.sofas[1][0].y).toBeLessThan(result.sofas[1][3].y);
  });
  it('rejects groups when the table lies above a void in the slab',()=>{
    const hole=[{x:48,y:54},{x:72,y:54},{x:72,y:70},{x:48,y:70}];
    expect(traceSeating(drawing(120),[slab,hole],[])).toEqual(empty);
  });
});
