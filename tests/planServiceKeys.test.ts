import {describe,expect,it} from 'vitest';
import {sheetKey} from '../lib/copilot/trial/plan-pipe-key';
import {extractPlan} from '../lib/copilot/trial/plan-extract';
import {technicalSelection} from '../lib/copilot/trial/plan-technical-labels';
import {technicalLayerData} from '../lib/copilot/trial/plan-technical-layers';
import {technicalRuns} from '../lib/copilot/trial/plan-technical-network';
import {airDrawing,serviceDescription} from '../lib/copilot/trial/plan-service-description';

const view={width:1000,height:750,scale:1,transform:[1,0,0,1,0,0]};
const label=(str:string,x:number,y:number,width=40)=>({str,width,height:10,transform:[10,0,0,10,x,y]});
const tag=(text:string,x:number,y:number,w=24)=>({text,x,y,w,h:10,u:1,v:0});
const net=(label:string)=>({kind:'network',label});
const eq=(label:string)=>({kind:'equipment',label});
const path=(a:number,b:number,c:number,d:number)=>new Float32Array([0,a,b,1,c,d]);
function layer(name:string,paths:Float32Array[],titles:string[],key?:ReturnType<typeof sheetKey>){
  return technicalLayerData(view,{fnArray:[70,91,71],argsArray:[
    ['OC',{type:'OCG',id:'L'}],[20,paths],[],
  ]},{L:name},undefined,titles.map(t=>[90,95,t]),key).strokes;
}

describe('Drawing-specific abbreviations',()=>{
  it('requires repeated aligned rows and ignores unrelated codes on the same baseline',()=>{
    const marks=[tag('EGD',50,40),tag('Eau glacée départ',160,40,120),tag('OGR',50,65),
      tag('Eau glacée retour',160,64,120),tag('EF',500,40)];
    expect(sheetKey(marks.slice(0,2)).codes.size).toBe(0);
    for(const rows of [marks,marks.map(t=>({...t,x:750-t.y,y:t.x,u:0,v:1})).reverse()]){
      const key=sheetKey(rows);
      expect(key.codes.get('EGD')).toBe('Eau glacée départ');
      expect(key.codes.get('OGR')).toBe('Eau glacée retour');
      expect(key.codes.has('EF')).toBe(false);
      expect(layer('xref|CVC_OGR_PIPE',[path(20,50,45,50)],[],key)[0].label).toBe('OGR · Eau glacée retour');
      expect(layer('CVC_OGR_PIPE',[path(20,50,45,50)],[])).toEqual([]);
    }
  });
  it('never promotes an unqualified code or ambiguous definition to a direction',()=>{
    const read=(...names:string[])=>extractPlan(view,names.map((s,i)=>label(s,25+i*80,50+i*25))).features;
    expect(read('EGD','EGR','OGR','OGR DN80','SP','EF')).toEqual([]);
    const names=read('E.G.D. DN80','EGR DN80');
    expect(technicalSelection('EGR DN80',names)).toEqual([names[1]]);
    expect(technicalSelection('Où est le retour eau glacée DN80 ?',names)).toEqual([]);
    const rows=read('EGD = Eau glacée départ','OGR : Eau glacée retour','E.G.D. DN80','OGR DN80');
    expect(rows.map(f=>f.label)).toEqual(['E.G.D. DN80 · Eau glacée départ','OGR DN80 · Eau glacée retour']);
    expect(technicalSelection('Où est le retour d’eau glacée DN80 ?',rows)).toEqual([rows[1]]);
    expect(technicalSelection('départ eau glacée',rows)).toEqual([rows[0]]);
    expect(technicalSelection('OGR DN90',rows)).toEqual([]);
    expect(read('OGR : Eau glacée retour','OGR = Eau glacée départ','OGR DN80')).toEqual([]);
    expect(read('OGR DN80')).toEqual([]);
  });
  it('keeps printed inch fractions and mixed feed annotations separate from pipe runs',()=>{
    const items=extractPlan(view,['3/4" CW/HW',"2-1/2'' CW",'1/2" HW','2" HWR','3/4" HW BRANCH BELOW SINK','HW']
      .map((s,i)=>label(s,25+i*80,15+i*35))).features;
    expect(items).toHaveLength(4);
    expect(items.some(f=>f.polygon)).toBe(false);
    expect(technicalSelection('2-1/2″ CW',items)).toEqual([items[1]]);
    expect(technicalSelection('1/2" CW',items)).toEqual([]);
    expect(technicalSelection('1/2" HW',items)).toEqual([items[2]]);
    expect(technicalSelection('2" HWR',items)).toEqual([items[3]]);
  });
  it('does not count the examples in a repeated symbol table as sprinkler piping',()=>{
    const key=['FP-1','SYMBOLS AND DETAILS - FIRE PROTECTION'];
    const table=[24,21,19,25,41,33].map((w,n)=>path(20,10+n*10,20+w,10+n*10));
    const pipe=path(500,150,720,150);
    expect(layer('P-SPRK-PIPE',[pipe],['FP-1'])).toEqual([]);
    expect(layer('P-SPRK-PIPE',[pipe],key)).toEqual([]);
    expect(layer('P-SPRK-PIPE',[...table,pipe],key)).toMatchObject([{label:'Réseau incendie',a:{x:50}}]);
    for(const name of ['P-SPRK-PIPE-DEMO','P-SPRK-PIPE-TEXT','P-SPRK-PIPE-DIM','P-SPRK-HEAD'])
      expect(layer(name,[pipe],['FP-1','FIRE PROTECTION PLAN'])).toEqual([]);
  });
  it('keeps rounded end dashes only on a layer with a proven repeated cadence',()=>{
    const sequence=(widths:number[],y:number)=>{
      let x=2;
      return widths.map(w=>{const a={x,y};x+=w;const b={x,y};x+=.09;return {a,b,layer:'L',label:'Eau chaude'};});
    };
    const dots=sequence([.38,.09,.09,.28,.09,.09,.28,.09,.09,.38],2);
    const short=sequence([.35,.09,.09,.35],5);
    expect(technicalRuns(view,short)).toHaveLength(0);
    expect(technicalRuns(view,[...dots,...short])).toHaveLength(2);
    expect(technicalRuns(view,[...dots,...short.map(s=>({...s,layer:'M'}))])).toHaveLength(1);
    expect(technicalRuns(view,[...dots,...short.map(s=>({...s,label:'Eau froide'}))])).toHaveLength(1);
    expect(technicalRuns(view,[...dots,...short.map((s,i)=>i===1?{...s,b:{...s.b,y:5.03}}:s)])).toHaveLength(1);
  });
});

describe('Codes and meanings in the plan explorer',()=>{
  const rows=[net('450×200 SA'),net('200ø OA'),net('150Ø EA'),net('525x225 RA'),eq('FCU-1'),eq('FCU-2'),
    eq('EF-1'),eq('ERV-1'),eq('BD- 35 L/S'),eq('O.E.D.'),eq('FD'),eq('BDD'),eq('DHU-1'),eq('C- 150x150 - 22')];
  it('keeps hot/cold water, air roles and ambiguous equipment separate',()=>{
    expect(airDrawing(rows)).toBe(true);
    expect(rows.slice(0,4).map(f=>serviceDescription(f,'fr',true))).toEqual(['Soufflage','Air neuf','Extraction','Reprise']);
    expect(serviceDescription(rows[6],'fr',false)).toBe('');
    expect(serviceDescription(rows[6],'fr',true)).toBe('Ventilateur d’extraction');
    expect(serviceDescription(rows[8],'en',true)).toBe('Balancing damper');
    expect(serviceDescription(rows[9],'fr',true)).toBe('Extrémité de gaine ouverte');
    for(const f of rows.slice(10,13))expect(serviceDescription(f,'fr',true)).toContain('probable');
    expect(serviceDescription(rows[13],'es',true)).toBe('Terminal de ventilación');
    expect(serviceDescription({kind:'room',label:'FCU-1'},'fr',true)).toBe('');
    expect(serviceDescription(net('EGR DN80'),'fr',false)).toContain('confirmer');
  });
  it('allows questions by name without changing the source ID or number',()=>{
    expect(technicalSelection('Où est le ventilo-convecteur 2 ?',rows)).toEqual([rows[5]]);
    expect(technicalSelection('Où est le ventilo-convecteur 23 ?',rows)).toEqual([]);
    expect(technicalSelection('ventilateur d’extraction 1',rows)).toEqual([rows[6]]);
    expect(technicalSelection('gaine de soufflage',rows)).toEqual([rows[0]]);
    expect(technicalSelection('air neuf Ø200',rows)).toEqual([rows[1]]);
    expect(technicalSelection('Reprise',rows)).toEqual([rows[3]]);
  });
});

describe('Overlapping service codes and diameters',()=>{
  it('lets the local key override the ordinary parser in both directions',()=>{
    const read=(...names:string[])=>extractPlan(view,names.map((s,i)=>label(s,25+i*80,50+i*25))).features;
    const rows=read('EFS = Eau chaude sanitaire','25Ø EFS','EFS DN25');
    expect(rows.map(t=>t.label)).toEqual(['25Ø EFS · Eau chaude','EFS DN25 · Eau chaude']);
    expect(technicalSelection('eau froide DN25',rows)).toEqual([]);
    expect(technicalSelection('eau chaude DN25',rows)).toEqual([rows[1]]);
    expect(read('EFS = Eau chaude','EFS = Eau froide','EFS DN25','25Ø EFS')).toEqual([]);
    expect(read('E.G.R. = Eau glacée retour','EGR-DN25')[0].label).toBe('EGR-DN25 · Eau glacée retour');
  });
  it('distinguishes like-sized services and both ways of asking for a return',()=>{
    const rows=['EFS DN25','ECS DN25','RECS DN25','SPK DN25','EGD DN25 · Eau glacée départ','OGR DN25 · Eau glacée retour'].map(net);
    for(const [text,i] of [['eau froide',0],['eau chaude',1],['bouclage ECS',2],['réseau incendie',3],
      ['eau glacée de départ',4],['retour de l’eau glacée',5]] as const)
      expect(technicalSelection(text+' DN25',rows),text).toEqual([rows[i]]);
    expect(technicalSelection('départ et retour d’eau glacée',rows)).toEqual(rows.slice(4));
  });
  it('excludes the legend even when it defines the pipe layer itself',()=>{
    const key=sheetKey([tag('SPRK = Sprinkler piping',10,10)]);
    const samples=[24,21,19,25,41].map((w,n)=>path(20,10+n*10,20+w,10+n*10));
    expect(layer('P-SPRK-PIPE',samples,['FIRE PROTECTION PLAN','LEGEND'],key)).toEqual([]);
  });
  it('does not equate return grilles and return ducts, or BD and BDD',()=>{
    const rows=[eq('BD- 35 L/S'),eq('BDD'),eq('Grille de reprise CVC'),net('200Ø RA'),net('100Ø SA')];
    expect(technicalSelection('BD',rows)).toEqual([rows[0]]);
    expect(technicalSelection('grille de reprise',rows)).toEqual([rows[2]]);
    expect(technicalSelection('registres d’équilibrage',rows)).toEqual([rows[0]]);
  });
});

describe('Printed services without a dedicated layer',()=>{
  const marked=(count:number)=>Array.from({length:count},(_,i)=>[tag(i===0?'1¼':'1',100,45+i*60),
    tag('8-9',100,61+i*60)]).flat();
  const lines=Array.from({length:6},(_,i)=>path(50,53+i*60,150,53+i*60));
  const names=[tag('FIRE SPRINKLER FLOOR PLAN',240,20),...marked(6)];
  const dark={width:1000,height:750,pixels:new Uint32Array(750000).fill(0xff000000)};
  it('requires paired printed measurements, corroborating rows and visible paint',async()=>{
    const {printedPipes}=await import('../lib/copilot/trial/plan-printed-pipes');
    const ops={fnArray:[2,91],argsArray:[[1.8],[20,lines]]};
    const blank={...dark,pixels:new Uint32Array(750000).fill(0xffffffff)};
    expect(printedPipes(view,ops,dark,names)).toHaveLength(6);
    expect(printedPipes(view,ops,dark,names.slice(1))).toEqual([]);
    expect(printedPipes(view,ops,dark,names.slice(0,9))).toEqual([]);
    expect(printedPipes(view,ops,blank,names)).toEqual([]);
    const hidden={fnArray:[70,2,91,71],argsArray:[['OC',null],...ops.argsArray,[]]};
    expect(printedPipes(view,hidden,dark,names)).toEqual([]);
  });
  it('does not classify a generic head symbol as piping or read a hidden background',()=>{
    const read=(name:string,color:string,title:string)=>technicalLayerData(view,{
      fnArray:[70,58,91,71],argsArray:[['OC',{type:'OCG',id:'H'}],[color],[20,[path(20,30,190,30)]],[]]},
      {H:name,P:'SP-PIPE_E'},undefined,[[10,50,'SP-100.00'],[15,55,title]]).strokes;
    expect(read('SP-HEAD','#000000','SPRINKLER PLAN')).toHaveLength(1);
    expect(read('SP-HEAD','#dddddd','SPRINKLER PLAN')).toEqual([]);
    expect(read('SP-HEAD','#000000','FLOOR PLAN')).toEqual([]);
    expect(read('SP-HEAD-DEMO','#000000','SPRINKLER PLAN')).toEqual([]);
  });
  it('keeps printed directional codes as hints when the sheet has no key',()=>{
    const read=(...names:string[])=>extractPlan(view,names.map((s,i)=>label(s,25+i*80,50+i*25))).features;
    expect(read('ERSR, 200')).toEqual([]);
    const rows=read('ERSR, 200','ERSA, 200','CMT, 200','1 1/2"ø HW','3/4"ø HWR');
    expect(rows).toHaveLength(4);
    expect(technicalSelection('ERSR',rows)).toEqual([rows[0]]);
    expect(technicalSelection('3/4" HWR',rows)).toEqual([rows[3]]);
    expect(serviceDescription(rows[0],'fr',false)).toContain('probable');
  });
});
