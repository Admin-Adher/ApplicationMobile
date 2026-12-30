type Bowl={x:number;y:number;length:number;width:number;u:number;v:number};
type Sample=(x:number,y:number)=>number;
type Normal=(x:number,y:number,u:number,v:number,sample:Sample)=>{u:number;v:number}|undefined;

// Closed pans with a shallow rectangular cistern. Verify a flat back,
// two straight sides, a semicircle and a clear aisle in the wall frame.
// No bidet, washbasin or second pan is inferred from a detected one.
export function closedPans(regions:Bowl[],tubs:Bowl[],sample:Sample,normal:Normal,supported:(p:Bowl)=>boolean){
  const found:Bowl[]=[];
  const tanks=regions.filter(q=>q.width>=2.6&&q.width<=5&&q.length>3*q.width&&q.length<5.5*q.width);
  for(const p of regions){
    const l=p.length,b=p.width;
    if(l<9.3||l>21||b<7.4||b>16||l<1.10*b||l>1.78*b)continue;
    for(const sign of [-1,1]){
      const rawU=sign*p.u,rawV=sign*p.v;
      const axis=normal(p.x-.84*l*rawU,p.y-.84*l*rawV,rawU,rawV,sample);
      if(!axis)continue;
      const {u,v}=axis;
      // A leader can split a pan along its length. Recenter only on a
      // separate transverse cistern whose two shoulders can be verified.
      const narrow=l>1.70*b;
      const tank=narrow&&tanks.length<256?tanks.find(q=>{
        const dx=p.x-q.x,dy=p.y-q.y,t=u*dx+v*dy;
        return q.length>.75*l&&q.length<.95*l&&Math.abs(q.u*u+q.v*v)<.06&&
          t>.61*l&&t<.77*l&&Math.abs(dx*v-dy*u)<.16*l;
      }):undefined;
      if(narrow&&!tank)continue;
      const r=tank?tank.length/2:b*.60;
      const shift=tank?(tank.y-p.y)*u-(tank.x-p.x)*v:0;
      const x=p.x-v*shift,y=p.y+u*shift;
      const at=(t:number,d:number)=>sample(x+t*u-d*v,y+t*v+d*u);
      const mark=(t:number,d:number)=>Math.min(at(t,d),at(t+.8,d),at(t-.8,d))<215;
      let flat=0,back=0,arc=0,clear=0,light=0;
      for(let j=-5;j<=5;j++){
        const d=j*.16*r;
        if(mark(-.54*l,d))flat++;
        if(mark(-.54*l-.60*r,d))back++;
        const t=l*.18+Math.sqrt(r*r-d*d);
        if(mark(t,d))arc++;
        if(at(t+r*.52,d)>220)clear++;
        for(let k=-2;k<=2;k++)if(at(k*l*.17,d*.75)>222)light++;
      }
      let sides=0,corners=0,support=0;
      for(const side of [-1,1]){
        for(let j=-5;j<=2;j++){
          const t=j*.09*l;
          if(Math.min(at(t,side*(r-1)),at(t,side*r),at(t,side*(r+1)))<215)sides++;
        }
        for(const a of [.75,.95,1.15]){
          const c=Math.cos(a),s=Math.sin(a);
          if(mark(.18*l+r*c,side*r*s)&&at(.18*l+(r+2)*c,side*(r+2)*s)>220)corners++;
        }
        for(let j=12;j<=19;j++){
          const d=side*j*.1*r;
          if([.65,.8,.95,1.1].some(k=>mark(-.54*l-k*r,d)))support++;
        }
      }
      if(flat<9||back<8||arc<8||clear<6||light<(tank?43:51)||sides<14||corners<4||support<12)continue;
      const front=l*.18+r,rear=.54*l+.60*r;
      // On a rectangle both front corners stay clear right up to the
      // straight rim. A rounded pan turns inside the well's bounding box.
      const span=tank?r*1.7:b;
      const rounded=[-1,1].some(side=>[.38,.42,.45].some(k=>
        [.36,.40,.44].some(j=>at(k*l,side*j*span)<218)));
      if(!rounded&&[.48,.5,.52,.54,.56].some(k=>
        [-.84,-.63,-.32,0,.32,.63,.84].every(j=>at(k*l,j*r)<215)))continue;
      const pan={x:x+u*(front-rear)/2,y:y+v*(front-rear)/2,u,v,length:front+rear,width:2*r};
      if(supported(pan))found.push(pan);
      if(found.length>96)return [];
      break;
    }
  }
  // Outside a measured bathroom require repeated pans on the same
  // backing. A lone opposite stall is valid only behind that row.
  const row=found.filter(p=>found.some(q=>{
    const dx=q.x-p.x,dy=q.y-p.y,d=Math.abs(dx*p.v-dy*p.u);
    return d>2*p.width&&d<4*p.width&&Math.abs(dx*p.u+dy*p.v)<1.8&&
      p.u*q.u+p.v*q.v>.999&&Math.abs(p.width-q.width)<1.5;
  }));
  return found.filter(p=>row.includes(p)||tubs.some(t=>Math.hypot(t.x-p.x,t.y-p.y)<t.length*8&&
    p.width>.155*t.length&&p.width<.24*t.length)||
    row.some(q=>{
      const dx=p.x-q.x,dy=p.y-q.y,t=dx*p.u+dy*p.v;
      return t>2.5*p.width&&t<3.7*p.width&&Math.abs(dx*p.v-dy*p.u)<.3*p.width&&
        p.u*q.u+p.v*q.v<-.999&&Math.abs(p.width-q.width)<1.5;
    }));
}
