import type {SheetPixels} from '../../../../lib/copilot/plan-extract-raster';
import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';

type Item={x:number;y:number;w:number;h:number;score:number;rack:boolean};
type Line={y:number;x:number;end:number};
const storage=/^(?:BODEGAS?|ALMAC[EÉ]N|STORAGE|STORE ROOM|R[EÉ]SERVE|LOCAL DE STOCKAGE)\b/i;
const plant=/^(?:ENFRIADOR|CONGELADOR|LAVANDER[IÍ]A|CUARTO DE CHOCOLATE|LAUNDRY|COLD ROOM|CHILLER|FREEZER|BLANCHISSERIE|CHAMBRE FROIDE|CUISINE|COCINA|KITCHEN)\b/i;

// Industrial fit-out symbols use thin grey strokes. Dimensions, grid
// lines and annotation frames require different evidence from a unit.
export function serviceEquipment(sheet:SheetPixels,lines:PlanAnalysis['lines'],clear:(q:Point[])=>boolean){
  const {width:w,height:h,pixels}=sheet;
  const empty=()=>({equipment:[] as Point[][],racks:[] as Point[][]});
  if(!lines.length||lines.length>12000||Math.max(w,h)>2400||Math.max(w,h)<1400||
    w*h>4000000||w*h!==pixels.length)return empty();
  if(lines.some(p=>!Array.isArray(p)||typeof p[2]!=='string'||!Number.isFinite(p[0]+p[1])))return empty();
  const labels=lines.filter(([x,y,t])=>x>0&&x<100&&y>0&&y<100&&t.length<=36);
  const stores=labels.filter(l=>storage.test(l[2])),machines=labels.filter(l=>plant.test(l[2]));
  if(stores.length<2||machines.length<2||machines.length+stores.length<5)return empty();
  const light=new Uint8Array(w*h);
  for(let i=0;i<light.length;i++){
    const c=pixels[i],r=c&255,g=c>>>8&255,b=c>>>16&255;
    light[i]=Math.max(r,g,b)-Math.min(r,g,b)>36?255:(r+g+b)/3;
  }
  const spans=(along:number,across:number,delta:number,stride:number)=>{
    const out:Line[]=[];
    let lastRow:Line[]=[];
    for(let y=2;y<across-2;y++){
      const row:Line[]=[];
      let x=-1,last=-1,mid=0,dark=0;
      for(let i=1;i<along;i++){
        const c=light[y*stride+i*delta];
        if(c<226&&i<along-1){
          if(x<0)x=i;
          if(c>=76)mid++;else dark++;
          last=i;
        }else if(x>=0&&(i-last>=2||i===along-1)){
          const len=last-x+1;
          if(len>=10&&len<=225&&mid>=len*.68&&dark<.18*len)row.push({x,y,end:last});
          x=-1;mid=0;dark=0;
        }
      }
      for(const l of row)if(!lastRow.some(p=>Math.abs(p.x-l.x)<3&&Math.abs(p.end-l.end)<3))out.push(l);
      lastRow=row;
      if(out.length>7000)return [];
    }
    return out;
  };
  const top=spans(w,h,1,w),side=spans(h,w,w,1);
  if(!top.length||!side.length)return empty();
  const byRow:Line[][]=Array.from({length:h},()=>[]);
  for(const s of side)for(let y=Math.max(2,s.x-2);y<=Math.min(h-3,s.end-9);y++)byRow[y].push(s);
  const items:Item[]=[];
  const textBox=labels.map(([x,y])=>[x*w/100,y*h/100]);
  const seen=new Set<number>();
  let budget=180000;
  for(let i=0;i<top.length;i++){
    const t=top[i];
    for(let j=i+1;j<top.length&&top[j].y<=t.y+115;j++){
      const b=top[j],dh=b.y-t.y;
      if(dh<10||t.x>b.end-8||b.x>t.end-8)continue;
      if(--budget<0)return empty();
      const left=Math.max(t.x,b.x),right=Math.min(t.end,b.end);
      const vertical=byRow[t.y].filter(s=>s.end>=b.y-2&&s.y>=left-2&&s.y<=right+2);
      for(let k=0;k<vertical.length;k++)for(let n=k+1;n<vertical.length;n++){
        if(--budget<0)return empty();
        const l=vertical[k],r=vertical[n],dw=r.y-l.y;
        if(dw<10||dw>115||Math.max(dw,dh)>Math.min(dw,dh)*6.5||dw*dh>6500)continue;
        // A rectangle cut from a larger grid is not necessarily a device.
        const ends=[t.x-l.y,t.end-r.y,b.x-l.y,b.end-r.y,l.x-t.y,l.end-b.y,r.x-t.y,r.end-b.y]
          .filter(v=>Math.abs(v)<=2).length;
        if(ends<2&&Math.max(dw,dh)>44)continue;
        const id=(((l.y>>1)*1201+(t.y>>1))*1201+(r.y>>1))*1201+(b.y>>1);
        if(seen.has(id))continue;
        seen.add(id);
        const x=l.y,y=t.y;
        let ink=0,black=0,samples=0;
        for(let v=y+2;v<b.y-1;v++)for(let u=x+2;u<r.y-1;u++){
          const a=light[v*w+u];
          if(a<215)ink++;
          if(a<60)black++;
          samples++;
        }
        if(black>samples*.13||ink>samples*.85)continue;
        // Cross-bracing on both diagonals. A solid hatch or a filled
        // rectangle never counts as shelving.
        const diagonal=(sign:number)=>{
          let hit=0;
          for(let a=2;a<=10;a++){
            const px=Math.round(x+dw*a/12),py=Math.round(y+dh*(sign>0?a:12-a)/12);
            const c=Math.min(light[py*w+px],light[(py+1)*w+px],light[(py-1)*w+px],
              light[py*w+px-1],light[py*w+px+1]);
            if(c<=236&&c>=92)hit++;
          }
          return hit;
        };
        let rack=false;
        if(Math.max(dw,dh)<=44&&ink<samples*.6&&diagonal(1)>=8&&diagonal(-1)>=8){
          let white=0;
          for(const [a,b] of [[.5,.2],[.5,.8],[.2,.5],[.8,.5],[.4,.2],[.6,.8],[.2,.4],[.8,.6]]){
            if(light[Math.round(y+dh*b)*w+Math.round(x+dw*a)]>=225)white++;
          }
          rack=white>=7&&Math.max(dw,dh)>=Math.min(dw,dh)*1.3;
        }
        if(!rack&&(ends<4||ink<samples*.03&&ends<6||dw*dh<175))continue;
        if(textBox.some(p=>Math.abs(p[0]-x-dw/2)<dw*.47&&Math.abs(p[1]-y-dh/2)<dh*.47))continue;
        items.push({x,y,w:dw,h:dh,rack,score:(rack?15:0)+ends+Math.min(3,ink/samples*10)+Math.log(dw*dh)});
        if(items.length>9000)return empty();
      }
    }
  }
  const placed:Item[]=[],result=empty();
  let attempts=0;
  for(const box of items.sort((a,b)=>b.score-a.score)){
    const {x,y,w:dx,h:dy,rack}=box;
    if(placed.some(q=>x<q.x+q.w-1&&q.x<x+dx-1&&y<q.y+q.h-1&&q.y<y+dy-1))continue;
    const at=(u:number,v:number)=>({x:(u+.5)*100/w,y:(v+.5)*100/h});
    const inset=(d:number)=>[at(x+d,y+d),at(x+dx-d,y+d),at(x+dx-d,y+dy-d),at(x+d,y+dy-d)];
    let poly=inset(1);
    const list=rack?result.racks:result.equipment;
    if(list.length>=100)continue;
    if(++attempts>620)break;
    // A thick pen can leave a one-pixel overlap at a perimeter.
    // Keep the entire smaller footprint on the verified side.
    if(!clear(poly)){
      if(Math.min(dx,dy)<12)continue;
      poly=inset(2);
      if(!clear(poly))continue;
    }
    placed.push(box);list.push(poly);
  }
  return placed.length>=4?result:empty();
}
