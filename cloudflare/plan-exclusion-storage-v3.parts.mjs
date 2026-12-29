// The legacy namespace is only an untrusted import source. Once sealed,
// neither the public Worker nor a direct KV credential can alter a layer.
// The read binding accepts only exact names, and never forwards a miss.
import {createHash} from 'node:crypto';

const check=v=>{if(!v)throw Error('PLAN_STORAGE_CLOSED');};
const digest=x=>createHash('sha256').update(x).digest('hex');
const name=group=>'private/plan-v2/'+group+'/packed-v1.bin';
const sqlOf=storage=>(stmt,...args)=>storage.sql.exec(stmt,...args).toArray();
const chunk=250000;
function verify(bytes,tuple){
  let offset=0;
  for(const [length,hash] of tuple.slice(4)){
    check(offset+length<=bytes.byteLength&&digest(bytes.subarray(offset,offset+length))===hash);
    offset+=length;
  }
  check(offset===bytes.byteLength);
}
function packed(sql,key){
  const blocks=sql('SELECT n,data FROM part_blocks WHERE k=? ORDER BY n LIMIT 9',key);
  check(blocks.length&&blocks.length<=8);
  const bytes=new Uint8Array(blocks.reduce((sum,b)=>sum+b.data.byteLength,0));
  let offset=0;
  for(const b of blocks){
    check(b.n*chunk===offset&&b.data.byteLength>0&&b.data.byteLength<=chunk);
    bytes.set(new Uint8Array(b.data),offset);
    offset+=b.data.byteLength;
  }
  return bytes;
}

// One immutable revision at a time. Interrupted staging never exposes
// partial bytes. All hashes and lengths come from the pinned live catalog.
export async function sealParts(storage,env,entries,seal,take){
  check(env.PLAN_STORAGE_KV_MODE==='sealed-parts-v1');
  const sql=sqlOf(storage);
  if(take)storage.transactionSync(()=>{
    sql('CREATE TABLE IF NOT EXISTS part_index(k TEXT PRIMARY KEY,seal TEXT NOT NULL,hash TEXT NOT NULL)');
    sql('CREATE TABLE IF NOT EXISTS part_blocks(k TEXT NOT NULL,n INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(k,n))');
  });
  const held=()=>sql("SELECT 1 FROM originals WHERE resource='kv-writers'").length>0;
  if(take&&!held()){
    for(const entry of entries){
      const tuple=entry[4],key=name(tuple[2]);
      const [old]=sql('SELECT seal,hash FROM part_index WHERE k=?',key);
      if(old){check(old.seal===seal);continue;}
      const total=tuple.slice(4).reduce((sum,[n])=>sum+n,0);
      const raw=await env.PLAN_IMPORT_PARTS.get(key,'arrayBuffer');
      check(raw instanceof ArrayBuffer&&raw.byteLength===total);
      const bytes=new Uint8Array(raw);
      verify(bytes,tuple);
      storage.transactionSync(()=>{
        if(sql('SELECT 1 FROM part_index WHERE k=?',key).length)return;
        check(!held());
        for(let i=0;i<total;i+=chunk){
          sql('INSERT INTO part_blocks(k,n,data) VALUES(?,?,?)',key,i/chunk,bytes.slice(i,i+chunk).buffer);
        }
        check(digest(packed(sql,key))===digest(bytes));
        sql('INSERT INTO part_index(k,seal,hash) VALUES(?,?,?)',key,seal,digest(bytes));
      });
    }
  }
  const keys=new Set(entries.map(row=>name(row[4][2])));
  const rows=sql('SELECT k,seal FROM part_index LIMIT 101');
  check(rows.length===entries.length&&rows.every(r=>r.seal===seal&&keys.delete(r.k)));
}

// Private service binding to the command Worker's PLAN_PARTS and to the
// packed read Worker's PARTS. No list, put, delete, reset, or fallback.
export function readSealedPart(storage,env,key,type){
  try{
    check(env.PLAN_STORAGE_KV_MODE==='sealed-parts-v1'&&env.PLAN_STORAGE_MODE==='source-locks-v1'&&
      type==='stream'&&typeof key==='string'&&/^private\/plan-v2\/[a-f0-9-]{36}\/packed-v1\.bin$/.test(key));
    const sql=sqlOf(storage);
    const bytes=storage.transactionSync(()=>{
      const [row]=sql(`SELECT p.hash FROM part_index p JOIN originals o ON p.seal=o.seal
        WHERE p.k=? AND o.resource='kv-writers' AND o.closed=0 AND o.hold IS NOT NULL
          AND o.config=? AND NOT EXISTS(SELECT 1 FROM originals WHERE closed<>0)`,key,digest(env.PLAN_STORAGE_SCOPE));
      check(row);
      const bytes=packed(sql,key);
      check(digest(bytes)===row.hash);
      return bytes;
    });
    return new ReadableStream({type:'bytes',start(controller){controller.enqueue(bytes);controller.close();}});
  }catch{throw Error('PLAN_STORAGE_CLOSED');}
}
