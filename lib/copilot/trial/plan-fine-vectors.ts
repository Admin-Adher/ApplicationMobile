import {compose,type Operators} from '../plan-extract-vector';
import type {Point} from '../plan-intelligence';
export type View={width:number;height:number;transform:number[]};
export type Text=Point&{text:string;h:number;w:number;u:number;v:number};
export type Path={p:Point[];pen:number;ink:string;curves:number;id:number};
export type Bar={vertical:boolean;lo:number;hi:number;at:number;pen:number;ink:string;id:number};
export const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
export const xy=(b:Bar,v:number)=>b.vertical?{x:b.at,y:v}:{x:v,y:b.at};
export const axis=(b:Bar,p:Point)=>b.vertical?p.y:p.x;
export const across=(b:Bar,p:Point)=>b.vertical?p.x:p.y;
export const foot=(b:Bar,p:Point)=>xy(b,Math.max(b.lo,Math.min(b.hi,axis(b,p))));
export const len=(b:Bar)=>b.hi-b.lo;
export const mid=(b:Bar)=>xy(b,(b.lo+b.hi)*.5);
export const ends=['lo','hi'] as const;
export type End=typeof ends[number];

export function finePaths(view:View,ops:Operators,layers:Record<string,string>,extended=false,triangles?:Point[][]){
  // Some flattened exports retain OCG references to a replaced catalogue.
  // Never use group names as evidence here. Orphan groups need independent
  // confirmation in the renderer; mixed/hidden groups remain excluded.
  let optional=false,resolved=false;
  for(let i=0;i<ops.fnArray.length;i++)if(ops.fnArray[i]===70&&ops.argsArray[i]?.[0]==='OC'){
    const id=(ops.argsArray[i][1]as {id?:string}|undefined)?.id;
    if(id){optional=true;if(layers[id]){resolved=true;break}}
  }
  const orphan=optional&&!resolved&&Object.keys(layers).length>0;
  let s={m:view.transform,pen:1,ink:'#000000',opacity:1,fill:'#000000',alpha:1},budget=0;
  const stack:typeof s[]=[],hidden:boolean[]=[],paths:Path[]=[],bars:Bar[]=[];
  for(let i=0;i<ops.fnArray.length;i++){
    const op=ops.fnArray[i],a=ops.argsArray[i];
    if(op===10||op===74||op===76){
      if(stack.length>180)return;
      stack.push({...s});
      if(op===74&&a[0])s.m=compose(s.m,a[0]as number[]);
    }else if(op===11||op===75||op===77)s=stack.pop()??s;
    else if(op===12)s.m=compose(s.m,a as number[]);
    else if(op===2)s.pen=Number(a[0]);
    else if(op===58)s.ink=String(a[0]);
    else if(op===59)s.fill=String(a[0]);
    else if(op===9){for(const [k,v]of a[0]as [string,number][]){if(k==='CA')s.opacity=v;if(k==='ca')s.alpha=v}}
    else if(op===69||op===70){
      if(hidden.length>150)return;
      const item=a[1]as {id?:string}|undefined;
      hidden.push(!!hidden[hidden.length-1]||a[0]==='OC'&&(!item?.id||!orphan&&!layers[item.id]));
    }else if(op===71)hidden.pop();
    else if(op===91&&!hidden[hidden.length-1]){
      const [paint,vectors]=a as [number,ArrayLike<number>[]];
      const {m,ink}=s,pen=s.pen*Math.hypot(m[0],m[1]);
      if(triangles && (paint===22||paint===23||paint===26||paint===27) && s.alpha>=.65 &&
          /^#[0-9a-f]{6}$/i.test(s.fill)&&[1,3,5].some(n=>parseInt(s.fill.slice(n,n+2),16)<125)){
        for(const z of vectors){
          if(!z||z.length<9||z.length>11||z[0]!==0||z[3]!==1||z[6]!==1)continue;
          if(triangles.length>=1500)return;
          triangles.push([1,4,7].map(i=>({x:m[0]*z[i]+m[2]*z[i+1]+m[4],y:m[1]*z[i]+m[3]*z[i+1]+m[5]})));
        }
      }
      if(paint!==20||pen>3.5||(!extended?pen<.07:pen<0)||s.opacity<.65||!/^#[0-9a-f]{6}$/i.test(ink)||
          [1,3,5].every(n=>parseInt(ink.slice(n,n+2),16)>126))continue;
      for(const v of vectors){
        if(!v||v[0]!==0||v.length>410)continue;
        if((budget+=v.length)>(extended?1500000:650000)||paths.length>(extended?70000:30000)||bars.length>(extended?60000:34000))return;
        let p:Point[]=[],curves=0;
        for(let j=0;j<v.length;){
          const op=v[j++];
          if(op===4)continue;
          if(op===0&&p.length||op<0||op>3){p=[];break}
          if(op>1)curves++;
          for(let n=0;n<(op===2?3:op===3?2:1);n++){
            const x=v[j++],y=v[j++];
            p.push({x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5]});
          }
        }
        if(p.length<2)continue;
        const id=paths.length;
        paths.push({p,curves,ink,pen,id});
        if(curves||p.length>5)continue;
        for(let n=1;n<p.length;n++){
          const a=p[n-1],b=p[n],dx=Math.abs(a.x-b.x),dy=Math.abs(a.y-b.y);
          if(Math.min(dx,dy)>(extended?.19:.08)||Math.max(dx,dy)<.32)continue;
          const vertical=dy>dx,low=vertical?a.y:a.x,high=vertical?b.y:b.x;
          bars.push({vertical,lo:Math.min(low,high),hi:Math.max(low,high),at:vertical?(a.x+b.x)/2:(a.y+b.y)/2,pen,ink,id});
        }
      }
    }
  }
  return {paths,bars,orphan};
}
