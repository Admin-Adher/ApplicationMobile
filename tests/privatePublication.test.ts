import {createHash,createHmac,randomUUID} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {challenge,projectLevel,sealRelease,digest} from '../vercel-app/lib/volume-publication';
import {unlockPair} from '../vercel-app/lib/private-volume-reader';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import worker from '../cloudflare/private-volume/worker.mjs';
import {seal} from '../cloudflare/private-volume/seal.mjs';

const origin='https://buildtrack-volume-reader-v1.fixture.workers.dev',web='https://example.invalid';
const auth=digest('synthetic publisher'),nonce=randomUUID(),url=web+'/api/cron/volume-refresh';
const scope={id:'one',label:'One',xmin:1,xmax:40,minWalls:1,minRooms:1,beds:1,footprints:1};
const ring=[{x:10,y:15},{x:25,y:15},{x:25,y:30},{x:10,y:30}];
const adjacent=ring.map(p=>({...p,x:p.x+50}));
const wall={a:ring[0],b:ring[1]};
const raw:VolumeLevel={
  id:'hidden-id',label:'hidden-label',texture:'hidden-file',width:1000,height:800,pins:[],
  rooms:[{id:'hidden-room',label:'hidden-title',kind:'room',x:12,y:18,polygon:ring}],
  beds:[ring,adjacent],structuralWalls:[wall,{a:ring[0],b:adjacent[1]}],
  doors:[wall],sliders:[wall],terracePools:[ring],footprints:[ring,adjacent],
  stairs:[adjacent,ring],stairRuns:[{steps:17},{steps:8}],
  fittings:[{kind:'shower',room:'hidden-owner',ring}],
};
const one=projectLevel(raw,scope),two=projectLevel(raw,{...scope,id:'two',label:'Two'});
const sign=(...fields:string[])=>createHmac('sha256',auth).update(fields.join('\n')).digest('hex');
function job(timestamp=Date.now(),override:Record<string,string>={}){
  const time=String(timestamp),prior=digest('old');
  const headers={'X-BT-Time':time,'X-BT-Prior':prior,'X-BT-Nonce':nonce,
    'X-BT-Sig':sign('bt-sync-1',time,nonce,prior),...override};
  return new Request(url,{method:'POST',headers});
}
afterEach(()=>vi.unstubAllGlobals());

describe('Private publication boundary',()=>{
  it('keeps the approved side, including matching stair metadata, without raw identifiers or text',()=>{
    expect(one.structuralWalls).toEqual([wall]);
    expect(one.stairRuns).toEqual([{steps:8}]);
    expect(one.beds).toEqual([ring]);
    expect(JSON.stringify(one)).not.toContain('hidden');
    expect(one.fittings?.[0].room).toBe('');
    expect(one.pins).toEqual([]);
  });
  it('refuses partial geometry, invalid coordinates and wrong totals',()=>{
    for(const damaged of [{rooms:[]},{beds:[]},{footprints:[adjacent]},{doors:[]},
      {terracePools:[]},{structuralWalls:[{a:ring[1],b:{x:1,y:NaN}}] }]){
      expect(()=>projectLevel({...raw,...damaged},scope)).toThrow();
    }
  });
  it('retains the lower approach only once',()=>{
    const arrival={ring,run:{steps:12,arrival:true as const}};
    const level=projectLevel(raw,scope,arrival);
    expect(level.stairRuns).toHaveLength(2);
    expect(projectLevel(level,scope,arrival).stairRuns).toHaveLength(2);
  });
  it('binds time, nonce and previous version to a fresh signed POST',()=>{
    expect(challenge(job(),auth)).toEqual({prior:digest('old'),nonce});
    for(const changed of [job(Date.now()-65_000),job(Date.now()+65_000),
      job(Date.now(),{'X-BT-Nonce':randomUUID()}),job(Date.now(),{'X-BT-Prior':''}),
      job(Date.now(),{'X-BT-Sig':'a'.repeat(64)}),new Request(url),
      new Request(url+'?plan=3',job())])expect(challenge(changed,auth)).toBeUndefined();
  });

  it('replaces both models in an open legacy session, retains them on outage and bars revoked keys',async()=>{
    const initial=seal({version:1,edition:'before',levels:[one,two]});
    const {id,key}=initial,path='view-v1/'+id;
    const dataKey=createHash('sha256').update('bt-refresh-2/'+key).digest('hex');
    let ob={etag:'initial',body:Uint8Array.from(initial.packet),size:initial.packet.length,customMetadata:{input:''}};
    let status='',down=false,gets=0;
    const env={SYNC_ID:id,SYNC_AUTH:auth,WEB_ORIGIN:web,VIEW_GRANTS:JSON.stringify({[id]:0}),
      VIEWS:{head:async(k:string)=>k===path?ob:null,get:async(k:string)=>{gets++;return k===path?ob:null;},
        put:async(k:string,b:Uint8Array|string,o:{onlyIf:{etagMatches:string};customMetadata:{input:string}})=>{
          if(typeof b==='string'){status=JSON.parse(b).status;return;}
          if(k!==path||o.onlyIf.etagMatches!==ob.etag)throw Error('wrong scope');
          ob={etag:'after',body:Uint8Array.from(b),size:b.length,customMetadata:o.customMetadata};
          return ob;
        }}};
    const input=digest('release');
    vi.stubGlobal('fetch',async(address:string,opts:RequestInit)=>{
      const req=new Request(address,opts);
      if(address===url){
        if(down)throw Error('source unavailable');
        const q=challenge(req,auth);
        if(!q)throw Error('authorization');
        if(q.prior===input)return new Response(null,{status:204});
        return sealRelease([{...one,label:'New one'},{...two,label:'New two'}],dataKey,auth,q.nonce,input);
      }
      expect(address).toBe(origin+'/v1/view');
      req.headers.set('Origin',web);
      return worker.fetch(req,env);
    });
    const open=()=>unlockPair(key,origin,new AbortController().signal);
    const session=await open();
    expect(session.pair.edition).toBe('before');
    await worker.scheduled({},env,{});
    expect(status).toBe('published');
    expect((await session.verify())?.levels.map(l=>l.label)).toEqual(['New one','New two']);
    await worker.scheduled({},env,{});
    expect(status).toBe('unchanged');
    expect(await session.verify()).toBeUndefined();
    expect(gets).toBe(2);
    down=true;
    await worker.scheduled({},env,{});
    expect(status).toBe('source-error');
    expect((await open()).pair.levels.map(l=>l.label)).toEqual(['New one','New two']);
    env.VIEW_GRANTS='{}';
    await worker.scheduled({},env,{});
    expect(status).toBe('revoked');
    await expect(session.verify()).rejects.toThrow('DENIED');
    await expect(open()).rejects.toThrow('DENIED');
  });
});
