import {compose,type Operators} from '../plan-extract-vector';
import type {SheetPixels} from '../plan-extract-raster';
import type {InkEvidence,InkRun} from '../plan-ink-types';
import type {Point} from '../plan-intelligence';
import type {SheetKey} from './plan-pipe-key';

type View={width:number;height:number;transform:number[]};
type Text=Point&{w:number;h:number;u:number;v:number;text:string};
type Mark=Text&{code:string;service:string;leader:boolean;tip?:Point};
type Line={a:Point;b:Point;pen:number;ink:string;band:boolean;dash?:boolean;ids?:number[]};
type Track=Line&{marks:Mark[];service?:string;group?:string};
const gap=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
const add=(a:Point,b:Point,v=1)=>({x:a.x+v*b.x,y:a.y+v*b.y});
const dot=(a:Point,b:Point)=>a.x*b.x+a.y*b.y;
const axis=({a,b}:Line)=>({x:(b.x-a.x)/gap(a,b),y:(b.y-a.y)/gap(a,b)});
const mid=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});
const off=(p:Point,q:Point,u:Point)=>(p.y-q.y)*u.x-(p.x-q.x)*u.y;
const along=(p:Point,q:Point,u:Point)=>dot(add(p,q,-1),u);
const horizontal=(m:Text)=>({x:m.u,y:m.v});
const known=new Map([
  ['EFD','Eau froide'],['EFS','Eau froide'],['DCW','Eau froide'],['CW','Eau froide'],
  ['ECD','Eau chaude'],['ECS','Eau chaude'],['DHW','Eau chaude'],['HW','Eau chaude'],
  ['ECR','Bouclage ECS'],['BECS','Bouclage ECS'],['RECS','Bouclage ECS'],['HWC','Bouclage ECS'],['HWR','Bouclage ECS'],['DHWR','Bouclage ECS'],
  ['ERSA','Eau glacée départ'],['ERSR','Eau glacée retour'],['CHWS','Eau glacée départ'],['CHWR','Eau glacée retour'],
]);
const serviceNames=new Set([...known.values(),'Eau chaude retour','Eau refroidie secondaire aller','Eau refroidie secondaire retour']);
function pipeMarks(tags:Text[],key:SheetKey){
  const marks:Mark[]=[];
  for(const t of tags){
    if(key.legend.has(t)||t.h<1||t.w<=0||t.text.length>48)continue;
    const m=t.text.toUpperCase().replace(/\./g,'').replace(/\s*\((?:E|N|EX|EXISTING)\)$/,'').match(/^(?:(EB|EH|UP|DN)[, ]+)?(?:[Ø⌀\d"″/ -]+\s*)?([A-Z]{2,6})(?:[, -]+(?:DN\s*)?[\d\s"″/Ø⌀-]+(?:MM)?)?$/);
    if(!m)continue;
    const code=m[2],service=key.codes.get(code)??known.get(code);
    if(!service||!serviceNames.has(service))continue;
    marks.push({...t,code,service,leader:!!m[1]});
  }
  // An isolated two-letter code could just as well be a schedule column.
  const repeated=marks.filter(t=>!t.leader);
  return repeated.length>=3&&marks.length<=240?marks:[];
}

// Retain the stroke or paired edges of a painted strip, regardless of the
// office's colour choices. No colour is interpreted as a particular fluid.
function waterDrawing(view:View,ops:Operators,layers:Record<string,string>,h:number){
  const ports:Point[]=[],strokes:Line[]=[],bands:Line[]=[],corners:{p:Point;ink:string}[]=[];
  let state={m:view.transform,pen:1,stroke:'#000000',fill:'#000000',ca:1,alpha:1,dash:false};
  const stack:typeof state[]=[],hidden:boolean[]=[];
  let coords=0;
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],args=ops.argsArray[i];
    if(op===10||op===74||op===76){
      if(stack.length>=180)return;
      stack.push({...state});
      if(op===74&&args[0])state.m=compose(state.m,args[0]as number[]);
    }else if(op===11||op===75||op===77){
      const prev=stack.pop();if(prev)state=prev;
    }else if(op===12)state.m=compose(state.m,args as number[]);
    else if(op===2)state.pen=Number(args[0]);
    else if(op===6)state.dash=!!(args[0] as number[])?.length;
    else if(op===58)state.stroke=String(args[0]);
    else if(op===59)state.fill=String(args[0]);
    else if(op===9){
      for(const [k,v]of args[0]as [string,number][]){
        if(k==='ca')state.ca=v;
        if(k==='CA')state.alpha=v;
      }
    }else if(op===69||op===70){
      if(hidden.length>150)return;
      const item=args[1] as {id?:string}|undefined;
      hidden.push(!!hidden[hidden.length-1]||(args[0]==='OC'&&(!item?.id||!layers[item.id])));
    }else if(op===71)hidden.pop();
    else if(op===91&&!hidden[hidden.length-1]){
      const [paint,paths]=args as [number,ArrayLike<number>[]];
      const band=paint===22||paint===23;
      if(!band&&paint!==20&&paint!==24&&paint!==25)continue;
      const {m,pen,stroke,fill,alpha,ca}=state;
      const ink=band?fill:stroke;
      if((band?ca:alpha)<.55||!/^#[0-9a-f]{6}$/i.test(ink)||[1,3,5].every(n=>parseInt(ink.slice(n,n+2),16)>207))continue;
      const width=pen*Math.hypot(m[0],m[1]);
      if(!band&&(width<h*.045||width>h*1.35))continue;
      for(const v of paths){
        if(!v||v[0]!==0||v.length>2050)continue;
        if((coords+=v.length)>1200000||strokes.length>42000||bands.length>4500)return;
        const read=(n:number)=>({x:m[0]*v[n]+m[2]*v[n+1]+m[4],y:m[1]*v[n]+m[3]*v[n+1]+m[5]});
        // An open terminal symbol consists of three equal circular arcs.
        // It must be centred on a true end and never mid-pipe.
        if(!band&&v.length===24&&v[3]===2&&v[10]===2&&v[17]===2&&ports.length<1200){
          const a=read(1),b=read(8),c=read(15),d=read(22),span=gap(a,c);
          if(span>h*.25&&span<h*1.35&&gap(mid(a,c),mid(b,d))<.09*span&&
            [gap(a,b),gap(b,c),gap(c,d),gap(d,a)].every(size=>Math.abs(size/span-Math.SQRT1_2)<.06)){
            const at=mid(a,c);
            const handles=[read(4),read(6),read(11),read(13),read(18),read(20)];
            if(handles.every(q=>gap(q,at)>span*.5&&gap(q,at)<span*.74))ports.push(at);
          }
          continue;
        }
        if(v[3]!==1)continue;
        if(band){
          if(v.length<12||v.length>16||v[6]!==1||v[9]!==1)continue;
          const pts=[read(1),read(4),read(7),read(10)];
          const xs=pts.map(p=>p.x),ys=pts.map(p=>p.y);
          const x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,d=Math.max(...ys)-y;
          if(Math.max(w,d)<h*.7){
            if(corners.length<12000)corners.push({p:{x:x+w/2,y:y+d/2},ink});
            continue;
          }
          if(Math.min(w,d)<h*.025||Math.min(w,d)>h*.65||Math.max(w,d)<Math.min(w,d)*5||
            pts.some(p=>Math.min(p.x-x,x+w-p.x)>.04||Math.min(p.y-y,y+d-p.y)>.04))continue;
          const a=w>d?{x,y:y+d/2}:{x:x+w/2,y},b=w>d?{x:x+w,y:a.y}:{x:a.x,y:y+d};
          bands.push({a,b,ink,pen:Math.min(w,d),band:true});
        }else{
          let a=read(1);
          for(let j=3;j+2<v.length&&v[j]===1;j+=3){
            const b=read(j+1);
            if(gap(a,b)>h*.28)strokes.push({a,b,ink,pen:width,band:false,dash:state.dash,ids:[i]});
            a=b;
          }
        }
      }
    }
  }
  // Two touching, nearly coextensive halves share one centreline.
  const joined:Line[]=[],used=new Set<Line>();
  for(let i=0;i<bands.length;i++){
    const a=bands[i];if(used.has(a))continue;
    const u=axis(a);
    const b=bands.slice(i+1,i+5).find(t=>!used.has(t)&&t.ink===a.ink&&dot(u,axis(t))>.9999&&
      Math.abs(off(a.a,t.a,u))>.02&&Math.abs(Math.abs(off(a.a,t.a,u))-(a.pen+t.pen)/2)<.09&&
      Math.abs(along(a.a,t.a,u))<h*.48&&Math.abs(along(a.b,t.b,u))<h*.48);
    if(!b){joined.push(a);continue}
    used.add(b);
    const left=mid(a.a,b.a),right=mid(a.b,b.b);
    joined.push({a:add(left,u,Math.abs(along(a.a,b.a,u))/2),b:add(right,u,-Math.abs(along(a.b,b.b,u))/2),
      pen:a.pen+b.pen,band:true,ink:a.ink});
  }
  return {strokes,bands:joined,corners,ports};
}

function runs(strokes:Line[],h:number,branches:boolean){
  const buckets=new Map<string,Line[]>();
  for(const s of strokes){
    if(s.pen<h*.088)continue;
    const d=axis(s);
    if(Math.abs(d.x)>.01?d.x<0:d.y<0)[s.a,s.b]=[s.b,s.a];
    const u=axis(s),key=[s.ink,Math.round(s.pen*16),Math.round(u.x*200),Math.round(u.y*200)].join('/');
    if(!buckets.has(key))buckets.set(key,[]);
    buckets.get(key)!.push(s);
  }
  const lines:Line[]=[];
  for(const group of buckets.values()){
    const u=axis(group[0]),origin={x:0,y:0};
    const offset=(s:Line)=>off(s.a,origin,u);
    group.sort((a,b)=>offset(a)-offset(b));
    for(let i=0,j=0;i<group.length;i=j){
      j=i+1;
      while(j<group.length&&offset(group[j])-offset(group[i])<h*.024)j++;
      const series=group.slice(i,j).sort((a,b)=>dot(a.a,u)-dot(b.a,u));
      if(branches){
        // A shared PDF vertex sometimes splits one dash in two.
        for(let i=series.length-1;i>0;i--)if(gap(series[i].a,series[i-1].b)<.08&&
              (series[i].ids?.[0]===series[i-1].ids?.[0]||strokes.length<4500&&!strokes.some(s=>gap(s.a,s.b)>h&&
               Math.abs(dot(axis(s),u))<.03&&Math.abs(off(series[i].a,s.a,axis(s)))<.12&&
               along(series[i].a,s.a,axis(s))>=-.1&&along(series[i].a,s.b,axis(s))<=.1))){
          series[i-1]={...series[i-1],b:series[i].b};series.splice(i,1);
        }
      }
      for(let m=0;m<series.length;m++){
        const s=series[m],w=gap(s.a,s.b);let n=m+1;
        while(n<series.length){
          const prev=series[n-1],t=series[n];
          const space=along(t.a,prev.b,u);
          if(space>h*.86||space<h*.028||gap(t.a,t.b)>h*(branches?11:4.5)||w>h*(branches?11:4.5)||
             Math.abs(off(t.b,s.a,u))>h*.035)break;
          if(n>m+1&&Math.abs(space-along(series[m+1].a,s.b,u))>h*.075)break;
          n++;
        }
        if(n-m>=3){lines.push({...s,b:series[n-1].b,dash:true,ids:[...(s.ids??[]),...(series[n-1].ids??[])]});m=n-1;}
        else if(w>h*1.35)lines.push(s);
      }
    }
  }
  return lines;
}
function inline(t:Mark,s:Line){
  const u=horizontal(t),v=axis(s);
  if(Math.abs(dot(u,v))<.998||Math.abs(off(t,s.a,v))>Math.max(t.h*.16,s.pen*.65))return false;
  const x=along(t,s.a,v);
  return x>t.w*.28&&x<gap(s.a,s.b)-t.w*.28;
}
function onPaper(p:Point,view:View,sheet:SheetPixels){
  const x=Math.floor(p.x*sheet.width/view.width),y=Math.floor(p.y*sheet.height/view.height);
  for(let j=Math.max(0,y-1);j<=Math.min(y+1,sheet.height-1);j++)for(let i=Math.max(0,x-1);i<=Math.min(x+1,sheet.width-1);i++){
    const c=sheet.pixels[j*sheet.width+i];
    if((c>>>24)>120&&Math.min(c&255,c>>>8&255,c>>>16&255)<192)return true;
  }
  return false;
}
function leaderTip(t:Mark,strokes:Line[]){
  const u=horizontal(t),front=add(t,u,t.w/2),back=add(t,u,-t.w/2);
  const hits:Point[]=[];
  for(const s of strokes){
    if(s.pen>t.h*.16||Math.abs(dot(axis(s),u))<.998)continue;
    const end=gap(s.a,front)<t.h*.62||gap(s.a,back)<t.h*.62?s.b:gap(s.b,front)<t.h*.62||gap(s.b,back)<t.h*.62?s.a:null;
    if(!end||gap(t,end)<t.w*.5||gap(t,end)>t.h*20||gap(s.a,s.b)>t.h*8)continue;
    for(const d of strokes){
      if(d===s||d.ink!==s.ink||Math.abs(d.pen-s.pen)>.05||Math.abs(dot(axis(d),u))>.99||Math.abs(dot(axis(d),u))<.07)continue;
      if(gap(d.a,end)<.25)hits.push(d.b);
      else if(gap(d.b,end)<.25)hits.push(d.a);
    }
    if(hits.length>1)return;
  }
  return hits.length===1?hits[0]:undefined;
}
const ends=['a','b'] as const;
type Join={left:Track;right:Track;at:Point;leftEnd:'a'|'b';rightEnd?:'a'|'b'};

// Continue only at a physical end, never across an unmarked X. For the
// rounded corners of a filled pipe, require ink in the missing quadrant.
function contacts(a:Track,b:Track,h:number,dots:Map<string,Point[]>):Join[]{
  const links:Join[]=[];
  if(a.ink!==b.ink||a.band!==b.band||(!a.band&&(Math.abs(a.pen-b.pen)>.06||!!a.dash!==!!b.dash)))return links;
  const u=axis(a),v=axis(b);
  if(Math.abs(dot(u,v))>.035)return links;
  for(const k of ends){
    const p=a[k],z=along(p,b.a,v),length=gap(b.a,b.b);
    const at=add(b.a,v,z);
    if(gap(p,at)>h*.46||z< -h*.46||z>length+h*.46)continue;
    const rightEnd=z<.15?'a':z>length-.15?'b':undefined;
    const d=rightEnd?gap(at,b[rightEnd]):0;
    const missing=Math.max(gap(p,at),d);
    if(a.band){
      if(missing>Math.max(a.pen,b.pen)*1.6+.15)continue;
      if(!rightEnd&&gap(p,at)>b.pen*.8+.28)continue;
      if(rightEnd&&missing>.5&&!(dots.get(a.ink)??[]).some(c=>gap(at,c)<Math.max(a.pen,b.pen)*1.35))continue;
    }else if(missing>.4){
      // A bend must have symmetric offsets and meet at the two ends.
      if(!rightEnd||Math.abs(d-gap(p,at))>.15||d>a.pen*1.08)continue;
    }
    links.push({left:a,right:b,at,leftEnd:k,rightEnd});
  }
  return links;
}

// Existing pipework may be drawn with a deliberate interruption at a
// crossing. Require aligned equal pens, another perpendicular line exactly
// centred in the break, and visible runs on both sides. No junction.
function bridgePrintedJump(rows:Line[],h:number){
  for(const a of [...rows]){
    if(a.band||!rows.includes(a))continue;
    const u=axis(a);
    const opposite=rows.filter(b=>b!==a&&!b.band&&(a.dash||b.dash)&&b.pen===a.pen&&b.ink===a.ink&&dot(axis(b),u)>.9999&&
      Math.abs(off(b.a,a.b,u))<.12&&along(b.a,a.b,u)>h*.65&&along(b.a,a.b,u)<h*1.35);
    if(opposite.length!==1)continue;
    const b=opposite[0],centre=mid(a.b,b.a);
    const over=rows.filter(t=>t!==a&&t!==b&&Math.abs(dot(axis(t),u))<.01&&Math.abs(off(centre,t.a,axis(t)))<.16&&
      along(centre,t.a,axis(t))>h&&along(centre,t.b,axis(t))< -h);
    if(over.length!==1)continue;
    a.b=b.b;a.dash=true;a.ids=[...(a.ids??[]),...(b.ids??[])];rows.splice(rows.indexOf(b),1);
  }
}

export function waterInk(view:View,ops:Operators,sheet:SheetPixels,tags:Text[],layers:Record<string,string>,key:SheetKey):InkEvidence|undefined{
  if(!view.width||!view.height||ops.fnArray.length>300000||!sheet.width||!sheet.height||
    sheet.width*sheet.height!==sheet.pixels.length)return;
  const marks=pipeMarks(tags,key);
  if(!marks.length)return;
  const h=marks.map(t=>t.h).sort((a,b)=>a-b)[marks.length>>1];
  const data=waterDrawing(view,ops,layers,h);
  if(!data)return;
  const {strokes,bands,corners,ports}=data;
  const branchSheet=ports.length>=3&&marks.filter(t=>/["″]/.test(t.text)).length>=4;
  const rows=[...bands,...runs(strokes,h,branchSheet)];
  if(!rows.length||rows.length>6000||marks.length*rows.length>800000)return;
  // Some CAD exports leave a physical gap exactly as wide as the
  // inscription. Bridge only a unique pair of matching, facing stubs.
  for(const t of marks){
    if(t.leader||rows.some(s=>inline(t,s)))continue;
    const u=horizontal(t);
    const good=rows.filter(s=>Math.abs(dot(axis(s),u))>.9998&&Math.abs(off(t,s.a,u))<t.h*.16);
    const faces=good.flatMap(s=>ends.map(k=>({s,p:s[k],other:s[k==='a'?'b':'a']})))
      .filter(f=>Math.abs(Math.abs(along(f.p,t,u))-t.w/2)<t.h*.6&&
        along(f.p,t,u)*along(f.other,f.p,u)>0&&gap(f.other,f.p)>t.h*1.5);
    if(faces.length!==2)continue;
    const [a,b]=faces;
    if(a.s===b.s||a.s.ink!==b.s.ink||a.s.band!==b.s.band||a.s.dash!==b.s.dash||
      Math.abs(a.s.pen-b.s.pen)>.05||Math.abs(off(a.p,b.p,u))>.13||
      along(a.p,t,u)*along(b.p,t,u)>=0)continue;
    if(!onPaper(a.p,view,sheet)||!onPaper(b.p,view,sheet))continue;
    rows.splice(rows.indexOf(a.s),1);rows.splice(rows.indexOf(b.s),1);
    rows.push({...a.s,a:a.other,b:b.other});
  }
  if(branchSheet&&rows.length<650)bridgePrintedJump(rows,h);
  const tracks:Track[]=rows.filter(s=>gap(s.a,s.b)>h*1.2).map(s=>({...s,marks:[]}));
  for(const t of marks){
    if(t.leader)continue;
    let hits=tracks.filter(s=>inline(t,s));
    if(hits.some(s=>s.band))hits=hits.filter(s=>s.band);
    if(hits.length===1)hits[0].marks.push(t);
  }
  // A size note can sit on a dogleg leader ending in a printed dot.
  // Match the shaft at the text, then the collinear tip, then precisely one pipe.
  if(branchSheet&&marks.length*strokes.length<600000){
    for(const t of marks){
      if(t.leader||tracks.some(s=>s.marks.includes(t)))continue;
      const tip=leaderTip(t,strokes);
      if(!tip)continue;
      const stem=strokes.filter(s=>Math.min(gap(s.a,tip),gap(s.b,tip))<.12&&
        Math.abs(dot(axis(s),horizontal(t)))<.991);
      if(stem.length!==1)continue;
      const other=gap(stem[0].a,tip)<.12?stem[0].b:stem[0].a;
      const u=axis({...stem[0],a:other,b:tip});
      const tails=strokes.filter(s=>s!==stem[0]&&Math.abs(dot(axis(s),u))>.999&&
        Math.abs(off(s.a,tip,u))<h*.09&&Math.min(gap(tip,s.a),gap(tip,s.b))<h*.35&&
        Math.max(along(s.a,tip,u),along(s.b,tip,u))>h*.3);
      if(tails.length>1)continue;
      const point=tails.length?(along(tails[0].a,tip,u)>along(tails[0].b,tip,u)?tails[0].a:tails[0].b):tip;
      const hit=tracks.filter(s=>s.pen>=stem[0].pen*.98&&Math.abs(off(point,s.a,axis(s)))<h*.18&&
        Math.abs(dot(axis(s),u))<.98&&along(point,s.a,axis(s))>=0&&along(point,s.b,axis(s))<=0);
      if(hit.length===1)hit[0].marks.push({...t,tip:point});
    }
  }
  const seeds=tracks.filter(t=>t.marks.length>0&&new Set(t.marks.map(m=>m.code)).size===1);
  if(seeds.length<2||seeds.length>300)return;
  const candidates=tracks.filter(t=>seeds.some(s=>t.band===s.band&&t.ink===s.ink&&
    (s.band||Math.abs(s.pen-t.pen)<.06&&(!!s.dash===!!t.dash||branchSheet&&s.ids?.some(id=>t.ids?.includes(id))))));
  if(candidates.length>1200)return;
  const dots=new Map<string,Point[]>();
  for(const c of corners){
    if(!dots.has(c.ink))dots.set(c.ink,[]);
    dots.get(c.ink)!.push(c.p);
  }
  const pairs:Join[]=[];
  for(let i=0;i<candidates.length;i++)for(let j=i+1;j<candidates.length;j++){
    const a=candidates[i],b=candidates[j];
    if(branchSheet&&!a.band&&!b.band&&a.ids?.some(id=>b.ids?.includes(id))&&Math.abs(dot(axis(a),axis(b)))<.02){
      for(const k of ends)for(const d of ends)if(gap(a[k],b[d])<.08)
        pairs.push({left:a,leftEnd:k,right:b,rightEnd:d,at:a[k]});
      continue;
    }
    pairs.push(...contacts(a,b,h,dots),...contacts(b,a,h,dots).filter(c=>!c.rightEnd));
    if(pairs.length>2400)return;
  }
  if(branchSheet&&seeds.length<=120&&ports.length<=350){
    // One leader on each side of a tee can establish a change in line
    // pattern at a new branch. The printed services must already agree.
    for(const a of seeds)for(const b of seeds){
      if(a===b||a.marks[0].code!==b.marks[0].code||Math.abs(dot(axis(a),axis(b)))>.01)continue;
      for(const k of ends){
        const p=a[k],u=axis(b),v=along(p,b.a,u);
        if(Math.abs(off(p,b.a,u))<.09&&v>h&&v<gap(b.a,b.b)-h&&ends.some(d=>ports.some(t=>gap(t,a[d])<.4)))
          pairs.push({left:a,leftEnd:k,right:b,at:p});
      }
    }
  }
  // When two systems touch at a return elbow, a turn printed within one
  // PDF path takes priority over an unrelated stroke ending on that turn.
  const explicit=(a:Track,b:Track)=>a.ids?.some(id=>b.ids?.includes(id));
  const graph=new Map<Track,Set<Track>>();
  for(const {left,right,at}of pairs){
    if(branchSheet&&!explicit(left,right)&&pairs.some(q=>gap(q.at,at)<.12&&
      (q.left===left||q.right===left||q.left===right||q.right===right)&&explicit(q.left,q.right)))continue;
    if(!graph.has(left))graph.set(left,new Set());
    if(!graph.has(right))graph.set(right,new Set());
    graph.get(left)!.add(right);graph.get(right)!.add(left);
  }
  const done=new Set<Track>(),accepted:Track[]=[];
  for(const seed of seeds){
    if(done.has(seed))continue;
    const cluster=new Set([seed]);
    for(const node of cluster)for(const nb of graph.get(node)??[])cluster.add(nb);
    const labels=new Set([...cluster].flatMap(a=>a.marks.map(t=>t.code)));
    if(cluster.size>120)continue;
    if(labels.size!==1){
      // Conflicting callouts invalidate propagation. Preserve only directly
      // labelled baselines, with no route to the disputed fixture.
      for(const row of cluster){
        done.add(row);
        const direct=row.marks.filter(m=>!m.tip);
        if(!direct.length||new Set(direct.map(m=>m.code)).size>1||!onPaper(direct[0],view,sheet))continue;
        row.marks=direct;row.service=direct[0].service;row.group='isolated/'+accepted.length;
        accepted.push(row);
      }
      continue;
    }
    const t=seed.marks[0],group='water/'+t.code+'/'+seed.ink+'/'+(seed.band?'band':seed.pen.toFixed(2));
    for(const s of cluster){
      done.add(s);
      if(![.18,.5,.82].some(z=>onPaper(add(s.a,axis(s),z*gap(s.a,s.b)),view,sheet)))continue;
      s.service=t.service;s.group=group;
      accepted.push(s);
    }
  }
  for(const p of pairs){
    if(!p.left.group||p.left.group!==p.right.group)continue;
    p.left[p.leftEnd]=p.at;
    if(p.rightEnd)p.right[p.rightEnd]=p.at;
  }
  const devices:InkEvidence['devices']=[];
  if(branchSheet){
    // Separate cold and hot services at a common tap. Both may end at
    // the same fixture but its ports cannot conduct from one to the other.
    for(const t of ports){
      const closest=accepted.filter(s=>ends.some(k=>gap(s[k],t)<h*.06));
      if(closest.length!==1)continue;
      const s=closest[0];
      if(s.group?.startsWith('isolated/')||!['Eau froide','Eau chaude'].includes(s.service!))continue;
      const notes=tags.filter(q=>/^(?:WC|LAV|L|SK|UR|SH|SINK|EV|DW|WH)-?\d{1,3}[A-Z]?$/i.test(q.text)&&gap(q,t)<h*13)
        .sort((a,b)=>gap(a,t)-gap(b,t));
      const note=notes[0];
      if(!note||notes[1]&&gap(notes[1],t)-gap(note,t)<h*.85||!onPaper(t,view,sheet))continue;
      devices.push({at:t,fixture:note.x+','+note.y,label:note.text,group:s.group!});
    }
  }
  const leaderMarks=marks.filter(t=>t.leader);
  if(leaderMarks.length*strokes.length<600000){
    for(const t of leaderMarks){
      const tip=leaderTip(t,strokes);
      if(!tip)continue;
      const options=accepted.filter(s=>s.service===t.service&&Math.min(gap(s.a,tip),gap(s.b,tip))<h*.33);
      if(options.length!==1)continue;
      const s=options[0];
      const k=gap(s.a,tip)<gap(s.b,tip)?'a':'b';
      if(accepted.some(n=>n!==s&&ends.some(d=>gap(n[d],s[k])<.45)))continue;
      s.marks.push(t);
      const note=tags.filter(q=>/^(?:EVIER\b|ÉVIER\b|SINK\b|LAVABO\b|WASHBASIN\b)/i.test(q.text)
        &&gap(add(q,horizontal(q),-q.w/2),tip)<h*9);
      if(note.length!==1)continue;
      const label=/^(?:ÉVIER|EVIER|SINK)\b/i.test(note[0].text)?'Évier':'Lavabo';
      devices.push({at:s[k],fixture:note[0].x+','+note[0].y,label,group:s.group!});
    }
  }
  const result:InkRun[]=accepted.map(s=>({a:s.a,b:s.b,group:s.group!,service:s.service!,code:s.marks[0]?.code,
    tag:s.marks.length?{x:s.marks[0].x,y:s.marks[0].y}:undefined,
    tags:s.marks.map(t=>({x:t.x,y:t.y,code:t.code,...(t.tip?{target:add(s.a,axis(s),along(t.tip,s.a,axis(s)))}:t.leader?{target:gap(t,s.a)<gap(t,s.b)?s.a:s.b}:{})}))}));
  return {runs:result,devices};
}
