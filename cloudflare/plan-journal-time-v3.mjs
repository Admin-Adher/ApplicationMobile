// Only the verifier's immutable command record supplies these two values.
// The approved instant is business data. Never substitute it for Date.now()
// when checking authorizations, fences, grants or active generations.
export function journalTiming(value,admission=false){
  const now=Date.now();
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).length!==2||
    !Object.hasOwn(value,'businessAt')||!Object.hasOwn(value,'validUntil'))throw Error('PLAN_JOURNAL_CLOSED');
  const {businessAt,validUntil}=value;
  if(!Number.isSafeInteger(businessAt)||!Number.isSafeInteger(validUntil)||businessAt>now||
    (admission&&now-businessAt>20000)||validUntil<=now||validUntil-businessAt>300000)
    throw Error('PLAN_JOURNAL_CLOSED');
  return Object.freeze({businessAt,validUntil});
}

export function businessTimestamp(timing){
  return timing===undefined?new Date().toISOString():new Date(journalTiming(timing).businessAt).toISOString();
}
