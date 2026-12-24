import {describe,expect,it} from 'vitest';
import {technicalLayerData,technicalLayers,technicalStrokes} from '../lib/copilot/plan-technical-layers';
import type {Operators} from '../lib/copilot/plan-extract-vector';

const view={width:1000,height:500,transform:[1,0,0,1,0,0]};
type Instruction=[number,...unknown[]];
const stream=(...items:Instruction[]):Operators=>({fnArray:items.map(x=>x[0]),argsArray:items.map(x=>x.slice(1))});
const layer=(id:string):Instruction=>[70,'OC',{type:'OCG',id}];
const path=(...p:number[]):Instruction=>[91,20,[new Float32Array(p)]];
const light=path(0,100,100,1,104,100,1,104,104,1,100,104,1,100,100);
const line=path(0,100,100,1,104,100,1,104,107);
const lamp={'4R':'A-CLNG-LITE'};

describe('Visible PDF technical layers',()=>{
  it('uses the transformed position on the sheet and combines paths of one luminaire',()=>{
    const ops=stream([10],[12,1,0,0,1,20,10],layer('4R'),[69,'Span'],light,[71],
      path(0,101,101,1,103,101,1,103,103,1,101,103,1,101,101),[71],[11],light);
    expect(technicalLayers(view,ops,lamp)).toEqual([{kind:'equipment',label:'Luminaire',x:12.2,y:22.4}]);
    expect(technicalLayers(view,ops,{'4R':'File$0$A-CLNG-LITE'})).toHaveLength(1);
    expect(technicalLayers(view,ops,{'4R':'A-CLNG-LITE-LEGEND'})).toEqual([]);
  });
  it('ignores unresolved, hidden, clipped, white, blank or nontechnical content',()=>{
    const empty=stream(layer('4R'),light);
    expect(technicalLayers(view,empty)).toEqual([]);
    expect(technicalLayers(view,empty,{'4R':'A-WALL'})).toEqual([]);
    expect(technicalLayers(view,empty,lamp,{width:500,height:250,pixels:new Uint32Array(500*250).fill(0xffffffff)})).toEqual([]);
    for(const ops of [
      stream(layer('hidden'),layer('4R'),light),
      stream(layer('4R'),[70,'OC',{type:'OCMD'}],light),
      stream(layer('4R'),[9,[['CA',0]]],light),
      stream(layer('4R'),[58,'#ffffff'],light),
      stream(layer('4R'),[29],[91,28,[],[200,200,300,300]],light),
      stream(layer('4R'),[74,[1,0,0,1,0,0],[0,0,20,20]],light,[75]),
      stream(layer('4R'),[91,28,light[2]]),
    ])expect(technicalLayers(view,ops,lamp)).toEqual([]);
    expect(technicalLayerData(view,{fnArray:{length:1,get 0():number{throw Error('unused');}},argsArray:[]},{}).strokes).toEqual([]);
  });
  it('keeps linear services and layers distinct and only outputs actual segments',()=>{
    const cases=[
      ['P-CWTR-PIPE','Eau froide'],['P-HWTR','Eau chaude'],['P-SANR-PIPE','Évacuation sanitaire'],
      ['P-STRM','Eaux pluviales'],['P-GAS','Gaz'],['M-HVAC-DUCT-SA','Gaine de ventilation'],
      ['M-HWR','Chauffage'],['M-CHWS','Eau glacée'],['M-REFR-PIPE','Fluide frigorigène'],
      ['F-SPRN-PIPE','Réseau incendie'],['E-POWR-COND','Circuit électrique'],['T-DATA-CABL','Réseau VDI'],
      ['CHEMIN DE CÂBLES','Chemin de câbles'],['AIR COMPRIMÉ','Air comprimé'],
    ];
    const ops=stream(layer('s'),line,[71],layer('v'),line,[71],layer('d'),line,[71]);
    for(const [name,label]of cases){
      const names={s:name,v:'A-WALL',d:'P-SANR-FIXT'};
      expect(technicalStrokes(view,ops,names)).toEqual([
        {a:{x:10,y:20},b:{x:10.4,y:20},label,layer:'s'},
        {a:{x:10.4,y:20},b:{x:10.4,y:21.4},label,layer:'s'},
      ]);
      expect(technicalLayers(view,ops,names)).toEqual([]);
    }
  });
  it('does not count the same fixture group twice when a whole matched view is enlarged',()=>{
    const fixtures=Array.from({length:5},(_,i):Instruction=>{
      const x=50+i*15,y=50+(i%2)*18,d=i===0?8:5;
      return path(0,x,y,1,x+d,y,1,x+d,y+d,1,x,y+d,1,x,y,0,x+1,y+1,
        2,x+1,y+2,x+2,y+2,x+2,y+1,2,x+2,y+1,x+1,y+1,x+1,y+1,
        2,x+1,y+2,x+2,y+2,x+2,y+1,2,x+2,y+1,x+1,y+1,x+1,y+1);
    });
    const copied=(offset:number)=>stream(layer('d'),...fixtures,[10],[12,1.5,0,0,1.5,300,150],
      ...fixtures.slice(0,4),[12,1,0,0,1,offset,0],fixtures[4],[11],[71]);
    const names={d:'P-SANR-FIXT'};
    const fixed=technicalLayers(view,copied(0),names);
    expect(fixed).toHaveLength(5);
    expect(fixed.every(t=>t.label==='Appareil sanitaire'&&t.x>30)).toBe(true);
    expect(technicalLayers(view,copied(5),names)).toHaveLength(10);
  });
});

describe('Page-specific technical legend',()=>{
  it('only treats a circle on a lighting layer as an occupancy sensor if the referenced key agrees',()=>{
    const circle=path(0,100,100,2,100,99,101,98,102,98,2,103,98,104,99,104,100,
      2,104,101,103,102,102,102,2,101,102,100,101,100,100);
    const ops=stream(layer('4R'),circle);
    const labels=(key:string,x=11)=>technicalLayers(view,ops,lamp,undefined,[
      [82,88,'503'],[88,88,'SENSOR DE OCUPACIÓN'],[x,21,key],
    ]).map(f=>f.label);
    expect(labels('503')).toEqual(['Capteur de présence']);
    expect(labels('502')).toEqual(['Luminaire']);
    expect(labels('503',30)).toEqual(['Luminaire']);
  });
  it('keeps an ordinary mechanical box distinct from an access panel with dashed diagonals',()=>{
    const panel=path(0,100,100,1,118,100,1,118,118,1,100,118,1,100,100);
    const diagonals=[0,7,14].flatMap(i=>[
      path(0,100+i,100+i,1,104+i,104+i),path(0,118-i,100+i,1,114-i,104+i),
    ]);
    const review=(hasLegend:boolean,extra:Instruction[])=>technicalLayers(view,stream(layer('x'),panel,...extra),
      {x:'M-EQPT'},undefined,hasLegend?[[80,80,'21'],[85,80,'PANEL DE ACCESO']]:[]).map(f=>f.label);
    expect(review(true,diagonals)).toEqual(['Trappe de visite']);
    expect(review(true,[])).toEqual(['Équipement CVC']);
    expect(review(false,diagonals)).toEqual(['Équipement CVC']);
  });
});

describe('Explicit sensor module leader',()=>{
  it('requires the module key, matching note, leader, arrowhead and a single target circle',()=>{
    const circle=path(0,100,100,2,100,99,101,98,102,98,2,103,98,104,99,104,100,
      2,104,101,103,102,102,102,2,101,102,100,101,100,100);
    const arrow=path(0,100,100,1,97,99,1,97,101,1,100,100);
    const leader=path(0,85,100,1,100,100);
    const markup=(...items:Instruction[])=>stream(layer('leader'),...items,[71],layer('sensor'),circle,[71]);
    const identify=(ops:Operators,target='Lines',code='876',legend='MÓDULO DE SENSORES')=>
      technicalLayers(view,ops,{leader:'A-TTLB-BORD',sensor:target},undefined,[
        [81,82,'876'],[87,82,legend],[8,20,code],
      ]);
    for(const layerName of ['Lines','F-Sprn-Std']){
      expect(identify(markup(arrow,leader),layerName)).toEqual([
        {kind:'equipment',label:'Module de capteurs',x:10.2,y:20},
      ]);
    }
    expect(identify(markup(leader))).toEqual([]);
    expect(identify(markup(arrow))).toEqual([]);
    expect(identify(markup(arrow,leader),'Lines','555')).toEqual([]);
    expect(identify(markup(arrow,leader),'Lines','876','PANEL DE ACCESO')).toEqual([]);
    expect(identify(markup(arrow,leader,leader))).toEqual([]);
    expect(identify(markup(arrow,leader,[71],layer('sensor'),circle))).toEqual([]);
  });
});
