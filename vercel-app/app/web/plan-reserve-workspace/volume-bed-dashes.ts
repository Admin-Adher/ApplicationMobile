// All distances use the pitch of two enclosed, aligned pillows. The
// mattress edges must alternate ink and clear paper, including both
// corners and the middle stroke. A solid rectangle is not a match.
export function dashedMattress(pitch:number,
  line:(u:number,v:number,s:number,t:number)=>number,
  dark:(u:number,v:number)=>boolean){
  if(pitch<12||pitch>42)return;
  // Require a compact dark bedside marker just outside the pillow pair.
  let marker=false;
  for(const side of [-1,1])for(let v=1.28;v<1.68&&!marker;v+=.08){
    let filled=0;
    for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++)if(i*i+j*j<=5&&dark(i*.066,(v+j*.066)*side))filled++;
    if(filled>=13&&(!dark(.30,v*side)||!dark(.34,v*side)))marker=true;
  }
  if(!marker)return;
  function peak(lo:number,hi:number,test:(value:number)=>number,min:number){
    let best:number|undefined;
    for(let t=lo;t<=hi;t+=.45/pitch){
      const score=test(t);
      if(score>min){min=score;best=t;}
    }
    return best;
  }
  const foot=peak(1.70,2.88,u=>
    line(u,-1,u,-.74)+line(u,.74,u,1)+line(u,-.13,u,.13)-
    line(u,-.59,u,-.34)-line(u,.34,u,.59),1.85);
  if(!foot)return;
  const edge=(side:number)=>peak(.89,1.14,w=>{
    const run=(a:number,b:number)=>line(foot*(1-a),w*side,foot*(1-b),w*side);
    return run(0,.12)+run(.35,.47)+run(.72,.86)-run(.17,.28)-run(.54,.65);
  },2.1);
  const left=edge(-1),right=edge(1);
  if(!left||!right||Math.abs(left-right)>.16)return;
  const head=peak(.2,.48,u=>line(-u,-.9,-u,.9),.88);
  if(!head)return;
  // Require a diagonal fabric edge that cannot be explained by a shelf
  // parallel to the pillows or by a hatched area.
  for(const side of [-1,1])for(let near=.15;near<.4;near+=.03)for(let drift=.15;drift<=.38;drift+=.025){
    if(line(near,side*.8,near+drift,-side*.8)>.88 &&
       line(near+.21,side*.8,near+drift+.21,-side*.8)<.24 &&
       line(near,-side*.8,near+drift,side*.8)<.70)return {foot,left,right,head};
  }
}
