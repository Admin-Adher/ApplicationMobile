type Span={lo:number;hi:number;score:number};
type Sample=(t:number,d:number)=>number;
const radial=Array.from({length:16},(_,i)=>{
  const angle=.18+1.23*i/15;
  return {c:Math.cos(angle),s:Math.sin(angle)};
});

// A door swinging both ways has two opposed arcs, both centred on the
// same hinge, with one printed leaf on each side and a thin closed line.
export function pairedSwings(L:number,ink:Sample,gap:boolean):Span[]{
  const out:Span[]=gap?[]:adjacent(L,ink);
  let budget=220;
  const cross=(t:number,d:number,limit:number)=>ink(t,d)>limit||ink(t-.72,d)>limit||ink(t+.72,d)>limit;
  for(let h=1;h<L-1;h++){
    // The rays should extend beyond the surrounding wall thickness.
    if(gap&&h>30)break;
    const leftRay=Math.max(ink(h,-6),ink(h-.72,-6),ink(h+.72,-6));
    if(leftRay<76)continue;
    const rightRay=Math.max(ink(h,6),ink(h-.72,6),ink(h+.72,6));
    if(rightRay<76)continue;
    let left=Number(leftRay>76),right=Number(rightRay>76);
    for(let d=4;d<=10;d+=2){
      if(d===6)continue;
      if(cross(h,-d,76))left++;
      if(cross(h,d,76))right++;
    }
    if(Math.min(left,right)<3)continue;
    for(const dir of [-1,1])for(let n=12;n<=19;n++){
      const end=h+dir*n;
      const start=Math.min(h,end);
      if(end<1||end>L-1||gap&&Math.abs(start-6)>5)continue;
      if(--budget<0)return out;
      for(const z of [0,-1,1,-2,2]){
        let thin=0,clear=0;
        for(let i=1;i<=9;i++){
          const t=h+dir*n*i/10;
          if(ink(t,z+3)<55&&ink(t,z-3)<55&&(ink(t,z)>112||ink(t,z-1)>112||ink(t,z+1)>112))thin++;
          // At most two of nine samples may fail. Test the surrounding
          // white space only after the thin line can actually qualify.
          if(i-thin>2)break;
        }
        if(thin<7)continue;
        for(let i=1;i<=9;i++){
          const t=h+dir*n*i/10;
          for(const d of [-.5,-.3,.3,.5])if(ink(t,z+n*d)<60)clear++;
          if(4*i-clear>7)break;
        }
        if(clear<29)continue;
        // Both jambs must have support outside the arc, even where an
        // existing trace stops just short of the hinge.
        let jambs=0;
        for(const tip of [h,end]){
          let solid=0;
          for(let j=1;j<=4;j++){
            const t=tip+(tip===h?-dir:dir)*j;
            if(ink(t,z)>105||ink(t,z-1)>105||ink(t,z+1)>105)solid++;
          }
          if(solid>=3)jambs++;
        }
        if(jambs<2)continue;
        let score=0;
        for(const side of [-1,1]){
          let hits=0,ray=0,blank=0;
          for(let j=2;j<n;j++){
            const d=z+side*j;
            if(cross(h,d,75))ray++;
          }
          for(let j=n+2;j<=n+4;j++)if(ink(h,z+side*j)<60)blank++;
          if(ray<(n-2)*.82||blank<2)break;
          for(const {s,c} of radial){
            const at=(dr:number)=>ink(h+dir*c*(n+dr),z+side*s*(n+dr));
            if(Math.max(at(0),at(-.75),at(.75))>80&&at(-2.2)<80&&at(2.2)<80)hits++;
          }
          if(hits<10)break;
          score+=hits;
        }
        if(score>=21)out.push({lo:start/L,hi:Math.max(h,end)/L,score:score+thin+clear*.2});
      }
    }
  }
  return out;
}

// Two adjacent enclosures can each have a leaf parked against the
// separating partition. Preserve the divider and its two door jambs.
function adjacent(L:number,ink:Sample):Span[]{
  if(L<32)return [];
  const out:Span[]=[];
  let budget=60;
  for(const s of [-1,1])for(let m=15;m<=L-15;m++){
    if(ink(m,s*7)<130||ink(m,s*11)<130||ink(m,s*17)<130||ink(m,s*19)<130)continue;
    const at=(t:number,d:number)=>ink(m+t,s*d);
    if(--budget<0)return out;
    let dark=0;
    for(let d=3;d<=13;d++)if(at(-1,d)>125&&at(1,d)>125)dark++;
    if(dark<9)continue;
    const matches:{score:number;r:number}[]=[];
    for(const dir of [-1,1]){
      const read=(x:number,y:number)=>at(dir*(x+2),y);
      let best={score:0,r:0};
      for(let r=12;r<=17;r++){
        if(m+dir*(r+2)<1||m+dir*(r+2)>L-1)continue;
        let base=0,clear=0,tip=0;
        for(let i=1;i<=9;i++){
          const x=r*i/10;
          if(Math.max(read(x,0),read(x,-1),read(x,1))>125)base++;
          for(const d of [4,6,8,-4,-7])if(read(x,d)<65)clear++;
          if(Math.max(read(0,x),read(-.75,x))>110)tip++;
          if(base+9-i<8||tip+9-i<8||clear+5*(9-i)<39)break;
        }
        if(base<8||tip<8||clear<39)continue;
        for(const z of [-1,0,1,2]){
          let hits=0,strong=0;
          const bins=[0,0,0];
          for(let j=0;j<15;j++){
            const angle=.21+1.16*j/14;
            const c=Math.cos(angle),v=Math.sin(angle);
            const sample=(dr:number)=>read(c*(r+dr),z+v*(r+dr));
            const peak=Math.max(sample(-.7),sample(0),sample(.7));
            if(peak>85&&sample(-2)<95&&sample(2)<95){
              hits++;bins[Math.floor(j/5)]++;if(peak>140)strong++;
            }
          }
          if(hits<11||strong<6||Math.min(...bins)<2)continue;
          const score=hits+strong*.3+clear*.1;
          if(score>best.score)best={score,r};
        }
      }
      if(!best.r)break;
      matches.push(best);
    }
    if(matches.length<2||Math.abs(matches[0].r-matches[1].r)>2)continue;
    const score=matches[0].score+matches[1].score+20;
    out.push({lo:(m-2-matches[0].r)/L,hi:(m-2)/L,score},{lo:(m+2)/L,hi:(m+2+matches[1].r)/L,score});
  }
  return out;
}
