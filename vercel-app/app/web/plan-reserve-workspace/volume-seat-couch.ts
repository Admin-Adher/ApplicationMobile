import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { Point } from '../../../../lib/copilot/plan-intelligence';

type Patch=Point & {cx:number;cy:number;w:number;h:number;area:number};
type Read=(left:number,top:number,right:number,bottom:number,limit:number)=>Patch[];

// A sectional has two adjacent strips along the back, a long return,
// three distinct pillows and a shorter seat panel facing the low table.
// Search both paper axes. Only measure closed regions near a possible back.
export function sectionalCouches(sheet:SheetPixels,footprints:Point[][],onSlab:(p:Point)=>boolean,read:Read,canExtend?:(quad:Point[])=>boolean){
  const {pixels,width:w,height:h}=sheet;
  const sofas:Point[][]=[],lowTables:Point[][]=[];
  const points=footprints.flat(),xs=points.map(p=>p.x*w/100),ys=points.map(p=>p.y*h/100);
  let budget=Math.min(2*w*h,1800000),probes=12000;
  for(const turned of [false,true]){
    const along=turned?ys:xs,across=turned?xs:ys;
    const minX=Math.floor(Math.min(...along)),maxX=Math.ceil(Math.max(...along));
    const minY=Math.floor(Math.min(...across)),maxY=Math.ceil(Math.max(...across));
    const ink=(x:number,y:number)=>{
      const c=pixels[turned?x*w+y:y*w+x];
      return (c&255)+(c>>>8&255)+(c>>>16&255)<=3*226;
    };
    for(let y=minY+2;y<maxY-1;y+=3){
      let prev=0,stop=0;
      for(let x=minX;x<maxX;){
        if(ink(x,y)){x++;continue;}
        const from=x++;
        while(x<maxX&&!ink(x,y))x++;
        const begin=prev,end=stop,len=x-begin,left=end-begin,right=x-from;
        prev=from;stop=x;
        const short=Math.min(left,right);
        if(begin<=minX||x===maxX||len<72||len>202||short<.29*len||short>.415*len||from-end>4)continue;
        if(--probes<0)return {sofas,lowTables};
        const band=(i:number)=>{
          let a=y,b=y;
          while(a>minY&&y-a<.1*len&&!ink(i,a-1))a--;
          while(b+1<maxY&&b-y<.1*len&&!ink(i,b+1))b++;
          return [a,b];
        };
        const [a,b]=band((begin+end)>>1),[c,d]=band((from+x)>>1);
        if(Math.abs(a-c)>1||Math.abs(b-d)>1||Math.min(b-a+1,d-c+1)<.03*len||
          Math.max(b-a+1,d-c+1)>.086*len||y-a>2)continue;
        const l=Math.max(minX,begin-5),r=Math.min(maxX,x+5);
        const t=Math.max(minY,a-Math.ceil(.84*len)),bottom=Math.min(maxY,b+Math.ceil(.84*len));
        if((budget-=(r-l)*(bottom-t))<0)return {sofas,lowTables};
        const limit=.32*len*len;
        const parts=turned?read(t,l,bottom,r,limit):read(l,t,r,bottom,limit);
        const direction=left<right?1:-1,start=direction>0?begin:x,back=(a+b+1)/2;
        const group=parts.map(p=>({
          u:((turned?p.y:p.x)-start)*direction/len,v:((turned?p.x:p.y)-back)/len,
          width:(turned?p.h:p.w)/len,depth:(turned?p.w:p.h)/len,
          skew:(turned?p.cx-p.x:p.cy-p.y)/len,fill:p.area/(p.w*p.h),
        }));
        const joint=short/len;
        const strip=(lo:number,hi:number)=>group.some(p=>Math.abs(p.v)<.012&&p.fill>.85&&
          p.depth>=.025&&p.depth<=.09&&Math.abs(p.u-(lo+hi)/2)<.024&&Math.abs(p.width-(hi-lo))<.04);
        if(!strip(0,joint)||!strip(joint,1))continue;
        for(const face of [-1,1]){
          const panel=group.find(p=>Math.abs(p.u-(1+joint)/2)<.035&&Math.abs(p.width-(1-joint))<.045&&
            p.depth>.29&&p.depth<.42&&Math.abs(face*p.v-p.depth/2)<.08&&
            p.fill>.38&&p.fill<.62&&face*p.skew>.045&&face*p.skew<.13);
          if(!panel)continue;
          const side=group.find(p=>Math.abs(p.u-joint/2)<.035&&Math.abs(p.width-joint)<.045&&
            p.depth>1.45*panel.depth&&p.depth<2.1*panel.depth&&Math.abs(face*p.v-p.depth/2)<.08&&
            p.fill>.5&&p.fill<.8&&face*p.skew>.035);
          if(!side)continue;
          const pillows=group.filter(p=>p.width>.115&&p.width<.19&&p.depth>.095&&p.depth<.155&&
            p.fill>.67&&p.fill<.89&&face*p.v>.12&&face*p.v<.24).sort((a,b)=>a.u-b.u);
          if(pillows.length!==3||pillows[0].u<.16||pillows[0].u>joint||pillows[2].u<.8||
            pillows.some((p,i)=>i>0&&Math.abs(p.u-pillows[i-1].u-.31)>.055))continue;
          const front=face*panel.v+panel.depth/2;
          const table=group.filter(p=>Math.abs(p.u-panel.u)<.065&&p.width>.52*panel.width&&
            p.width<.8*panel.width&&p.width>1.7*p.depth&&p.width<2.4*p.depth&&p.fill>.89&&
            face*p.v-front>.14&&face*p.v-front<.36&&face*p.v-front>p.depth/2+.03);
          if(table.length!==1)continue;
          const point=(u:number,v:number)=>{
            const s=start+direction*u*len,z=back+face*v*len;
            return {x:(turned?z:s)*100/w,y:(turned?s:z)*100/h};
          };
          const box=(u:number,v:number,width:number,depth:number)=>[point(u,v),point(u+width,v),
            point(u+width,v+depth),point(u,v+depth)];
          const behind=-(b-a+1)/(2*len),sofa=box(0,behind,1,front-behind);
          const q=table[0],low=box(q.u-q.width/2,face*q.v-q.depth/2,q.width,q.depth);
          if(![...sofa,...low,point(.5,front/2),point(q.u,face*q.v),point(side.u,face*side.v+side.depth/2)]
            .every(onSlab))continue;
          sofas.push(sofa);
          // Keep only the measured extension beyond the shared seat. The
          // renderer groups this perpendicular piece by its exact joint.
          const reach=face*side.v+side.depth/2,edge=side.u+side.width/2;
          const extension=[sofa[3],point(0,reach),point(edge,reach),point(edge,front)];
          if(canExtend&&reach>front&&edge<q.u-q.width/2&&canExtend(extension)&&
            [0,.5,1].every(u=>[front,(front+reach)/2,reach].every(v=>onSlab(point(u*edge,v)))))
            sofas.push(extension);
          lowTables.push(low);
          if(sofas.length>=32)return {sofas,lowTables};
        }
      }
    }
  }
  return {sofas,lowTables};
}
