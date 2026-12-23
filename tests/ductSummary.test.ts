import {describe,expect,it} from 'vitest';
import {isDuct,summarizeDucts} from '../lib/plan-progress/editor/duct-summary.js';
import {summarizeMep} from '../lib/plan-progress/editor/mep-calculations.js';

const line=(name:string,width:number,extra={})=>({
  name,docId:'pdf',page:1,kind:'line',points:[{x:0,y:0},{x:width,y:0}],status:'todo',...extra,
});
const state=(...elements:unknown[])=>({currentDoc:'pdf',currentPage:1,calibrations:{'pdf:1':.1,'pdf:2':.2},elements});

describe('physical linear progress of the current PDF',()=>{
  it('recognises marked and legacy ducts without substring matches or non-linear objects',()=>{
    for(const entry of [
      line('GAINES-02',10),line('Duct 21',10),line('A',1,{duct:true}),
      line('A',1,{mep:{discipline:'hvac'}}),line('A',1,{mep:{network:'Gaine VMC'}}),
    ])expect(isDuct(entry)).toBe(true);
    for(const entry of [
      line('Conducteur',10),line('Productivité',10),line('A',10),
      line('Gaine',40,{duct:false}),line('Gaine',10,{kind:'area',duct:true}),
    ])expect(isDuct(entry)).toBe(false);
  });

  it('weights all pages by length, ignoring prices, other PDFs, surfaces and equipment',()=>{
    const result=summarizeDucts(state(
      line('Gaine 1',100,{status:'installed',price:30000,priceBasis:'volume'}),
      line('X',450,{page:2,mep:{discipline:'hvac'}}),
      line('Câble',300,{status:'progress',progressPercent:25}),
      line('Gaine 2',100,{docId:'elsewhere'}),line('Gaine 3',100,{kind:'point'}),
      line('Gaine 4',100,{kind:'area'}),
    ));
    expect(result.ducts).toMatchObject({planned:100,executed:10,remaining:90,count:2,percent:10});
    expect(result.others).toMatchObject({planned:30,executed:7.5,remaining:22.5,percent:25});
    expect(result.total).toMatchObject({planned:130,executed:17.5,remaining:112.5,count:3});
    expect(result.total.percent).toBeCloseTo(17.5/130*100);
  });

  it('keeps declared metres and flags omitted units, estimates and unscaled pages',()=>{
    const result=summarizeDucts(state(
      line('Gaine',800,{page:3,status:'checked',mep:{quantityMode:'manual',plannedQuantity:20,unit:'m'}}),
      line('Gaine',10,{mep:{quantityMode:'manual',plannedQuantity:100,unit:'m²'}}),
      line('Gaine',10,{mep:{quantityMode:'estimate',unit:'m'}}),
      line('Ordinary',20,{page:3}),
    ));
    expect(result.ducts).toMatchObject({percent:100,count:3,measured:1,executed:20,estimates:1,otherUnits:1});
    expect(result.total).toMatchObject({planned:20,remaining:0,unscaled:1,excluded:3});
    expect(result.others.percent).toBeNull();
    expect(summarizeDucts(state()).total.percent).toBeNull();
    expect(summarizeDucts(state(line('Gaine',10))).ducts.percent).toBe(0);
  });

  it('does not let an omitted area switch a homogeneous MEP total to equal work weights',()=>{
    const mep={discipline:'hvac',quantityMode:'drawing'};
    const doc=state(line('A',100,{mep,status:'checked'}),line('B',900,{mep}),
      line('C',20,{kind:'area',page:3,mep}));
    expect(summarizeMep([{id:'pdf',document:doc}])).toMatchObject({
      percent:10,checkedPercent:10,unmeasurable:1,method:'Quantité exécutée / quantité prévue',
    });
  });
});
