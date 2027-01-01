import {describe,expect,it} from 'vitest';
import type {PlanAnalysis} from '../lib/copilot/plan-intelligence';
import {clearAisle,restoreBoundary} from '../vercel-app/app/web/plan-reserve-workspace/volume-boundary';
import {checkCourt} from '../vercel-app/app/web/plan-reserve-workspace/volume-court-check';
import {insideRoom,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {auditVolume,type VolumeReport} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';

function court(dx=0){
  const width=1000,height=700,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(u:number,v:number)=>({x:(u+dx)*100/width,y:v*100/height});
  const rect=(l:number,t:number,r:number,b:number)=>[p(l,t),p(r,t),p(r,b),p(l,b)];
  const line=(u:number,v:number,r:number,b:number)=>({a:p(u,v),b:p(r,b)});
  const paint=(l:number,t:number,r:number,b:number,c=0xff000000)=>{
    for(let i=t;i<=b;i++)pixels.fill(c,i*width+l+dx,i*width+r+dx+1);
  };
  paint(177,187,682,191);paint(177,488,682,492);paint(679,187,682,492);
  paint(79,200,80,480);paint(80,199,177,200);paint(80,479,177,480);
  const deck=rect(80,200,170,480);
  const main=[p(174,184),p(690,184),p(690,496),p(675,496),p(675,470),p(615,470),p(615,496),p(174,496)];
  const voidRing=rect(210,240,240,285).reverse();
  const level:VolumeLevel={id:'a',label:'',pins:[],width,height,
    envelope:{kind:'garden',width:15,length:30,depth:2,pool:12,terrace:5,annex:4},
    rooms:[{kind:'room',id:'r',label:'A',...p(110,300),polygon:rect(100,220,140,460)}],
    structuralWalls:[line(200,190,680,190),line(180,490,610,490),line(608,468,681,468),line(680,190,680,468)],
    sliders:[200,440].flatMap(x=>[line(x,193,x,270),line(x,410,x,488)]),
    footprints:[main,voidRing,deck],decks:[deck],terracePools:[[p(100,460),p(100,220),p(140,220),p(140,460)]]};
  const analysis:PlanAnalysis={width,height,features:[],lines:[]};
  const report:VolumeReport={checked:20,remaining:1,repaired:1,issues:[
    {kind:'outline',status:'review',count:1},{kind:'door',status:'corrected',count:1}],
    sites:[{kind:'outline',status:'review',...p(110,300)},{kind:'door',status:'corrected',...p(490,300)}]};
  return {sheet:{width,height,pixels},level,analysis,report,p,paint,rect,line,voidRing};
}

describe('Measured perimeter and final floor audit',()=>{
  it.each([0,105])('joins paving with no seam, retaining the recess and inner void at offset %i',offset=>{
    const {sheet,level,analysis,p,voidRing}=court(offset);
    const copy=JSON.stringify(level);
    const out=restoreBoundary(sheet,level,analysis);
    expect(out).not.toBe(level);
    const supported=(u:number,v:number)=>out.footprints!.reduce((inFloor,r)=>inFloor!==insideRoom(p(u,v),r),false);
    for(let u=90;u<200;u++)expect(supported(u,340)).toBe(true);
    expect(supported(230,260)).toBe(false);
    expect(supported(640,478)).toBe(false);
    expect(supported(300,185)).toBe(false);
    expect(out.footprints![1]).toBe(voidRing);
    expect(out.decks![0][0].x).toEqual(out.decks![0][3].x);
    expect(out.decks![0][0].x).toBeGreaterThan(out.decks![0][1].x);
    expect(restoreBoundary(sheet,out,analysis)).toBe(out);
    expect(JSON.stringify(level)).toBe(copy);
  });
  it.each(['gap','detached','recess','stairs','partial','extra-notch','unrelated'])('rejects uncertain geometry (%s)',reason=>{
    const {sheet,level,analysis,rect,paint,p}=court();
    if(reason==='gap')paint(126,195,139,210,0xffffffff);
    if(reason==='detached')level.footprints!.push(rect(760,240,780,300));
    if(reason==='recess')level.structuralWalls!.splice(2,1);
    if(reason==='stairs')level.stairs=[rect(280,300,340,315)];
    if(reason==='partial')analysis.partial=true;
    if(reason==='extra-notch')level.footprints![0].splice(1,0,p(300,184),p(300,234),p(350,234),p(350,184));
    if(reason==='unrelated')level.envelope=undefined;
    expect(restoreBoundary(sheet,level,analysis)).toBe(level);
  });
  it('only credits sites cleared by the same checks on the final geometry',()=>{
    const {sheet,level,analysis,report}=court();
    const out=checkCourt(sheet,level,analysis,report,{},auditVolume);
    expect(out.report.remaining).toBe(0);
    expect(out.report.repaired).toBe(2);
    expect(out.report.sites?.map(s=>s.status)).toEqual(['corrected','corrected']);
    expect(out.level.rooms).toBe(level.rooms);
    expect(out.level.pins).toBe(level.pins);
    expect(report.remaining).toBe(1);
  });
  it('retains the original report on a new issue, even at a different location',()=>{
    const {sheet,level,analysis,report,p}=court();
    const out=checkCourt(sheet,level,analysis,report,{},()=>({level,
      report:{checked:5,repaired:0,remaining:1,issues:[{kind:'wall',status:'review',count:1}],
        sites:[{kind:'wall',status:'review',...p(34,80)}]}}));
    expect(out.level).toBe(level);
    expect(out.report).toBe(report);
  });
  it('preserves active watches and manual confirmations',()=>{
    const {sheet,level,analysis,report}=court();
    expect(checkCourt(sheet,level,analysis,report,{watch:['outline']},auditVolume).level).toBe(level);
    level.rooms[0].confirmed=true;
    expect(checkCourt(sheet,level,analysis,report,{},auditVolume).level).toBe(level);
  });
  it.each(['clear','solid','no mark','no jamb'])('cuts a measured clear width only at matching jambs (%s)',mode=>{
    const {sheet,level,paint,p,line}=court();
    level.structuralWalls!.push(line(245,413,420,413));
    level.sliders=[200,440].map(x=>({...line(x,270,x,410),panels:5}));
    paint(245,410,290,416);
    if(mode!=='no jamb')paint(310,410,420,416);
    if(mode==='solid')paint(290,410,310,416);
    const mark=(x:number,y:number,text:string):[number,number,string]=>[p(x,y).x,p(x,y).y,text];
    const out=clearAisle(sheet,level,mode==='no mark'?[]:[mark(300,405,'MANTENER'),mark(300,399,'1.00')]);
    if(mode!=='clear')expect(out).toBe(level);
    else{
      expect(out.structuralWalls!.slice(-2)).toEqual([line(245,413,290,413),line(310,413,420,413)]);
      expect(out.doors).toBeUndefined();
    }
  });
});
