import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { VolumeLevel } from './volume-geometry';
import type { WallTrace } from './volume-walls';

type Point=WallTrace['a'];
type Band={front:number;back:number;top:number;bottom:number;folds:boolean};

// Narrow, finely hatched storage along a straight entry passage. Work only
// opposite a known bathroom access. The side of the hall fixes the direction
// of the front, but the raster supplies both ends and the depth independently.
function storageBands(sheet:SheetPixels,front:number,sign:number,entry:number,hall:number){
  const {width:w,pixels}=sheet;
  const col=(d:number)=>Math.floor(front+d*sign);
  const ink=(x:number,y:number)=>{
    const c=pixels[y*w+x];
    return 255-((c&255)+(c>>>8&255)+(c>>>16&255))/3;
  };
  const rows:number[][]=[];
  for(let y=Math.ceil(entry);y<hall+36;y++){
    // The thin diagonal pattern repeats one column over on the next
    // scanline. Require multiple changes across each row as well, so
    // plain grey, tile grids and heavy partition strokes cannot qualify.
    let shifts=0,steps=0,total=0,last=0;
    for(let d=3;d<=11;d++){
      const x=col(d),value=ink(x,y);
      if(value<160&&Math.abs(value-ink(x+1,y+1))<23)shifts++;
      if(d>3&&Math.abs(value-last)>32)steps++;
      total+=value;
      last=value;
    }
    if(shifts<6||steps<4||total<9*28||total>9*115)continue;
    const run=rows[rows.length-1];
    if(!run||y-run[run.length-1]>5)rows.push([y]);
    else run.push(y);
  }
  const bands:Band[]=[];
  for(const rowsOfInk of rows){
    const first=rowsOfInk[0],end=rowsOfInk[rowsOfInk.length-1]+2,length=end-first;
    if(length<38||length>148||rowsOfInk.length<length*.77)continue;
    const edge=(start:number)=>{
      for(let d=start;d<start+4;d++){
        let dark=0;
        for(let y=first;y<end;y++)if(ink(col(d),y)>113)dark++;
        if(dark>=length*.72)return d;
      }
    };
    const f=edge(-1),b=edge(13);
    if(f===undefined||b===undefined||b-f<12||b-f>17)continue;
    const cap=(y:number)=>{
      let sum=0;
      for(let d=2;d<12;d++)sum+=ink(col(d),y);
      return sum>1450;
    };
    const top=cap(first-1)?first-1:cap(first-2)?first-2:undefined;
    const bottom=cap(end)?end:cap(end+1)?end+1:undefined;
    if(top===undefined||bottom===undefined)continue;
    let marked=0,blank=0,left=0,right=0;
    for(let y=first;y<end;y++){
      const outer=Math.max(ink(col(-5),y),ink(col(-4),y));
      const inner=Math.max(ink(col(-3),y),ink(col(-2),y));
      if(Math.max(outer,inner)>115)marked++;
      if(outer>inner+45)left++;
      if(inner>outer+45)right++;
      if(ink(col(-9),y)<70)blank++;
    }
    if(blank<length*.65)continue;
    bands.push({front:col(f)+.5,back:col(b)+.5,top,bottom,folds:marked>length*.36&&Math.min(left,right)>length*.08});
  }
  return bands;
}

export function hallWardrobes(sheet:SheetPixels,level:VolumeLevel):
  {walls:WallTrace[];wardrobes:Point[][]}|undefined{
  const {width:w,height:h,pixels}=sheet;
  const {structuralWalls:walls=[],halls=[],sideAccess=[],doors=[],passages=[]}=level;
  if(!halls.length||!sideAccess.length||!walls.length||halls.length>64||sideAccess.length>96||
    walls.length>512||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||Math.min(w,h)<160||
    Math.max(w,h)>2400||pixels.length!==w*h)return;
  const groups=[doors,passages,level.openings,level.slidingAccess,level.suiteAccess,level.sliders,
    level.posts,level.thresholds,level.panelTracks,level.rails,level.jambs];
  if(groups.some(g=>g&&g.length>256))return;
  const access=[...doors,...passages],protectedLines=[...sideAccess,...groups.flatMap(g=>g??[])];
  const valid=(p:Point)=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=100&&p.y>=0&&p.y<=100;
  if(protectedLines.length>640||[...protectedLines,...walls,...halls].some(l=>!valid(l?.a)||!valid(l.b)))return;
  const x=(p:Point)=>p.x*w/100,y=(p:Point)=>p.y*h/100;
  const point=(u:number,v:number)=>({x:u*100/w,y:v*100/h});
  const found:Band[]=[];
  for(const hall of halls){
    const width=Math.abs(x(hall.b)-x(hall.a)),base=y(hall.a);
    if(width<23||width>37||Math.abs(base-y(hall.b))>.5||base+40>=h)continue;
    for(const [a,b] of [[hall.a,hall.b],[hall.b,hall.a]]){
      const front=x(a),sign=Math.sign(front-x(b));
      if(front<21||front>w-21)continue;
      if(!sideAccess.some(l=>Math.abs(x(l.a)-x(b))<2&&Math.abs(x(l.b)-x(b))<2&&
        Math.abs(y(l.a)-y(l.b))>=14&&Math.abs(y(l.a)-y(l.b))<28&&
        base-Math.max(y(l.a),y(l.b))>37&&base-Math.min(y(l.a),y(l.b))<90))continue;
      const entries=access.filter(l=>Math.abs(y(l.a)-y(l.b))<1&&base-y(l.a)>90&&base-y(l.a)<133&&
        Math.abs(x(l.a)-x(l.b))>16&&Math.abs(x(l.a)-x(l.b))<=width&&
        Math.abs(x(l.a)+x(l.b)-front-x(b))<10);
      if(entries.length!==1)continue;
      const bands=storageBands(sheet,front,sign,y(entries[0].a),base);
      if(bands.length===1){
        if(!bands[0].folds||bands[0].bottom-bands[0].top<78)continue;
      }else if(bands.length===2){
        // Two separate modules need a verified connecting door between
        // them. Never bridge the clear opening or infer a new route.
        const [upper,lower]=bands;
        if(Math.abs(upper.front-lower.front)>2||lower.top-upper.bottom<17||
          lower.top-upper.bottom>38||!access.some(l=>Math.abs(x(l.a)-front)<2&&Math.abs(x(l.b)-front)<2&&
            Math.min(y(l.a),y(l.b))>=upper.bottom&&Math.max(y(l.a),y(l.b))<=lower.top&&
            Math.abs(y(l.a)-y(l.b))>=16))continue;
      }else continue;
      // A shared antialiased edge may register a pixel in front of the
      // hall stop. End it flush instead of reducing the clear opening.
      for(const r of bands){
        if(r.top<base&&r.bottom>base&&(r.front-front)*sign<0&&Math.abs(r.front-front)<=1.5)
          r.front=front;
      }
      const conflict=bands.some(r=>{
        const lo=Math.min(r.front,r.back),hi=Math.max(r.front,r.back);
        const inside=({a,b}:WallTrace,margin:number)=>Math.max(x(a),x(b))>lo+margin&&
          Math.min(x(a),x(b))<hi-margin&&Math.max(y(a),y(b))>r.top+margin&&Math.min(y(a),y(b))<r.bottom-margin;
        return protectedLines.some(l=>inside(l,-.2))||halls.some(l=>l!==hall&&inside(l,1))||
          walls.some(l=>inside(l,3))||
          found.some(s=>Math.abs(s.front-r.front)<10&&s.top<r.bottom&&s.bottom>r.top);
      });
      if(!conflict)found.push(...bands);
    }
  }
  if(!found.length)return;
  // Remove only the part of a trace coincident with a verified cabinet
  // face. Keep the rear support, cross walls and both connecting jambs.
  const trimmed=walls.flatMap(line=>{
    const [a,b]=y(line.a)<y(line.b)?[line.a,line.b]:[line.b,line.a];
    if(Math.abs(x(a)-x(b))>1.5||y(b)-y(a)<6||y(b)-y(a)>155)return line;
    const hits=found.filter(r=>Math.abs(r.front-x(a))<=2&&Math.abs(r.front-x(b))<=2&&
      Math.min(r.bottom,y(b))-Math.max(r.top,y(a))>=4);
    if(hits.length!==1)return line;
    const {top,bottom}=hits[0],parts:WallTrace[]=[];
    const at=(v:number)=>point(x(a)+(x(b)-x(a))*(v-y(a))/(y(b)-y(a)),v);
    if(top-y(a)>.5)parts.push({a,b:at(top)});
    if(y(b)-bottom>.5)parts.push({a:at(bottom),b});
    return parts;
  });
  return {walls:trimmed,wardrobes:found.map(({front,back,top,bottom})=>
    [point(front,top),point(front,bottom),point(back,bottom),point(back,top)])};
}
