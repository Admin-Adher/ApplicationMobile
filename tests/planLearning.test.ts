import {describe,expect,it} from 'vitest';
import {forQuestion,locateWithPins,mergeFeatures,suggestZones,withLocalAreas,
  type PlanAnalysis,type PlanFeature,type PlanReview} from '../lib/copilot/plan-intelligence';
import {localTexture,prepareExample,readRoomExample,recognizeRoom,roomCategory} from '../lib/copilot/plan-learning';
import {readPlanReview} from '../vercel-app/lib/copilot-input';

const rect=(x:number,y:number,w=25,h=20)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const feature:PlanFeature={id:'manual',kind:'room',label:'Bureau 203',x:20,y:20,polygon:rect(10,10)};
const pin={number:1,id:'pin',status:'open',title:'test',x:20,y:20};
function sheet(rotate=false):PlanAnalysis{
  const w=400,h=400;
  const pixels=new Uint32Array(w*h).fill(0xffffffff);
  for(let y=0;y<80;y++)for(let x=0;x<100;x++){
    if(x>4&&x<94&&y>5&&y<75&&!(x<45&&y>36&&x%3===0)&&!(x>65&&y<22&&y%2))continue;
    pixels[rotate?(y+180)+(x+220)*w:(x+40)+(y+40)*w]=0xff333333;
  }
  const texture=localTexture({width:w,height:h,pixels},200000);
  return {texture,width:w,height:h,features:[],lines:[],zones:[],interiors:rotate
    ?[{x:55,y:65,polygon:rect(45,55,20,25),clue:'closed'}]
    :[{x:20,y:20,polygon:feature.polygon,clue:'closed'}]};
}
const sample=prepareExample(sheet(),feature)!;
const change:PlanReview={action:'correct',feature,example:sample};
const memory={version:1,revisions:[],examples:[[sample]]};

describe('Personal examples on other drawings',()=>{
  it('recognizes the repeated room after translation and reflection without copying a label, id or location',()=>{
    expect(sample.category).toBe('office');
    expect(sample.signature).toHaveLength(104);
    expect(Object.keys(sample).sort()).toEqual(['category','signature']);
    const page=sheet(true);
    for(const [lang,label] of [['fr','Bureau'],['en','Office'],['es','Oficina']] as const){
      const [f]=suggestZones(page,memory,[],[],lang);
      expect(f).toMatchObject({learned:true,inferred:true,candidate:true,x:55,y:65,label});
      expect(f.id).not.toBe('manual');
      expect(f.confirmed).toBeUndefined();
    }
    expect(forQuestion(page)).toEqual({width:400,height:400,features:[],lines:[]});
    expect(forQuestion({...page,zones:undefined,interiors:undefined})).not.toHaveProperty('texture');
  });
  it('abstains for a different shape, conflicting uses, empty scans and incompatible equipment',()=>{
    const a=sheet(),poly=feature.polygon!;
    expect(recognizeRoom(a,poly,[[sample,{...sample,category:'closet'}]])).toBeUndefined();
    expect(recognizeRoom(a,poly,[[sample]],'bed')).toBeUndefined();
    expect(recognizeRoom(a,rect(10,10,8,18),[[sample]])).toBeUndefined();
    expect(prepareExample({...a,texture:{w:100,h:100,cells:'A'.repeat(10000)}},feature)).toBeUndefined();
    expect(prepareExample(a,{...feature,label:'Private note'})).toBeUndefined();
    expect(prepareExample(a,{...feature,polygon:undefined})).toBeUndefined();
    expect(prepareExample(a,{...feature,kind:'network'})).toBeUndefined();
    expect(prepareExample(a,{...feature,x:55})).toBeUndefined();
    expect(prepareExample({...a,interiors:[{...a.interiors![0],clue:'bed'}]},feature)).toBeUndefined();
  });
  it('does not link pins, overwrite a decision or leave a stale example after removal',()=>{
    const page=sheet(),m={...memory,metersPerWidth:100};
    const [f]=suggestZones(page,m,[],[pin],'en');
    const {features,pinRooms}=locateWithPins(page,m,[pin]);
    expect(features).toEqual([]);
    const [row]=withLocalAreas(pinRooms,[f]);
    expect(row.room).toBeUndefined();
    expect(row.sector?.area).toBeUndefined();
    expect(suggestZones(page,m,[{...feature,pins:[]}],[],'en')).toEqual([]);
    expect(suggestZones(page,{...m,revisions:[{action:'reject',feature}]},[],[],'en')).toEqual([]);
    expect(suggestZones(page,{...m,examples:[]},[],[],'en')[0].learned).toBeUndefined();
    expect(mergeFeatures([],[change])[0].teach).toBe(true);
    expect(mergeFeatures([],[change,{action:'correct',feature}])[0].teach).toBeUndefined();
  });
  it('retains a manual pin when opting in or out alone, and releases it on redraw',()=>{
    const revisions:PlanReview[]=[{action:'correct',feature},{action:'link',feature,pin}];
    const current=()=>locateWithPins(sheet(),{version:1,revisions},[pin]).pinRooms[0].manual;
    expect(current()).toBe(true);
    revisions.push(change);
    expect(current()).toBe(true);
    revisions.push({action:'correct',feature});
    expect(current()).toBe(true);
    revisions.push({...change,feature:{...feature,polygon:rect(9,10)}});
    expect(current()).toBe(false);
  });
  it('allows only known uses and a bounded numeric sketch',()=>{
    expect(roomCategory('Chambre froide 2')).toBe('cold');
    expect(roomCategory('Chambre 102')).toBe('bedroom');
    expect(roomCategory('Habitación 210')).toBe('bedroom');
    expect(roomCategory('Chambre de Jean')).toBeUndefined();
    expect(readRoomExample({...sample,coordinates:[1,2],note:'hidden'})).toEqual(sample);
    for(const v of [null,undefined,{category:'constructor',signature:sample.signature},
      {...sample,signature:[...sample.signature,0]},...[-1,1.2,32,NaN].map(n=>({...sample,signature:[...sample.signature.slice(0,-1),n]}))])
      expect(readRoomExample(v)).toBeUndefined();
  });
  it('requires explicit consent on a named polygon and strips metadata on the server',async()=>{
    const read=(review:unknown,roomExamples=true)=>readPlanReview(new Request('https://example.test',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({lang:'fr',page:1,projectId:'project',planId:'plan',
        assetId:'asset',roomExamples,change:{version:0,review}})}));
    const r=await read({...change,example:{...sample,source:'untrusted'}});
    expect(r.change?.review).toEqual(change);
    await expect(read(change,false)).rejects.toThrow();
    for(const review of [{...change,action:'reject'},{...change,action:'confirm'},
      {...change,feature:{...feature,polygon:undefined}},{...change,feature:{...feature,label:'Douche'}}])
      await expect(read(review)).rejects.toThrow();
  });
});
