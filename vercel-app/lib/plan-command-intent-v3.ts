import {createHash,randomBytes} from 'node:crypto';
import {isDeepStrictEqual as same} from 'node:util';
import {commandDigest} from '../../cloudflare/plan-journal-control-v3.mjs';
import {primaryJournalReader} from './plan-journal-primary-v3.mjs';

type Scope={org:string;site:string;epoch:string;operation:string};
type Intent=Scope&{actor:string;kind:string;requestHash:string;expectedRevision:string;
  previous:string;priorDigest:string;intentNonce:string};

// Private server composition only. record must durably store the authenticated
// command outside the writer before acknowledging it. receipt reads a result
// independently derived by the verifier. Neither call receives a bearer or
// the claimed outcome. There is deliberately no in-memory or HTTP fallback.
export type PlanCommandPort={
  record:(entry:Readonly<Intent&{inputJson:string}>,signal:AbortSignal)=>Promise<unknown>;
  receipt:(query:Readonly<Scope&{challenge:string}>,signal:AbortSignal)=>Promise<unknown>;
};

const check=(v:unknown)=>{if(!v)throw Error('PLAN_JOURNAL_CLOSED');};
const nonce=()=>randomBytes(16).toString('hex');
const uid=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)&&
  s!=='00000000-0000-0000-0000-000000000000';
const routes=new Map([['status','status'],['create','create'],['edit','edit'],['delete','delete'],
  ['annotate','annotatePlan'],['progress','applyProgress']]);

async function witness(signal:AbortSignal,invoke:(active:AbortSignal)=>Promise<unknown>){
  const start=Date.now(),active=AbortSignal.any([signal,AbortSignal.timeout(2000)]);
  const closed=()=>{throw Error('PLAN_JOURNAL_CLOSED');};
  active.throwIfAborted();
  let stop=()=>{};
  const interrupted=new Promise<never>((_,reject)=>{
    stop=()=>reject(Error('PLAN_JOURNAL_CLOSED'));
    active.addEventListener('abort',stop,{once:true});
  });
  try{
    const reply=await Promise.race([invoke(active),interrupted]);
    active.throwIfAborted();
    if(!reply||typeof reply!=='object'||Object.getPrototypeOf(reply)!==Object.prototype)return closed();
    const {observedAt,...proof}=reply as Record<string,unknown>,now=Date.now();
    check(now>=start&&now-start<=2000&&typeof observedAt==='number'&&Number.isSafeInteger(observedAt)&&
      observedAt>=start-1500&&observedAt<=now+1500);
    return {proof,observedAt:Number(observedAt)};
  }finally{active.removeEventListener('abort',stop);}
}

export async function beginCommandIntent(port:PlanCommandPort,route:string,org:string,site:string,
    actor:string,input:Record<string,unknown>,signal:AbortSignal){
  const kind=routes.get(route),operation=input.operation;
  if(!kind||typeof operation!=='string'||!uid(operation)||!uid(actor)||
    typeof port?.record!=='function'||typeof port?.receipt!=='function')throw Error('PLAN_JOURNAL_CLOSED');
  const reader=primaryJournalReader(),head=await reader.readHead(signal);
  const {epoch,generation:previous,revision:expectedRevision,digest:priorDigest}=head;
  check(org===head.org&&site===head.site&&previous!==epoch&&BigInt(expectedRevision)<BigInt('9223372036854775807'));
  const scope={org,site,epoch,operation};
  const requestHash=commandDigest(scope,actor,kind,input);
  const intent:Intent={...scope,actor,kind,requestHash,expectedRevision,previous,priorDigest,intentNonce:nonce()};
  const entry=Object.freeze({...intent,inputJson:JSON.stringify(input)});
  const stored=await witness(signal,active=>port.record(entry,active));
  check(same(stored.proof,{...intent,state:'recorded'})&&reader===primaryJournalReader()&&!signal.aborted);
  let spent=false;
  return Object.freeze({
    journal:Object.freeze({mode:'independent-v1',epoch,previous}),
    async confirm(ack:Record<string,unknown>,active:AbortSignal){
      check(!spent&&reader===primaryJournalReader());
      spent=true;
      const {generation,result}=ack;
      check(uid(generation)&&generation!==previous&&generation!==epoch&&
        same(ack,{operation,actor,generation,refresh:'published',result}));
      const resultHash=createHash('sha256').update(JSON.stringify(result),'utf8').digest('hex');
      const challenge=nonce();
      check(challenge!==intent.intentNonce);
      const query=Object.freeze({...scope,challenge});
      const {proof,observedAt}=await witness(active,s=>port.receipt(query,s));
      const revision=String(BigInt(expectedRevision)+BigInt(1));
      check(observedAt>=stored.observedAt&&same(proof,{...intent,challenge,revision,state:'projected',
        generation,digest:proof.digest,resultHash}));
      // A receipt on its own does not establish that the projection is live.
      // Re-read the same independent primary and its persistent revision floor.
      const current=await reader.readHead(active);
      check(same(current,{org,site,epoch,generation,revision,digest:proof.digest})&&
        !active.aborted&&reader===primaryJournalReader());
    },
  });
}
