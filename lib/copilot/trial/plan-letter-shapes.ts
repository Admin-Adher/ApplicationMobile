import {alphabet,coefficients} from './plan-letter-weights';
import type {Point} from '../plan-intelligence';
type Stroke={p:Point[];pen:number};
type Box={x:number;y:number;r:number;b:number;pen:number;paths:Point[][]};
type Result=Point&{text:string;h:number;w:number;u:number;v:number};
type Glyph={x:number;y:number;h:number;w:number;code:string;score:number};
const length=(b:Box)=>Math.max(b.r-b.x,b.b-b.y);
const centre=(b:Box)=>({x:(b.x+b.r)/2,y:(b.y+b.b)/2});
// Join pen lifts, not successive characters. The same outlines may be
// emitted as a single path, individual strokes or in a different order.
function groups(paths:Stroke[]){
  const boxes:Box[]=[];
  let budget=9000000;
  for(const {p,pen} of paths){
    if(p.length<2||p.length>320||pen>3.1)continue;
    if((budget-=p.length)<0)return [];
    const xs=p.map(q=>q.x),ys=p.map(q=>q.y);
    const o={x:Math.min(...xs),y:Math.min(...ys),r:Math.max(...xs),b:Math.max(...ys),pen,paths:[p]};
    if(length(o)>.18&&length(o)<32)boxes.push(o);
  }
  boxes.sort((a,b)=>a.x-b.x);
  const merged:Box[]=[],buckets=new Map<number,Set<Box>>();
  const row=(v:number)=>Math.floor(v/18);
  for(const m of boxes){
    const eps=Math.min(.33,Math.max(.09,m.pen*.32));
    for(let y=row(m.y-.35);y<=row(m.b+.35);y++)for(const n of buckets.get(y)??[]){
      if(n.r+.34<m.x){for(let k=row(n.y);k<=row(n.b);k++)buckets.get(k)?.delete(n);merged.push(n);continue}
      if(--budget<=0)return [];
      if(Math.abs(m.pen-n.pen)>.04||m.x>n.r+eps||m.y>n.b+eps||n.y>m.b+eps)continue;
      if(Math.max(m.r,n.r)-Math.min(m.x,n.x)>32||Math.max(m.b,n.b)-Math.min(m.y,n.y)>32||n.paths.length+m.paths.length>86)continue;
      m.paths.push(...n.paths);for(let k=row(n.y);k<=row(n.b);k++)buckets.get(k)?.delete(n);
      m.x=Math.min(m.x,n.x);m.y=Math.min(m.y,n.y);m.r=Math.max(m.r,n.r);m.b=Math.max(m.b,n.b);
    }
    for(let y=row(m.y);y<=row(m.b);y++){
      if(!buckets.has(y))buckets.set(y,new Set());
      buckets.get(y)!.add(m);
    }
  }
  return merged.concat([...new Set([...buckets.values()].flatMap(b=>[...b]))]).filter(b=>length(b)>=2&&length(b)<31);
}
function bitmap(b:Box){
  const grid=new Uint8Array(400);
  const x=(p:Point)=>(p.x-b.x)*19/(b.r-b.x||1),y=(p:Point)=>(p.y-b.y)*19/(b.b-b.y||1);
  for(const path of b.paths)for(let i=1;i<path.length;i++){
    const u=x(path[i-1]),v=y(path[i-1]),dx=x(path[i])-u,dy=y(path[i])-v;
    const steps=Math.ceil(Math.max(Math.abs(dx),Math.abs(dy))*2)||1;
    for(let n=0;n<=steps;n++)grid[Math.round(v+dy*n/steps)*20+Math.round(u+dx*n/steps)]=1;
  }
  const a=new Uint8Array(100);
  for(let i=0;i<400;i++)if(grid[i])a[Math.floor(i/40)*10+Math.floor((i%20)/2)]++;
  return a;
}
function classify(grid:Uint8Array,u:number,v:number){
  const occupied:number[]=[];let sq=0;
  for(let i=0;i<100;i++){
    const x=i%10,y=Math.floor(i/10);
    const j=u===1?i:u===-1?99-i:v===1?(9-x)*10+y:x*10+9-y;
    if(grid[i]){occupied.push(j,grid[i]);sq+=grid[i]*grid[i]}
  }
  let score=-Infinity,code='';
  for(let i=0;i<alphabet.length;i++){
    let sum=0;const w=coefficients[i];
    for(let j=0;j<occupied.length;j+=2)sum+=w[occupied[j]]*occupied[j+1];
    if(sum>score){score=sum;code=alphabet[i]}
  }
  return {code,score:score/Math.sqrt(sq||1)/1000};
}
export function readWords(paths:Stroke[],wanted:string[]):Result[]{
  const out:Result[]=[];
  if(!wanted.length||paths.length>95000)return out;
  const boxes=groups(paths);if(boxes.length>42000)return out;
  const maps=new Map<Box,Uint8Array>();
  let work=3500000;
  for(const [u,v]of [[1,0],[0,-1],[0,1],[-1,0]]){
    const glyphs:Glyph[]=[];
    for(const b of boxes){
      const h=u?b.b-b.y:b.r-b.x,w=u?b.r-b.x:b.b-b.y;
      if(h<2.15||w>h*1.6||h<b.pen*2.7)continue;
      const p=centre(b);
      if(w<h*.08&&(!wanted.some(s=>s.includes('I'))||b.paths.length!==1))continue;
      const mat=maps.get(b)??bitmap(b);maps.set(b,mat);
      const c=w<h*.08?{code:'I',score:.8}:classify(mat,u,v);
      if(c.score<.23)continue;
      glyphs.push({x:p.x*u+p.y*v,y:p.y*u-p.x*v,h,w,...c});
    }
    glyphs.sort((a,b)=>a.x-b.x);
    for(let i=0;i<glyphs.length;i++){
      const g=glyphs[i];
      for(const token of wanted){
        if(token.length<2||g.code!==token[0])continue;
        let j=i,sum=g.score;
        for(let n=1;n<token.length;n++){
          const prev=glyphs[j],end=prev.x+prev.w*.5;let found=false;
          while(++j<glyphs.length){
            if(--work<0)return [];
            const t=glyphs[j];
            if(t.x>end+g.h*1.36)break;
            if(Math.abs(t.h-g.h)>g.h*.18||Math.abs(t.y-g.y)>g.h*.14)continue;
            const gap=t.x-t.w*.5-end;
            if(gap<-.06*g.h)continue;
            if(gap>.63*g.h||t.code!==token[n])break;
            found=true;sum+=t.score;break;
          }
          if(!found)break;
          if(n===token.length-1&&sum/token.length>.38){
            const adjacent=(t:Glyph,delta:number)=>delta>=-.04*g.h&&delta<.51*g.h&&Math.abs(t.h-g.h)<g.h*.16&&Math.abs(t.y-g.y)<g.h*.13;
            let embedded=false;
            for(let k=i-1;k>=0&&g.x-glyphs[k].x<g.h*2;k--){const t=glyphs[k];if(adjacent(t,g.x-.5*g.w-t.x-.5*t.w)){embedded=true;break}}
            const last=glyphs[j];
            for(let k=j+1;k<glyphs.length&&glyphs[k].x-last.x<g.h*2;k++){const t=glyphs[k];if(adjacent(t,t.x-.5*t.w-last.x-.5*last.w)){embedded=true;break}}
            if(embedded)break;
            const hi=glyphs[j].x+glyphs[j].w*.5,lo=g.x-g.w*.5,x=(lo+hi)/2;
            out.push({text:token,x:x*u-g.y*v,y:g.y*u+x*v,h:g.h,w:hi-lo,u,v});
            if(out.length>1500)return [];
          }
        }
      }
    }
  }
  return out;
}
