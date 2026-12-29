import pg from 'pg';
import {createPlanJournalReader} from '../../cloudflare/plan-journal-projection-v3.mjs';

const check=ok=>{if(!ok)throw Error('PLAN_JOURNAL_CLOSED');};
let cached;
function privateConfig(env){
  const minimum=env.PLAN_JOURNAL_READ_MINIMUM,credentials=env.PLAN_JOURNAL_READ_PG;
  const url=env.NEXT_PUBLIC_SUPABASE_URL??env.EXPO_PUBLIC_SUPABASE_URL;
  const ref=/^https:\/\/([a-z0-9]{20})\.supabase\.co$/.exec(url)?.[1];
  check(ref&&typeof minimum==='string'&&minimum.length<=2048&&
    typeof credentials==='string'&&credentials.length<=16384);
  const scope=JSON.parse(minimum),cfg=JSON.parse(credentials);
  check(JSON.stringify(scope)===minimum&&scope.org===env.PLAN_READER_V3_ORG&&scope.site===env.PLAN_READER_V3_SITE&&
    JSON.stringify(cfg)===credentials&&Object.keys(cfg).sort().join(',')==='ca,host,password,user'&&
    typeof cfg.user==='string'&&/^bt_journal_read[a-z0-9_]{0,40}$/.test(cfg.user)&&
    typeof cfg.password==='string'&&cfg.password.length>=24&&cfg.password.length<=256&&
    !/[\x00-\x1f\x7f]/.test(cfg.password)&&typeof cfg.host==='string'&&
    (cfg.ca===null||typeof cfg.ca==='string'&&cfg.ca.startsWith('-----BEGIN CERTIFICATE-----')));
  const direct=cfg.host==='db.'+ref+'.supabase.co';
  check(direct||/^aws-[0-9]+-[a-z]{2}-[a-z0-9-]+-[0-9]+\.pooler\.supabase\.com$/.test(cfg.host));
  return {minimum,credentials,url,scope,options:{
    host:cfg.host,user:direct?cfg.user:cfg.user+'.'+ref,password:cfg.password,port:direct?5432:6543,
    database:'postgres',ssl:{rejectUnauthorized:true,...(cfg.ca===null?{}:{ca:cfg.ca})},
    max:2,connectionTimeoutMillis:900,idleTimeoutMillis:10000,allowExitOnIdle:true,
  }};
}

// One fixed site per deployment. Configuration changes require a fresh
// process so the in-memory minimum can never be silently downgraded.
export function primaryJournalReader(){
  const {minimum,credentials,url,scope,options}=privateConfig(process.env);
  if(!cached){
    const pool=new pg.Pool(options);
    pool.on('error',()=>{ /* pg removes the failed idle connection. */ });
    const reader=createPlanJournalReader({minimum:scope,pool});
    cached={minimum,credentials,url,reader};
  }
  check(cached.minimum===minimum&&cached.credentials===credentials&&cached.url===url);
  return cached.reader;
}
