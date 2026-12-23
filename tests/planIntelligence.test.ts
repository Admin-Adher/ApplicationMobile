import { describe,it,expect,vi } from 'vitest';
import { locate,comparePlans,type PlanAnalysis,type PlanFeature,type PlanMemory } from '../lib/copilot/plan-intelligence';
import { type Input,type Result } from '../lib/copilot/contracts';
import { parseAnalysis,readPlanReview } from '../vercel-app/lib/copilot-input';
import { ground,spatial } from '../vercel-app/lib/copilot-spatial';
import { planEvidence } from '../vercel-app/lib/copilot-plan';
import { cachedAnswer } from '../vercel-app/lib/copilot-memory';

const rectangle=[{x:0,y:0},{x:40,y:0},{x:40,y:60},{x:0,y:60}];
const room:PlanFeature={id:'a',kind:'room',label:'BATHROOM 12',x:20,y:30,polygon:rectangle};
const fan:PlanFeature={id:'b',kind:'equipment',label:'EF-2',x:10,y:15};
const page:PlanAnalysis={width:200,height:100,features:[room,fan],lines:[[20,30,'BATHROOM'],[10,15,'EF-2']]};
const input:Input={task:'plan',lang:'fr',projectId:'site',planId:'p',page:1,pageCount:1,
  question:'Place le repère sur la salle de bains',analysis:page};
const memory:PlanMemory={version:0,revisions:[]};
const result:Result={text:'Test',mode:'model',marker:{x:4,y:65},sources:[]};

describe('Private spatial plan index',()=>{
  it('uses actual page proportions and no inferred scale, drops ambiguous pins',()=>{
    const pins=[{number:42,x:22,y:31,title:'Test',status:'open'}];
    const net:PlanFeature={...fan,id:'n',kind:'network',polygon:rectangle.slice(0,3)};
    expect(locate(page,memory,pins)[0].area).toBeUndefined();
    const [a,b,n]=locate({...page,features:[...page.features,net]},{...memory,metersPerWidth:10},pins);
    expect(a).toMatchObject({pins:[42],area:12,length:14});
    expect(b.room).toBe(room.label);
    expect(n.length).toBe(7);
    expect(locate({...page,features:[room,{...room,id:'c'}]},memory,pins)[0].pins).toEqual([]);
  });
  it('distinguishes a drawing label from a numbered saved issue in three languages',()=>{
    for(const question of ['Place le repère sur la salle de bains','Where is the bathroom?','¿Dónde está el baño?']){
      const req={...input,question};
      expect(planEvidence([],req).issueQuery).toBe(false);
      expect(ground(req,spatial(req,memory,[]),result)).toMatchObject({marker:{x:20,y:30},reliability:'anchored'});
    }
    const pin={...input,question:'Où est la réserve 4 dans la salle de bains ?'};
    expect(ground(pin,spatial(pin,memory,[]),result,planEvidence([],pin).issueQuery).marker).toBeUndefined();
  });
  it('uses the last approved position and removes rejected evidence, including stale text',()=>{
    const req={...input,question:'Où est EF-2 ?'};
    const edited={...fan,x:90};
    const m:PlanMemory={version:1,revisions:[{action:'correct',feature:edited}]};
    expect(ground(req,spatial(req,m,[]),result).marker).toEqual({x:90,y:15});
    m.revisions.push({action:'reject',feature:edited});
    expect(spatial(req,m,[]).excerpt).not.toContain('EF-2');
    expect(ground(req,spatial(req,m,[]),result).marker).toBeUndefined();
    m.revisions.pop();
    expect(locate(page,m,[])[1].confirmed).toBe(true);
  });
  it('does not count the legend or silently pick one occurrence of repeated labels',()=>{
    const bubble:PlanFeature={id:'k',kind:'symbol',label:'61',x:25,y:40};
    const req={...input,question:'Combien de bulles 61 ?',analysis:{...page,lines:[[1,2,'61']] as PlanAnalysis['lines'],features:[bubble,{...bubble,x:90,id:'b'}]}};
    const r=ground(req,spatial(req,memory,[]),result);
    expect(r.marker).toBeUndefined();
    expect(r.evidence).toHaveLength(2);
    expect(r.text).toBe('Bulles repérées · 61 × 2');
    req.question='Localise la bulle 61';
    expect(ground(req,spatial(req,memory,[]),result).reliability).toBe('ambiguous');
  });
  it('keeps lettered paragraphs distinct from isolated grid labels',()=>{
    const pageB:PlanAnalysis={...page,lines:[[1,5,'B'],[4,8,'B. Release the clamps'],[4,9,'after testing.']]};
    const context=spatial({...input,question:'Que précise la note B ?',analysis:pageB},memory,[]);
    expect(context.geometry.referencedNoteParagraphs).toEqual(['B. Release the clamps after testing.']);
  });
  it('matches duplicate labels by position and category',()=>{
    const changed={...fan,x:31,id:'c'};
    expect(comparePlans([room,changed,fan],[fan,{...changed,x:32}])).toMatchObject({common:1,removed:[room],added:[],moved:[{from:changed}]});
  });
  it('checks size, geometry, feature identity, and ignores forged reviewer metadata',async()=>{
    expect(parseAnalysis({...page,features:[{...fan,confirmed:true}]}).features[0].confirmed).toBeUndefined();
    for(const features of [[{...fan,x:-1}],[room,room],[{...room,polygon:[{x:0,y:20}]}]]){
      expect(()=>parseAnalysis({...page,features})).toThrow();
    }
    const review={action:'confirm',feature:{...fan,confirmed:true}};
    const record=await readPlanReview(new Request('https://example.invalid/',{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({...input,assetId:'asset',change:{version:0,review}})}));
    expect(record.change?.review.feature).toEqual(fan);
  });
  it('reuses an answer only within its authorization, page and feedback version',async()=>{
    const run=vi.fn(async()=>result);
    await cachedAnswer(['a',1,0],run);
    await cachedAnswer(['a',1,0],run);
    await cachedAnswer(['b',1,0],run);
    await cachedAnswer(['a',1,1],run);
    await cachedAnswer(['a',2,0],run);
    expect(run).toHaveBeenCalledTimes(4);
  });
});
