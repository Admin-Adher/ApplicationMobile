import {compose,type Operators} from '../plan-extract-vector';
import type {Point} from '../plan-intelligence';

export type View={width:number;height:number;transform:number[]};
export type Path={pts:Point[];width:number;source:string;oval:boolean;elbow?:boolean};
export const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
export const middle=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2});

// Only visible stroked polylines and full cubic ellipses. Ignore fills,
// closed polygons, obscured groups, and anything crossing the viewport.
export function firePaths(view:View,ops:Operators,layers:Record<string,string>,readElbows=false,allVisible=false,verifyByInk=false,denseDrawing=false,foreground=false) {
  const {fnArray:f,argsArray:a}=ops;
  let state={m:view.transform,w:1,dark:true,opacity:true,clip:[0,0,view.width,view.height]};
  const stack:typeof state[]=[],groups:(string|null)[]=[],paths:Path[]=[];
  const sectors:Point[]=[];
  const orphan=verifyByInk&&!Object.keys(layers).length;
  let layer:string|null='',budget=denseDrawing?2600000:1100000;
  function xy(row:ArrayLike<number>,index:number){
    const m=state.m,x=row[index],y=row[index+1];
    return {x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5]};
  }
  function clip(bounds:ArrayLike<number>){
    const p=xy(bounds,0),q=xy(bounds,2),c=state.clip;
    state.clip=[Math.max(c[0],Math.min(p.x,q.x)),Math.max(c[1],Math.min(p.y,q.y)),
      Math.min(c[2],Math.max(p.x,q.x)),Math.min(c[3],Math.max(p.y,q.y))];
  }
  if(f.length>650000)return [];
  for(let i=0;i<f.length;i++){
    const op=f[i],args=a[i];
    if(op===69||op===70){
      if(groups.length>128)return [];
      groups.push(layer);
      if(op===70&&args[0]==='OC'&&layer!==null){
        const oc=args[1] as {type?:string;id?:string}|undefined;
        layer=oc?.type==='OCG'&&oc.id&&Object.prototype.hasOwnProperty.call(layers,oc.id)?layers[oc.id]:orphan&&oc?.type==='OCG'?'':null;
      }
    }else if(op===71)layer=groups.pop()??(groups.length?null:'');
    else if(op===10||op===74||op===76){
      if(stack.length>=128)return [];
      stack.push({...state});
      if(op===74){
        if(args?.[0])state.m=compose(state.m,args[0] as number[]);
        if(args?.[1])clip(args[1] as number[]);
      }
    }else if(op===11||op===75||op===77)state=stack.pop()??state;
    else if(op===12)state.m=compose(state.m,args as number[]);
    else if(op===2)state.w=Number(args[0]);
    else if((op===29||op===30)&&f[i+1]===91){
      const b=a[i+1]?.[2] as number[]|undefined;
      if(b?.length===4)clip(b);
    }else if(op===58){
      const rgb=String(args[0]);
      state.dark=/^#[0-9a-f]{6}$/i.test(rgb)&&[1,3,5].some(j=>parseInt(rgb.slice(j,j+2),16)<(foreground?44:120));
    }else if(op===92)state.dark=false;
    else if(op===9&&Array.isArray(args[0])){
      for(const [k,v]of args[0] as [string,number][])if(k==='CA')state.opacity=v>.5;
    }else if(verifyByInk&&op===91&&state.dark&&state.opacity&&layer!==null&&args[0]===24){
      // Some CAD exporters construct one filled circle out of four
      // polygon sectors. Their extreme points form an inscribed square.
      const rows=args[1] as ArrayLike<number>[];const v=rows?.[0];
      if(!v||v[0]!==0||v.length<21||v.length>100||v[3]!==1||v[6]!==1||v[v.length-1]!==4)continue;
      const t=xy(v,1),c=state.clip;
      if(t.x<c[0]||t.x>c[2]||t.y<c[1]||t.y>c[3])continue;
      sectors.push(t);if(sectors.length>4)sectors.shift();
      if(sectors.length!==4)continue;
      const [a,b,d,e]=sectors,at=middle(a,d),r=distance(a,at);
      if(r<1.1||r>11||distance(at,middle(b,e))>.18*r||
        [distance(a,b),distance(b,d),distance(d,e),distance(e,a)].some(n=>Math.abs(n/r-Math.SQRT2)>.15))continue;
      paths.push({source:layer,width:0,pts:[a,b,d,e,a],oval:true});
      sectors.length=0;
    }else if(op===91&&state.dark&&state.opacity&&layer!==null&&args[0]===20){
      if(!allVisible&&layer&&!/(?:^|[|$_-])MFP[-_ ](?:NEW[-_ ])?(?:PIPING|SPRINKLER[-_ ]HEADS?|HEADS?|TEXT)$/i.test(layer))continue;
      const rows=args[1] as ArrayLike<number>[];
      if(rows?.length!==1)continue;
      const r=rows[0];
      if(!r||r[0]!==0||r.length<6||r.length>90)continue;
      if((budget-=r.length)<0||paths.length>(denseDrawing?100000:50000))return [];
      const elbow=readElbows&&r.length===24&&r[3]===2;
      const oval=(r.length===31&&r[3]===2)||elbow;
      // Plotters can end both outlined glyphs and valve symbols with
      // closePath. The repeated vertex, when present, stays in the stroke.
      const last=foreground&&!oval&&r[r.length-1]===4?r.length-1:r.length;
      if(!foreground&&!oval&&last%3!==0)continue;
      const pts=[xy(r,1)];
      for(let j=3;j<last;j+=oval?7:3){
        if(!oval&&foreground&&r[j]===2&&j+6<last){
          const a=pts[pts.length-1],b=xy(r,j+1),c=xy(r,j+3),d=xy(r,j+5);
          for(let k=1;k<=6;k++){
            const t=k/6,s=1-t;
            pts.push({x:s**3*a.x+3*s*s*t*b.x+3*s*t*t*c.x+t**3*d.x,
              y:s**3*a.y+3*s*s*t*b.y+3*s*t*t*c.y+t**3*d.y});
          }
          j+=4;continue;
        }
        if(r[j]!== (oval?2:1)||j+2>=last){pts.length=0;break;}
        pts.push(xy(r,j+(oval?5:1)));
      }
      const c=state.clip;
      if(!pts.length||!pts.every(q=>q.x>c[0]&&q.y>c[1]&&q.x<c[2]&&q.y<c[3]))continue;
      if(oval&&!elbow&&(distance(pts[0],pts[4])>.1||distance(middle(pts[0],pts[2]),middle(pts[1],pts[3]))>.1))continue;
      const width=state.w*Math.hypot(state.m[0],state.m[1]);
      paths.push({source:layer,width,oval,pts,...(elbow?{elbow}:{} )});
    }
  }
  return paths;
}
