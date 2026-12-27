// Pure operator-side conversion of already verified transfer rows. No reads,
// clocks, writes, credentials or grants. This does not authenticate a backup.
// Its caller must verify *every* family and the closing transfer header first.
export function reserveInventoryFromRows(scope,rows) {
  const fail=()=>{throw Error('RESERVE_INVENTORY');};
  const check=value=>{if(!value)fail();};
  const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  const id=x=>typeof x==='string'&&x.length>0&&x.length<=255&&x===x.trim()&&
    !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(x);
  const uuid=x=>id(x)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
  const counter=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647;
  const states=['open','in_progress','waiting','verification','closed'];
  const present=(set,key)=>{check(!set.has(key));set.add(key);};
  const copy=x=>Array.isArray(x)?x.map(copy):object(x)
    ?Object.fromEntries(Object.entries(x).map(([k,v])=>[k,copy(v)])):x;
  // Validate calendar fields on the whole second. Never pass fractional
  // digits through Date or floating point: event ordering is microsecond based.
  function utc(value) {
    check(typeof value==='string');
    const parts=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:\+00:00|Z)$/.exec(value);
    check(parts&&parts[0]===value);
    const second=parts[1]+'.000Z';
    check(Number.isFinite(Date.parse(second))&&new Date(second).toISOString()===second);
    return parts[1]+'.'+(parts[2]??'').padEnd(6,'0')+'Z';
  }

  try {
    check(object(scope)&&object(rows)&&uuid(scope.org)&&id(scope.site)&&scope.site!=='*');
    const {manifest,org,site}=scope,expected={};
    for(const kind of ['plans','counters','assignments','reserves','events','receipts']) {
      const total=manifest?.[kind]?.total;
      check(Number.isSafeInteger(total)&&total>=0&&Array.isArray(rows[kind])&&rows[kind].length===total);
      if(kind!=='counters')expected[kind]=total;
      for(const row of rows[kind]) {
        check(object(row));
        if(kind!=='receipts'||Object.hasOwn(row,'organization_id'))check(row.organization_id===org);
        if(['reserves','plans'].includes(kind)||Object.hasOwn(row,'chantier_id'))check(row.chantier_id===site);
      }
    }
    check(expected.plans>0);
    const ids=new Set(),counters=new Map(),assignmentsByReserve=new Map(),numbers=new Set();
    for(const p of rows.plans) {
      check(id(p.id));present(ids,p.id);
    }
    for(const c of rows.counters) {
      check(ids.has(c.plan_id)&&!counters.has(c.plan_id)&&counter(c.last_number));
      counters.set(c.plan_id,c.last_number);
    }
    // A counter may remain above all live numbers after a move or deletion.
    // Never reconstruct or lower it from the visible pins.
    const pair=(a,b)=>JSON.stringify([a,b]);
    const assignments=rows.assignments.map(({plan_id:plan,reserve_id:reserve,plan_number:number})=>{
      check(id(reserve)&&counters.has(plan)&&counter(number)&&number>0&&number<=counters.get(plan));
      const key=pair(plan,reserve);
      check(!assignmentsByReserve.has(key));
      assignmentsByReserve.set(key,number);
      present(numbers,pair(plan,number));
      return {plan,reserve,number};
    });
    const plans=rows.plans.map(p=>({
      id:p.id,lastNumber:counters.get(p.id)??0,
      disabled:p.deleted_at!==null||p.file_deleted_at!==null||p.replaced_by_plan_id!==null||
        p.is_latest_revision===false||!['pdf','image'].includes(p.file_type),
    }));
    const current=new Set(),ledger=new Set(),operations=new Set();
    const reserves=rows.reserves.map(row=>{
      check(id(row.id)&&states.includes(row.status)&&Number.isSafeInteger(row.version)&&row.version>=1);
      present(current,row.id);
      check(row.plan_id===null?row.plan_number===null:
        (ids.has(row.plan_id)&&counter(row.plan_number)&&
          assignmentsByReserve.get(pair(row.plan_id,row.id))===row.plan_number));
      check((row.plan_x===null&&row.plan_y===null)||
        [row.plan_x,row.plan_y].every(n=>Number.isFinite(n)&&n>=0&&n<=100));
      return copy(row);
    });
    const events=rows.events.map(e=>{
      const key=Number.isSafeInteger(e.id)&&e.id>=0?String(e.id):e.id;
      check(id(key)&&current.has(e.reserve_id)&&states.includes(e.to_status));
      present(ledger,key);
      return {...copy(e),id:key,occurred_at:utc(e.occurred_at),created_at:utc(e.created_at)};
    });
    const receipts=rows.receipts.map(r=>{
      const {operation_id:operation,actor_id:actor,entity_id:reserve,request_hash:requestHash,result}=r;
      check(id(operation)&&uuid(actor)&&r.entity_type==='reserve'&&current.has(reserve)&&
        typeof requestHash==='string'&&/^[a-f0-9]{64}$/.test(requestHash));
      present(operations,operation);
      check(object(result)&&result.reserve_id===reserve&&['ok','forbidden','deleted','conflict','version_conflict',
        'not_found','invalid_payload','duplicate_operation_mismatch'].includes(result.status));
      // The unmodified journal projects the following keys only. Reject any
      // receipt that could otherwise be silently truncated during bootstrap.
      for(const [key,value] of Object.entries(result)) {
        if(key==='status'||key==='reserve_id')continue;
        check(['version','current_version','plan_number'].includes(key)&&Number.isSafeInteger(value)&&value>=0);
      }
      return {operation,actor,reserve,requestHash,receipt:copy(result)};
    });
    return {plans,reserves,assignments,events,receipts,expected};
  }catch{fail();}
}
