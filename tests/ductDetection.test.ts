import { expect, it } from 'vitest';
import { scanInput } from '../lib/plan-progress/detection';
import { emptyProgress, overlayProgress, progressDiff, readProgress } from '../lib/plan-progress/core';
import { parseDuctCandidates } from '../vercel-app/lib/duct-candidates';
import { parseInput } from '../vercel-app/lib/copilot-input';

const jpeg='data:image/jpeg;base64,/9j/AAAA';
const shape={page:2,pageCount:3,image:jpeg,planId:'ignore',mode:'checked'};
const scan=scanInput('site','p','btmedia://one',shape);
const line={id:'a',docId:'p',page:1,lotId:'["c",null]',kind:'line',duct:true,ductWidth:19,
  status:'progress',points:[{x:1,y:0},{x:160,y:250}],name:'Gaine',progressPercent:40,ductRanges:[[.1,.2],[.6,.9]]};

it('binds a scan to the actual plan, page and revision supplied by the editor host',()=>{
  expect(parseInput(scan)).toMatchObject({planId:'p',page:2,pageCount:3,ductScanRef:'btmedia://one',images:[jpeg]});
  expect(()=>scanInput('site','p','btmedia://one',{...shape,page:4})).toThrow();
  expect(()=>scanInput('site','p','btmedia://one',{...shape,image:'https://remote.invalid'})).toThrow();
  expect(()=>parseInput({...scan,question:'extra'})).toThrow();
  expect(()=>parseInput({...scan,assetId:'other'})).toThrow();
  expect(()=>parseInput({...scan,images:[]})).toThrow();
});
it('keeps bounded paths only, removes reversed duplicates and ignores forged metadata',()=>{
  const result=parseDuctCandidates({partial:false,ducts:[
    {xy:[1,2,89,90,81,120],width:25,status:'checked',price:100},
    {xy:[81,120,89,90,1,2],width:25}, {xy:[1,2,3,1111]}, {xy:[]}, {xy:[1,2,3]},
  ]});
  expect(result).toEqual({partial:true,ducts:[{points:[{x:1,y:2},{x:89,y:90},{x:81,y:120}],width:25}]});
  expect(parseDuctCandidates({partial:false,ducts:[{xy:[0,0,0,0]}]})).toBeNull();
  expect(parseDuctCandidates({partial:false,ducts:[]})).toEqual({ducts:[],partial:false});
});
it('preserves widths, portions and old percentage-only work through offline replay',()=>{
  const before=emptyProgress(),next=readProgress({...before,elements:[line]});
  expect(readProgress(overlayProgress(before,progressDiff(before,next)))).toEqual(next);
  const old=readProgress({...before,elements:[{...line,ductRanges:null,ductWidth:null}]});
  expect(readProgress(overlayProgress(old,progressDiff(old,next)))).toEqual(next);
});
it('rejects invalid widths and invalid or inconsistent installed ranges',()=>{
  for (const bad of [{ductWidth:-1},{ductWidth:151},{duct:'true'},{ductRanges:[[0,.3],[.2,.3]]},
    {ductRanges:[[.1,.3]]},{ductRanges:[[-.2,.2]]},{status:'installed'},{kind:'area'}]) {
    expect(()=>readProgress({...emptyProgress(),elements:[{...line,...bad}]})).toThrow();
  }
});

it('accepts only fixed guide targets and binds them to the same authenticated plan scan',()=>{
  expect(scan).not.toHaveProperty('target');
  for(const target of ['walls','networks','structure']){
    const input=scanInput('site','p','btmedia://one',{...shape,target});
    expect(parseInput(input)).toMatchObject({planId:'p',ductScanRef:'btmedia://one',target});
    expect(()=>parseInput({...input,ductScanRef:undefined,assetId:'other'})).toThrow();
    expect(()=>parseInput({...input,question:'extra'})).toThrow();
    expect(()=>parseInput(input,true)).toThrow();
  }
  for(const target of [null,'','ducts','__proto__',['walls'],{text:'walls'}]){
    expect(()=>scanInput('site','p','btmedia://one',{...shape,target})).toThrow();
    expect(()=>parseInput({...scan,target})).toThrow();
  }
});
