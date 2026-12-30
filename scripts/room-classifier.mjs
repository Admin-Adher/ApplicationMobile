// Multinomial logistic regression on sparse binary features. Deduplicate
// identical vectors for full-batch descent, preserving sample frequencies.
export function train(samples,labels,extract,epochs=1400){
  const vectors=new Map(), weights={};
  for(const [text,label] of samples){
    const x=extract(text), key=x.join(',');
    for(const feature of x)weights[feature]??=labels.map(()=>0);
    const counts=vectors.get(key)??{x,y:labels.map(()=>0),n:0};
    counts.y[labels.indexOf(label)]++;
    counts.n++;
    vectors.set(key,counts);
  }
  for(let epoch=0;epoch<epochs;epoch++){
    const delta=Object.fromEntries(Object.keys(weights).map(k=>[k,labels.map(()=>0)]));
    for(const {x,y,n} of vectors.values()){
      const scores=labels.map((_,k)=>Math.exp(x.reduce((s,t)=>s+weights[t][k],0)));
      const denom=scores.reduce((a,b)=>a+b);
      for(const t of x)for(let k=0;k<labels.length;k++)delta[t][k]+=y[k]-n*scores[k]/denom;
    }
    for(const [t,w] of Object.entries(weights))for(let k=0;k<labels.length;k++){
      w[k]+=1.5*(delta[t][k]/samples.size-0.00015*w[k]);
    }
  }
  console.log(samples.size+' synthetic queries, '+vectors.size+' feature patterns, '+Object.keys(weights).length+' weights per label.');
  return {labels,samples:samples.size,weights};
}
