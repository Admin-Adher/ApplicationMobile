import {describe,it,expect} from 'vitest';
import {suggestZones,sectorSummary,locateWithPins,pinRange,type PlanFeature,type PlanAnalysis,type PlanMemory,type PlanReview} from '../lib/copilot/plan-intelligence';
import type {Input} from '../lib/copilot/contracts';
import {readPlanReview} from '../vercel-app/lib/copilot-input';
import {roomAnswer,spatial,issueRoomAnswers} from '../vercel-app/lib/copilot-spatial';

const box=(x:number,right:number)=>[{x,y:20},{x:right,y:20},{x:right,y:30},{x,y:30}];
const left:PlanFeature={kind:'room',id:'one',label:'BEDROOM 3',polygon:box(10,20.2),x:15,y:25};
const right:PlanFeature={...left,id:'two',label:'BATHROOM 3',polygon:box(20.3,25),x:23};
const sheet:PlanAnalysis={features:[left,right],lines:[],width:1000,height:800};
const pin={number:31,id:'private-pin',x:20,y:25,title:'Private title',status:'closed'};
const link:PlanReview={action:'link',feature:{id:right.id,kind:'label',label:'pin',x:20,y:25},pin};
const memory:PlanMemory={version:0,revisions:[]};
const req:Input={lang:'fr',task:'plan',projectId:'s',planId:'p',page:1,pageCount:1,
  question:'Dans quelle pièce est la réserve n°31 ?',analysis:sheet};

describe('Reading near partitions',()=>{
  it('distinguishes a rounded position from a precise new point and leaves numbers intact',()=>{
    const exact={...pin,id:'new',number:32,x:20.125};
    const {features,pinRooms}=locateWithPins(sheet,memory,[pin,exact]);
    expect(pinRange(pin)).toBe(.5);
    expect(pinRange(exact)).toBe(.0005);
    expect(pinRooms[0].candidates.map(f=>f.id)).toEqual(['one','two']);
    expect(pinRooms[0].room).toBeUndefined();
    expect(pinRooms[0].suggested?.id).toBe(left.id);
    expect(features.map(f=>f.pins)).toEqual([[32],[]]);
    expect(pinRooms[1].room?.id).toBe(left.id);
    expect(pinRooms[0].pin).toEqual(pin);
  });
  it('handles oblique edges and tiny intrusions into a cell, including a concave notch',()=>{
    for(const polygon of [
      [{x:10,y:15},{x:30,y:15},{x:10,y:36}],
      [...box(10,30).slice(0,3),{x:20.4,y:30},{x:20.4,y:25.2},{x:20.3,y:25.2},{x:20.3,y:30},{x:10,y:30}],
    ]){
      const {pinRooms:[row]}=locateWithPins({...sheet,features:[{...left,polygon}]},memory,[pin]);
      expect(row.room).toBeUndefined();
      expect(row.suggested?.id).toBe('one');
    }
  });
  it('keeps projected uncertainty for decimal pins and never names a sector',()=>{
    const m={...memory,references:[{...right,reference:'3'}]};
    const point={...pin,x:20.425};
    const [row]=locateWithPins({...sheet,features:[]},m,[point]).pinRooms;
    expect(row.room).toBeUndefined();
    expect(row.suggested?.id).toBe(right.id);
    const [area]=locateWithPins({...sheet,features:[]},{...m,references:[{...right,reference:'axes',candidate:true}]},[point]).pinRooms;
    expect(area.sector?.id).toBe(right.id);
    expect(area.candidates).toHaveLength(0);
    expect(area.room).toBeUndefined();
  });
  it('only applies a confirmation to this issue, exact position and unchanged room',()=>{
    const read=(revisions:PlanReview[],point=pin)=>locateWithPins(sheet,{...memory,revisions},[point]);
    const yes=read([link]);
    expect(yes.features.map(f=>f.pins)).toEqual([[],[31]]);
    expect(yes.pinRooms[0]).toMatchObject({manual:true,room:{id:'two'}});
    expect(yes.features[1].label).toBe(right.label);
    for(const point of [{...pin,id:'other'},{...pin,number:4},{...pin,x:19},{...pin,y:26}])
      expect(read([link],point).pinRooms[0].manual).toBe(false);
    for(const action of ['correct','reject','unlink'] as const)
      expect(read([link,{...link,action,feature:right}]).pinRooms[0].manual).toBe(false);
    expect(read([{...link,feature:{...link.feature,id:'missing'}}]).pinRooms[0].manual).toBe(false);
  });
  it('clips an exact local match without replacing a later extraction or personal edit',()=>{
    const fix={...left,originalPolygon:left.polygon,polygon:box(10,18)};
    const m={...memory,references:[fix]};
    const found=locateWithPins(sheet,m,[pin]);
    expect(found.features[0].polygon).toEqual(fix.polygon);
    expect(found.pinRooms[0].candidates.map(f=>f.id)).toEqual(['two']);
    const points=left.polygon!;
    for(const ring of [points.slice(1).concat(points[0]),points.slice().reverse()]){
      const equivalent={...left,polygon:ring};
      expect(locateWithPins({...sheet,features:[equivalent]},m,[pin]).features[0].polygon).toEqual(fix.polygon);
    }
    const revised={...left,polygon:box(11,21)};
    expect(locateWithPins({...sheet,features:[revised]},m,[pin]).features[0].polygon).toEqual(revised.polygon);
    expect(locateWithPins(sheet,{...m,revisions:[{action:'correct',feature:revised}]},[pin]).features[0].polygon).toEqual(revised.polygon);
    expect(locateWithPins({...sheet,features:[]},m,[pin]).features).toHaveLength(0);
    expect(sheet.features[0].polygon).toEqual(box(10,20.2));
  });
  it('guards a relocated room with no original outline by tag, position and absence of geometry',()=>{
    const tag={...left,polygon:undefined};
    const fix={...right,id:tag.id,label:tag.label,originalPoint:{x:tag.x,y:tag.y},originalPolygon:[]};
    const read=(feature:PlanFeature,correction:PlanFeature=fix)=>locateWithPins({...sheet,features:[feature]},
      {...memory,references:[correction]},[{...pin,x:23}]);
    expect(read(tag).features).toHaveLength(1);
    expect(read(tag).pinRooms[0].room).toMatchObject({x:23,label:tag.label});
    for(const stale of [left,{...tag,x:13},{...tag,label:'OTHER'}])expect(read(stale).pinRooms[0].room).toBeUndefined();
    expect(read(tag,{...fix,originalPoint:undefined}).features[0].polygon).toBeUndefined();
    expect(read(tag,{...fix,x:4}).features[0].polygon).toBeUndefined();
  });
  it('keeps neighbouring and inferred zones tentative in the list and the answer',()=>{
    const areas=[left,right].map(f=>({...f,candidate:true as const,reference:'axes',inferred:true as const}));
    const m={...memory,references:areas};
    const blank={...sheet,features:[]};
    const [row,exact]=locateWithPins(blank,m,[pin,{...pin,x:20.1}]).pinRooms;
    expect(row.room).toBeUndefined();
    expect(row.candidates).toHaveLength(0);
    expect(row.sector).toBeUndefined();
    expect(row.sectors?.map(s=>s.id)).toEqual(['one','two']);
    expect(suggestZones(blank,m,[],[pin],'fr').map(a=>a.pins)).toEqual([[31],[31]]);
    const answer=roomAnswer(req,row,[]);
    expect(answer.reliability).toBe('ambiguous');
    expect(answer.text).toContain('Zones possibles');
    expect(answer.text).toContain(left.label+' / '+right.label);
    expect(exact.sector?.id).toBe(left.id);
    expect(sectorSummary(exact,'en')).toContain('Inferred use');
    expect(exact.room).toBeUndefined();
    const reviewed={...m,revisions:[{action:'reject' as const,feature:left}]};
    expect(locateWithPins(blank,reviewed,[pin]).pinRooms[0].sector?.id).toBe(right.id);
  });
  it('only accepts scoped links and strips client-supplied feature content and notes',async()=>{
    const scope={lang:'fr',projectId:'site',planId:'p',assetId:'asset',page:1,pinLinks:true};
    const request=(review:unknown,overrides={})=>readPlanReview(new Request('https://example.test',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({...scope,...overrides,change:{version:0,review}})}));
    const valid=await request({...link,feature:right});
    expect(valid.change?.review).toEqual({...link,pin:{id:pin.id,number:31,x:20,y:25}});
    for(const override of [{page:2},{pinLinks:false}])await expect(request(link,override)).rejects.toThrow();
    for(const broken of [{id:''},{number:0},{number:1.2},{x:101},{y:-1}])
      await expect(request({...link,pin:{...pin,...broken}})).rejects.toThrow();
  });
  it('uses the saved pin for a single-room question, without guessing or sending private ids to generation',()=>{
    const s=spatial(req,memory,[pin]);
    const result=roomAnswer(req,s.direct[0],[]);
    expect(result).toMatchObject({mode:'rules',reliability:'ambiguous',evidence:[{x:20,y:25}]});
    expect(result.marker).toBeUndefined();
    expect(result.text).toContain(right.label);
    expect(JSON.stringify(s.geometry)).not.toContain('private-pin');
    expect(JSON.stringify(s.geometry)).not.toContain('Private title');
    for(const question of ['Which room is issue 31 in?', '¿En qué habitación está la incidencia 31?', 'Dans quelle pièce est la réserve #31 ?']){
      const x=spatial({...req,question},{...memory,revisions:[link]},[pin]);
      expect(roomAnswer(req,x.direct[0],[])).toMatchObject({reliability:'anchored',text:expect.stringContaining(right.label)});
    }
    for(const question of ['Où est la chambre 31 ?', 'Quelle pièce pour les réserves 31 et 33 ?', 'Which room is issue 32 in?'])
      expect(spatial({...req,question},memory,[pin]).direct).toEqual([]);
  });
  it('keeps neighbouring and unambiguous rooms separate in a group question',()=>{
    const exact={...pin,number:32,id:'second',x:23};
    const pins=[exact,pin];
    const input={...req,question:'Pour les réserves 31 et 32, dans quelles pièces se trouvent-elles ?'};
    const {direct}=spatial(input,memory,pins);
    const result=issueRoomAnswers(input,direct,[]);
    expect(result.reliability).toBe('ambiguous');
    expect(result.evidence?.map(p=>p.x)).toEqual([20,23]);
    expect(result.text).toContain('#31 · Pièce à vérifier');
    expect(result.text).toContain('#32 · Salle de bains');
    for(const question of ['Quelles pièces pour les réserves 31 à 32 ?', 'Quelle pièce et quel statut pour la réserve 31 ?',
      'Which rooms for issues 31 and 99?', 'Quelle pièce pour la réserve 31 de la chambre 105 ?']){
      expect(spatial({...req,question},memory,pins).direct).toEqual([]);
    }
  });
});
