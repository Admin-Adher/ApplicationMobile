import {arrowWater} from './plan-arrow-water';
import {supplyKey} from './plan-supply-key';
import {supplyStrokes} from './plan-supply-strokes';
import {fineWater}from './plan-fine-water';
import {waterInk} from './plan-ink-water';
import {fireInk} from './plan-fire-ink';
import {attachInk} from './plan-ink-links';
import {printedPipes} from './plan-printed-pipes';
import {printedService,sheetKey} from './plan-pipe-key';
import { technicalLayerData } from './plan-technical-layers';
import { layerConnections,retainConnections,type Connection } from '../plan-connectivity';
import { technicalRuns, addTechnicalFeatures,type Detection } from './plan-technical-network';
import { fitTechnicalRoutes,type TechnicalLink } from './plan-technical-routes';
import { additionalTechnicalTags } from './plan-technical-labels';
import { isFineLineFragment } from '../plan-fine-lines';
import { refineTerraces } from '../plan-terrace';
import { axisStartSegments, extraAxes, primeAxis, rejectIsolatedRow, type AxisBubble } from '../plan-axis-support';
import { slabSectors } from '../plan-slab';
import { openBays } from '../plan-open-bays';
import { screenedAreas } from '../plan-underlay';
import { withoutFurniture } from '../plan-fragments';
import { sharedWorkspaces } from '../plan-shared';
import { adjacentInteriors } from '../plan-infill';
import { localTexture } from '../plan-learning';
import { detectInteriors } from '../plan-interiors';
import { candidateZones } from '../plan-zones';
import type { PlanAnalysis, PlanFeature, FeatureKind, Interior } from '../plan-intelligence';
import { traceFeatures, type SheetPixels, type Anchor } from '../plan-extract-raster';
import { calloutCircles, compose, type Operators } from '../plan-extract-vector';

type TextItem = {str:string; width:number; height:number; transform:number[]; dir?:string};
type View = {width:number; height:number; transform:number[]; scale:number};
type Label = {text:string; x:number; y:number; w:number; h:number; u:number; v:number};
type Line = PlanAnalysis['lines'][number];

const fold = (s:string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
const room = /^(?:BEDROOM|BATHROOM|SHOWER|KITCHEN|CLOSET|ROOM|LIVING|RECEPTION|CORRIDOR|TERRACE|STORE|HALL|LOBBY|IT ROOM|OFFICE|BAR|DINING|STORAGE|UTILITY|TOILET|WC|BAÑO|BANO|HABITACION|SAUNA|VESTIDOR|SERVICIO SANITARIO|EMPLEADOS|TOCADOR|DUCHAS|JARDIN|ESPACIO|CASILLEROS|PARQUEO|CONTENEDORES|SSHH|S[.]S[.]?|DORMITORIO|CUARTO|GUARDAROPA|DUCHA|VESTIBULO|TERRAZA|CONECTOR|CONEXION|INODORO|COCINA|COCINETA|RECEPCION(?:\/TIENDA)?|BODEGA|ENTRADA|OFICINA|PISCINA|ABASTECIMIENTO|PASILLO|ALMACEN|ALMACENAMIENTO|AREA DE|SALA|MUJERES|HOMBRES|CABINA|COMEDOR|LAVANDERIA|PATIO|BALCON|ESTAR|CAMERINO|ESCALERA|CHAMBRE|SALLE|SEJOUR|CUISINE|CELLIER|ENTREE|SALON|DEGAGEMENT|COULOIR|BUREAU|TERRASSE|DOUCHE|LOCAL|BUANDERIE|PALIER|GARAGE|SDB|SDE|T[1-9]|QUEEN|KING|STANDARD|SUITE|SPA)(?:[\s/]|$)/;
// Service spaces often have the same names as equipment or jobs. Accept
// these terms only with a spatially linked room number, never in prose.
const codedRoom = /^(?:ACCESO|SERVICIO|VAPOR|MANI\s*\/\s*PEDI|BASURERO|BASURA|BEBIDAS|CONGELADOR|ENFRIADOR|PARRILLA|PREFUNCION|SANITARIO|MEP|ELEC|MEC|DUCTO|BUFFET|LIMPIEZA|VESTUARIO|CIRCULACION|BIBLIOTECA|DESPACHO|REUNIONES|COMERCIO|PARKING|SANITAIRES?|ATELIER|REUNION|LOGE|VESTIAIRES?|RESERVE|RANGEMENT|SAS|ENTREPOSAGE|CAVE|JARDIN|ACCUEIL|BIBLIOTHEQUE|ESCALIER|CIRCULATION|LAVABOS?|TECHNIQUE|PLANT ROOM|MECHANICAL|ELECTRICAL|CHANGE ROOM|CHANGING|LAUNDRY|BATH|RESTROOM|LOUNGE|CONFERENCE|MEETING|ENTRY|ACCESS|LOCKER|MECH|PANTRY|WORKSHOP|GARDEN|GYM|STAIRWELL|STAIRS)(?:[\s/]|$)/;
const code = /^(?:[A-Z]{0,2}\d{1,4}(?:[-.]\d{1,3})?[A-Z]?)$/;
const equipment = /^(?:(?:FCU|VAV|AHU|RTU|DHU|EF|EXF|CU|SF|RF|HP|FAN|AC|PAC|CTA|VMC|TGBT|VRV|ACU|UPS|VFD|MAU|FAHU|WH|ERV)[- .]?\d+[A-Z]?|BDD|FD|BD[- ]+\d+\s*L\/S|O\.E\.D\.?|ACCESS PANEL|SPRINKLER|SMOKE DETECTOR|ROCIADOR|DETECTOR DE HUMO|DETECTEUR DE FUMEE|LUMINARIA|DIFFUSER)$/;
const network = /^(?:[Ø⌀]?\s*\d{2,4}\s*(?:[X×]\s*\d{2,4}|[Ø⌀])?\s*(?:MM\s*)?(?:[SREOFT]\/?A|ECS|EFS|EU|EV|EP|SUPPLY|EXHAUST|RETURN|VMC|SOUFFLAGE|REPRISE)|(?:DN|[Ø⌀])\s*\d{2,4}\s*(?:MM)?|(?:GAINE|DUCT|CONDUCTO|TUBERIA)\s+\d{2,4}(?:[X×]\d{2,4})?)$/;
const ignore = /(?:autodesk docs:|:\/\/|\S@\S|\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b)/i;
const round = (n:number) => Math.round(n*1000)/1000;
const bytes = (value:unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// PDF text origins are baseline starts. Project half the advance and the
// centre of the printed capitals, even for vertical or upside-down labels.
function position(item:TextItem,view:View,text:string): Label | undefined {
  const [a,b,c,d,x0,y0] = compose(view.transform,item.transform);
  const vertical = item.dir==='ttb';
  const w = (vertical?item.height:item.width)*view.scale;
  const h = Math.hypot(c,d);
  const norm = Math.hypot(a,b);
  if (!(h>0 && norm>0 && w>=0)) return;
  const u = vertical?-c/h:a/norm, v = vertical?-d/h:b/norm;
  const x = x0+u*w/2+(vertical?a:c)*.36, y = y0+v*w/2+(vertical?b:d)*.36;
  if (!(x>=0 && y>=0 && x<=view.width && y<=view.height)) return;
  return {x,y,text,w,h,u,v};
}

function stacked(a:Label,b:Label) {
  const dx=b.x-a.x,dy=b.y-a.y;
  const gap = (dy*a.u-dx*a.v)/a.h;
  return a.u*b.u+a.v*b.v>.98 && b.h/a.h>.6 && b.h/a.h<1.6 &&
    gap>.7 && gap<2.6 && Math.abs(dx*a.u+dy*a.v)<a.h*1.1;
}

const printedArea = /^\d+(?:[.,]\d+)?\s*m[²2]$/i;
function roomLabel(labels:Label[],i:number) {
  const name=[labels[i].text];
  let j=i;
  // Multi-line room tags use either a code above or a code below the name.
  for (;j+1<labels.length && j<i+4 && stacked(labels[j],labels[j+1]);j++) {
    const part=labels[j+1].text;
    if (code.test(part)) {
      // A room name can itself include an ordinal on its own line, then
      // the actual room identifier (e.g. MEETING ROOM / 2 / B101).
      const last=labels[j+2];
      if (/^\d$/.test(part) && last && stacked(labels[j+1],last) &&
          last.text.length>=2 && code.test(last.text) && !last.text.includes('.'))
        return {label:[...name,part,last.text].join(' '),end:j+2,numbered:true};
      return {label:[...name,part].join(' '),end:j+1,numbered:true};
    }
    if (part.length>30 || !/^[\p{L}0-9 &/.'()-]+$/u.test(part)) break;
    name.push(part);
  }
  if (i>0 && code.test(labels[i-1].text) && (stacked(labels[i-1],labels[i]) || stacked(labels[j],labels[i-1]))) {
    name.push(labels[i-1].text);
    return {label:name.join(' '),end:j,numbered:true};
  }
  // Some exporters write the reference, printed area, then room name.
  // Demand aligned baselines in the rendered sheet regardless of PDF order.
  if(i>=2 && printedArea.test(labels[i-1].text) && code.test(labels[i-2].text) &&
    stacked(labels[j],labels[i-2]) && stacked(labels[i-2],labels[i-1]))
    return {label:[...name,labels[i-2].text].join(' '),end:j,numbered:true,area:true};
  return {label:name.join(' '),end:j,numbered:false};
}

// Do not turn a clipped phrase in a note or the name of the building in
// the title block into a room. Both still belong in the searchable text.
function prose(labels:Label[],i:number,name:string) {
  const prev=i>0?fold(labels[i-1].text):'';
  const p=labels[i], next=labels[i+1];
  // Left-aligned workstations ("Spa / Director") and construction
  // notes are split across PDF rows, unlike centred room labels.
  const follows=(a:Label,b:Label)=>{
    const dx=b.x-a.x,dy=b.y-a.y, gap=(dy*a.u-dx*a.v)/a.h;
    return a.u*b.u+a.v*b.v>.98 && gap>.7 && gap<2.6 &&
      Math.abs(dx*a.u+dy*a.v+(a.w-b.w)/2)<a.h*.6;
  };
  if(next && /^(?:SUPERVISOR|DIRECTOR|MANAGER|RESPONSABLE|GERENTE)$/.test(fold(next.text)) && follows(p,next))
    return true;
  // A materials key may contain words such as "Jardín interno".
  if(/^(?:LOSA ESTRUCTURAL|PARED LIVIANA|MUROS ESTRUCTURALES)$/.test(prev) &&
      i>1 && /^(?:SALIDA DE DRENAJE|PARED |MUROS |LOSA )/.test(fold(labels[i-2].text)))return true;
  return /(?:^|\s)[-–—]\s*(?:PLANTAS?|PLANS?|ELEVATIONS?|COUPES?)\b/.test(fold(name)) ||
    /\s(?:DE|DEL|TIPO|TYPE|OF|DU|DES|LA|AND|Y)$/.test(fold(name)) ||
    (/\b(?:DE|DEL|OF|DU|DES|LA)$/.test(prev) && (stacked(labels[i-1],p)||follows(labels[i-1],p))) ||
    /^(?:PLANTA DE |PLANO DE |PLAN DE |[0-9]{2,}(?:[.][0-9]{2,}){2,}$)/.test(prev);
}

type Pos={x:number;y:number};
type Dot=Pos&{r:number;op:number};
type Leader={dot:Dot;tail:Pos;elbow?:Pos};

export function isPlanCallout(value:string) {
  return /^(?:\d{1,4}(?:[.,]\d{1,2})?[a-z]?|[a-z]{1,2}(?:[.,]?\d{1,3})?)$/i.test(value.trim());
}

type Bubble=Pos&{radius:number;tag:Label;feature:PlanFeature};

// Circled notes can look just like an isolated grid bubble. Identify an
// axis only in a row of at least three different, evenly sized markers.
// Compare the font and diameter before testing the alignment.
function markAxes(bubbles:Bubble[]) {
  const similar=(a:Bubble,b:Bubble)=>Math.abs(b.radius-a.radius)<.08*a.radius &&
    Math.abs(b.tag.h-a.tag.h)<.1*a.tag.h && Math.abs(b.tag.u*a.tag.u+b.tag.v*a.tag.v)>.99;
  // Angular ordering avoids a cubic search and works when the text
  // stays upright on an inclined grid. Order by printed ordinal so that
  // a disordered row of unrelated technical notes does not qualify.
  const ordinal=(s:string)=>/^[a-z]/i.test(s)
    ? s.toUpperCase().charCodeAt(0)+Number('0.'+(s.split(/[.,]/)[1]||0))
    : parseFloat(s.replace(',','.'));
  for(const a of bubbles) {
    const alpha=/^[a-z]/i.test(a.tag.text),key=ordinal(a.tag.text);
    const rays:{b:Bubble;angle:number;distance:number}[]=[];
    for(const b of bubbles) {
      if(b===a || !similar(a,b) || /^[a-z]/i.test(b.tag.text)!==alpha)continue;
      const diff=ordinal(b.tag.text)-key;
      if(!diff || Math.abs(diff)>12)continue;
      const x=b.x-a.x,y=b.y-a.y,distance=Math.hypot(x,y);
      if(distance<1.6*a.radius)continue;
      const sign=Math.sign(diff);
      rays.push({b,angle:Math.atan2(y*sign,x*sign),distance:distance*sign});
    }
    rays.sort((p,q)=>p.angle-q.angle);
    if(rays.length<2)continue;
    for(let i=0;i<rays.length;i++) {
      const p=rays[i],q=rays[(i+1)%rays.length];
      if((p.distance-q.distance)*(ordinal(p.b.tag.text)-ordinal(q.b.tag.text))<=0)continue;
      if(Math.max(0,p.distance,q.distance)-Math.min(0,p.distance,q.distance)<5*a.radius)continue;
      const gap=Math.abs(p.angle-q.angle);
      const offset=Math.min(gap,2*Math.PI-gap)*Math.max(Math.abs(p.distance),Math.abs(q.distance));
      if(offset<.45*a.radius) {
        a.feature.axis=p.b.feature.axis=q.b.feature.axis=true;
      }
    }
  }
  // A cropped detail can show only two parallel axes. Require another
  // grid family (letters versus numbers) with the same bubble diameter.
  const grid=bubbles.filter(b=>b.feature.axis);
  for(const a of bubbles) {
    if(a.feature.axis)continue;
    const {u,v,text}=a.tag;
    const alpha=/^[a-z]/i.test(text);
    if(!grid.some(b=>Math.abs(a.radius-b.radius)<.08*a.radius && /^[a-z]/i.test(b.tag.text)!==alpha))continue;
    if(bubbles.some(b=>{
      if(!similar(a,b) || /^[a-z]/i.test(b.tag.text)!==alpha)return false;
      const diff=Math.abs(ordinal(text)-ordinal(b.tag.text));
      const x=b.x-a.x,y=b.y-a.y;
      return diff>0 && diff<=2 && Math.hypot(x,y)>5*a.radius &&
        Math.min(Math.abs(y*u-x*v),Math.abs(x*u+y*v))<.45*a.radius;
    }))a.feature.axis=true;
  }
  // The opposite end of the same axis may be printed alone. Secondary
  // axes are often staggered by one bubble diameter to fit their labels.
  const rows=bubbles.filter(b=>b.feature.axis);
  for(const a of bubbles) {
    if(a.feature.axis)continue;
    const {u,v,text}=a.tag;
    const root=text.split(/[.,]/)[0].toUpperCase();
    for(const b of rows) {
      if(!similar(a,b))continue;
      const x=b.x-a.x,y=b.y-a.y;
      const offset=Math.min(Math.abs(y*u-x*v),Math.abs(x*u+y*v))/a.radius;
      if((text===b.tag.text && offset<.3) ||
          (text.length>root.length && root===b.tag.text.toUpperCase() && offset<2.2)) {
        a.feature.axis=true;
        break;
      }
    }
  }
}

// A printed name outside a room is sometimes connected to the inside
// by a thin line ending in a solid dot. A nearby stroke or an empty
// dimension circle must not move the label. Inspect the PDF path itself.
function roomLeaders(view:View,ops:Operators):Leader[] {
  const {fnArray,argsArray}=ops;
  const leaders:Leader[]=[], recent:Dot[]=[];
  // Some CAD exporters draw the tail before the leg attached to the dot.
  // Collect a bounded neighbourhood on either side of the first segment.
  type Leg={from:Pos;to:Pos;op:number};
  const nearby:Leg[]=[];
  let m=view.transform, stroke=true, fill=true, visible=true;
  const stack:{m:number[];stroke:boolean;fill:boolean;visible:boolean}[]=[];
  const extent=Math.max(view.width,view.height);
  for(let i=0;i<Math.min(fnArray.length,1200000);i++) {
    const op=fnArray[i],args=argsArray[i];
    if(op===10||op===74||op===76) {
      if(stack.length>=256)return [];
      stack.push({m,stroke,fill,visible});
      if(op===74&&args[0])m=compose(m,args[0] as ArrayLike<number>);
    } else if(op===11||op===75||op===77) {
      const prev=stack.pop();
      if(prev)({m,stroke,fill,visible}=prev);
    } else if(op===12)m=compose(m,args as number[]);
    else if(op===58||op===92)stroke=op===58&&args[0]!=='#ffffff';
    else if(op===59||op===93)fill=op===59&&args[0]!=='#ffffff';
    else if(op===9) {
      for(const [key,value] of args[0] as [string,number][])
        if((key==='CA'||key==='ca')&&value===0)visible=false;
    } else if(op===91&&visible) {
      const [paint,paths]=args as [number,ArrayLike<number>[]];
      if(paths?.length!==1)continue;
      const path=paths[0];
      if(!path||path[0]!==0)continue;
      const at=(k:number)=>({x:m[0]*path[k]+m[2]*path[k+1]+m[4],y:m[1]*path[k]+m[3]*path[k+1]+m[5]});
      if(fill&&paint>=22&&paint<=27&&(path.length===31||path.length===32)&&
          path[3]===2&&path[10]===2&&path[17]===2&&path[24]===2) {
        const a=at(1),b=at(8),c=at(15),d=at(22),end=at(29);
        const x=(a.x+c.x)/2,y=(a.y+c.y)/2,r=Math.hypot(a.x-x,a.y-y);
        if(!(r>extent*.0002&&r<extent*.004) ||
           Math.hypot(a.x-end.x,a.y-end.y)>r*.15 ||
           Math.hypot((b.x+d.x)/2-x,(b.y+d.y)/2-y)>r*.15 ||
           Math.abs(Math.hypot(b.x-x,b.y-y)-r)>r*.15 ||
           Math.abs((a.x-x)*(b.x-x)+(a.y-y)*(b.y-y))>r*r*.15)continue;
        if(recent.length===6)recent.shift();
        recent.push({x,y,r,op:i});
      } else if(stroke&&paint===20&&path.length===6&&path[3]===1&&recent.length) {
        // PDF drafting exports usually draw the endpoint, its outline and
        // then the extension. Keep the matching window and work bounded.
        const first=at(1),last=at(4);
        if(nearby.length===12)nearby.shift();
        const leg={from:first,to:last,op:i};
        nearby.push(leg);
        const extend=(dot:Dot,elbow:Pos,next:Leg)=>{
          if(Math.abs(dot.op-next.op)>75||leaders.length>=2048)return;
          const touches=(p:Pos)=>Math.hypot(p.x-elbow.x,p.y-elbow.y)<dot.r*.22;
          const tail=touches(next.from)?next.to:touches(next.to)?next.from:undefined;
          if(!tail)return;
          const ax=tail.x-elbow.x,ay=tail.y-elbow.y,bx=dot.x-elbow.x,by=dot.y-elbow.y;
          const firstLength=Math.hypot(ax,ay),secondLength=Math.hypot(bx,by);
          if(firstLength>dot.r*2 && secondLength>dot.r*2 &&
             Math.abs(ax*bx+ay*by)<.035*firstLength*secondLength)
            leaders.push({dot,elbow,tail});
        };
        for(let j=leaders.length-1;j>=0&&j>=leaders.length-12;j--){
          const prev=leaders[j];
          if(!prev.elbow)extend(prev.dot,prev.tail,leg);
        }
        for(const dot of recent) {
          if(i-dot.op>300)continue;
          const tail=Math.hypot(first.x-dot.x,first.y-dot.y)<.2*dot.r?last:
            Math.hypot(last.x-dot.x,last.y-dot.y)<.2*dot.r?first:undefined;
          if(!tail||Math.hypot(dot.x-tail.x,dot.y-tail.y)<dot.r*3)continue;
          for(const next of nearby)if(next!==leg&&next.op>dot.op)extend(dot,tail,next);
          if(leaders.length>=2048)return [];
          leaders.push({dot,tail});
        }
      }
    }
  }
  // The elbow itself must not compete with the true end of the callout.
  const bent=new Set(leaders.filter(l=>l.elbow).map(l=>l.dot));
  return leaders.filter(l=>l.elbow || (!bent.has(l.dot) &&
    Math.hypot(l.dot.x-l.tail.x,l.dot.y-l.tail.y)>=l.dot.r*5));
}

// Offsets are measured in units of printed character height, in the
// label's own coordinate system. Score the attachment to the text box,
// not the distance to the room (a leader may cross several partitions).
function roomLeader(rows:Label[],leaders:Leader[]) {
  const top=rows[0],bottom=rows[rows.length-1];
  const {u,v,h}=top;
  const halfWidth=Math.max(2.75,...rows.map(row=>row.w/(2*h)));
  const span=((bottom.y-top.y)*u-(bottom.x-top.x)*v)/h;
  let target:Leader|undefined;
  for(const entry of leaders) {
    const {dot,tail,elbow}=entry;
    if(dot.r<h*.12||dot.r>h*.55)continue;
    const leg=elbow??dot;
    const dx=leg.x-tail.x,dy=leg.y-tail.y;
    const across=dx*u+dy*v,along=dy*u-dx*v;
    const lateral=Math.abs(across)>Math.abs(along);
    if(Math.min(Math.abs(across),Math.abs(along))>.3*Math.hypot(dx,dy))continue;
    const x=tail.x-top.x,y=tail.y-top.y;
    const a=(x*u+y*v)/h,b=(y*u-x*v)/h;
    const error=lateral?Math.abs(a*Math.sign(across)-halfWidth):Math.abs((along>0?b-span:-b)-.65);
    const offset=lateral?Math.abs(b-span/2):Math.abs(a);
    // Frozen two-variable logistic fit on annotated PDF leader pairs.
    // Conservative logit cut-off. Never resolve competing dots by score.
    const score=7.1051-4.0155*error-2.7369*offset;
    if(!(score>=5.29) || offset>.35 || error>.36)continue;
    if(target)return;
    target=entry;
  }
  return target;
}

export function extractPlan(view:View, items:TextItem[], operators?:Operators, raster?:SheetPixels, layerNames?:Record<string,string>): PlanAnalysis {
  const {width,height}=view;
  const lines:Line[]=[], features:PlanFeature[]=[], labels:Label[]=[];
  let lineBytes=2, partial=!operators;
  const coords = (x:number,y:number) => ({x:round(x*100/width),y:round(y*100/height)});
  const seen=new Set<string>();
  for (const item of items) {
    if (!item.str || !item.transform) continue;
    const text=item.str.replace(/[\x00-\x1f\s]+/g,' ').trim();
    if (!text || ignore.test(text)) continue;
    const label=position(item,view,text);
    if (!label) continue;
    const {x,y}=coords(label.x,label.y);
    const line:Line=[x,y,text.slice(0,360)];
    const key=JSON.stringify(line);
    if (seen.has(key)) continue;
    if (text.length>360) partial=true;
    if (lines.length>=3500 || (lineBytes+=bytes(line)+1)>90000) { partial=true; break; }
    seen.add(key);
    lines.push(line);
    labels.push(label);
  }

  const used = new Set<string>(), anchors:Anchor[]=[];
  function add(kind:FeatureKind,label:string,key:Pos,leader?:Leader) {
    const p=leader?{...key,x:leader.dot.x,y:leader.dot.y,w:2*leader.dot.r}:key;
    const {x,y}=coords(p.x,p.y);
    if (!(x>=0 && y>=0 && x<=100 && y<=100)) return;
    if (features.length>=600) { partial=true; return; }
    // Keep correction IDs stable when a printed tag has a leader.
    const origin=coords(key.x,key.y);
    const id=kind[0]+Math.round(origin.x*1000).toString(36)+'-'+Math.round(origin.y*1000).toString(36);
    if (used.has(id)) return;
    used.add(id);
    const feature = {id,x,y,kind,label:label.slice(0,140)};
    features.push(feature);
    if (raster && (kind==='room' || kind==='network')) {
      const {u,v,w,h}=p as Label;
      const scale=raster.width/view.width;
      const anchor:Anchor={feature,u,v,w:w*scale,h:h*scale};
      if(leader)anchor.leader={from:coords(leader.tail.x,leader.tail.y),to:{x,y},
        elbow:leader.elbow&&coords(leader.elbow.x,leader.elbow.y)};
      anchors.push(anchor);
    }
    return feature;
  }

  let secondary:AxisBubble[]=[];
  if (operators && labels.some(l=>isPlanCallout(l.text))) {
    const geometry=calloutCircles(view.transform,operators);
    partial ||= geometry.partial;
    const tags=labels.filter(l=>isPlanCallout(l.text));
    const bubbles:Bubble[]=[];
    let comparisons=0;
    for (const c of geometry.circles) {
      if ((comparisons+=tags.length)>5_000_000) {partial=true;break;}
      const tag=tags.find(l=>Math.abs(l.x-c.x)<c.radius*.32 && Math.hypot(l.x-c.x,l.y-c.y)<c.radius*.32 &&
        Math.max(l.w,l.h)<c.radius*2.1 && l.h>c.radius*.4);
      if (!tag)continue;
      const feature=add('symbol',tag.text,c);
      if(feature)bubbles.push({...c,tag,feature});
    }
    markAxes(bubbles);
    rejectIsolatedRow(bubbles,view,raster);
    const primes=labels.filter(l=>primeAxis(l.text));
    const extra:AxisBubble[]=[];
    if(primes.length*geometry.circles.length<=500_000){
      for(const tag of primes){
        const c=geometry.circles.find(p=>Math.hypot(tag.x-p.x,tag.y-p.y)<p.radius*.32 &&
          Math.max(tag.w,tag.h)<p.radius*2.1&&tag.h>p.radius*.4);
        if(c)extra.push({...c,tag});
      }
    }
    secondary=extraAxes([...bubbles,...extra],tags,view,raster);
  }
  // Unqualified AC numbers are also architectural accessory codes.
  // Require a mechanical heading, unit or air duct, never a note in prose.
  const mechanical=labels.some(p=>{
    const text=fold(p.text);
    return /^(?:(?:HVAC|CVC|CLIMATISATION|CLIMATIZACION|AIRE ACONDICIONADO|AIR CONDITIONING)\b|(?:FCU|AHU|ERV|VAV|RTU|DHU|CTA|VRV)[- .]?\d+[A-Z]?$)/.test(text)||
      network.test(text)&&/(?:[SREO]\/?A|SUPPLY|EXHAUST|RETURN|VMC|SOUFFLAGE|REPRISE)$/.test(text);
  });
  const services=sheetKey(labels);
  let leaders:Leader[]|undefined;
  for(let i=0;i<labels.length;i++){
    const p=labels[i],text=fold(p.text);
    if(services.legend.has(p))continue;
    if (equipment.test(text)) {
      const feature=add('equipment',p.text,p);
      // Retain the original ID for existing reviews and corrections.
      if(feature&&!mechanical&&/^AC\d/.test(text))feature.kind='label';
    }
    else if (network.test(text)) {
      const resolved=printedService(p.text,services);
      if(resolved!==null)add('network',resolved??p.text,p);
    }
    else if (text.length<=35 && (room.test(text) || codedRoom.test(text) || (i>0 && printedArea.test(labels[i-1].text)))) {
      const tag=roomLabel(labels,i);
      if ((room.test(text) && (tag.numbered || !prose(labels,i,tag.label))) ||
          (tag.numbered && (codedRoom.test(text) || tag.area) && !/\s\d+\.\d+$/.test(tag.label) && !prose(labels,i,tag.label)) ||
          (tag.numbered && i>0 && printedArea.test(labels[i-1].text) && stacked(labels[tag.end],labels[i-1]))) {
        if(tag.numbered&&operators&&!leaders)leaders=roomLeaders(view,operators);
        const rows=labels.slice(i,tag.end+1);
        if(tag.area)rows.push(labels[i-2],labels[i-1]);
        else if(i>0&&printedArea.test(labels[i-1].text)&&stacked(labels[tag.end],labels[i-1]))
          rows.push(labels[i-1]);
        const leader=tag.numbered&&leaders?.length?roomLeader(rows,leaders):undefined;
        add('room',tag.label,p,leader);
        i=tag.end;
      }
    }
    else if (/^(?:NOTES?|NOTAS?|LEYENDA|LEGEND|LEGENDE)(?:\s|$)/.test(text)) add('note',p.text,p);
  }
  if (raster && anchors.length) traceFeatures(raster,anchors);
  const ductLinks:TechnicalLink[]=[],links:Connection[]=[];
  additionalTechnicalTags(labels,add,services);
  if (operators && raster && features.some(f=>f.kind==='network')){
    try { fitTechnicalRoutes(view,operators,raster,features,ductLinks);links.push(...ductLinks); }
    catch { /* Retain the printed labels if the path stream is incomplete. */ }
  }
  if (raster && anchors.length) refineTerraces(raster,features);
  const result:PlanAnalysis={width,height,lines,features};
  const outlines:NonNullable<PlanAnalysis['codedOutlines']>=[];
  let size=bytes({width,height,lines,features:[],partial:true});
  for(let i=0;i<features.length;i++) {
    size+=bytes(features[i])+1;
    if(size>220000) {features.length=i;partial=true;break;}
  }
  if (raster) {
    // Stay within the existing WebView and legacy analysis payload budget.
    // Prefer printed features to any supplementary unnamed contours.
    const zones=candidateZones(raster,labels);
    // The WebView is shared with older native clients. Always set zones
    // when including local hints so even those clients strip both fields.
    size+=32;
    const supplements:Interior[]=[];
    try {
      for(const area of detectInteriors(view,operators,raster,lines,{features,out:outlines})){
        if(area.supplement){supplements.push(area);continue;}
        const cost=bytes(area)+1;
        if(size+cost>219900)break;
        size+=cost;
        result.zones??=[];
        (result.interiors??=[]).push(area);
      }
    } catch {
      // An unsupported path must not erase the existing text or contours.
      partial=true;
    }
    for(const poly of zones){
      size+=bytes(poly)+1;
      if(size>219900)break;
      (result.zones??=[]).push(poly);
    }
    // Reserve room for the original features and zones before allocating
    // the local sketch. Older readers discard it whenever zones is set.
    const texture=localTexture(raster,219800-size);
    if(texture){result.zones??=[];result.texture=texture;size+=bytes(texture)+12;}
    // New suggestions must not evict ordinary contours or shrink the
    // image used to recognise examples approved by the reviewer.
    try {
      supplements.push(...adjacentInteriors(raster,features,result.interiors));
    } catch {
      // Retain every primary observation if adjacent wall evidence is incomplete.
    }
    for(const area of supplements){
      const cost=bytes(area)+1;
      if(size+cost>219900)continue;
      size+=cost;
      result.zones??=[];
      (result.interiors??=[]).push(area);
    }
    try {
      // Preserve the original registration geometry and texture. Mark
      // uncertain fragments only while there is room in the old payload.
      if(result.interiors){
        const keep=new Set(withoutFurniture(raster,features,result.interiors));
        for(const area of result.interiors)if(size+16<=219900&&
          (!keep.has(area)||isFineLineFragment(raster,features,area))){
          area.fragment=true;
          size+=16;
        }
      }
      for(const area of sharedWorkspaces(raster,features)){
        const cost=bytes(area)+1;
        if(size+cost>219900)continue;
        size+=cost;
        result.zones??=[];
        (result.interiors??=[]).push(area);
      }
    } catch {
      // Keep ordinary printed features usable if this optional pass fails.
    }
    try {
      // Only offer the complete group. Do not evict earlier evidence.
      const areas=screenedAreas(raster,features);
      if(areas.length&&size+bytes(areas)+32<=219900){
        result.zones??=[];
        result.underlay=areas;
        size+=bytes(areas)+32;
      }
      const bays=openBays(raster,features);
      if(bays.length&&size+bytes(bays)+32<=219900){
        result.zones??=[];
        result.openBays=bays;
        size+=bytes(bays)+32;
      }
    } catch {
      // Independent optional pass, no change to ordinary contours.
    }
    try {
      // Technical slope contours are a separate layer. Never evict
      // earlier observations or change the texture size to fit them.
      for(const sector of slabSectors(view,operators,raster,lines,zones)){
        const cost=bytes(sector)+1+(result.slab?0:12);
        if(size+cost>219900)continue;
        size+=cost;
        result.zones??=[];
        (result.slab??=[]).push(sector);
      }
    } catch {
      // Unusable linework cannot invalidate the normal preview.
    }
  }
  if (partial || !labels.length) result.partial=true;
  // Do not displace any room, contour, texture or previously numbered tag.
  if(secondary.length){
    let available=219900-bytes(result);
    for(const mark of secondary){
      if(mark.feature){
        if(available>=12){mark.feature.axis=true;available-=12;}
      } else if(available>=130&&features.length<600){
        const f:PlanFeature|undefined=add('symbol',mark.tag.text,mark);
        if(f){f.axis=true;available-=bytes(f)+1;}
      }
    }
  }
  if(raster && features.some(f=>f.axis)){
    // Optional on-screen guides may use only the bytes left after
    // extracting actual observations. Never extrapolate a hidden end.
    let available=219900-bytes(result);
    for(const [f,tip] of axisStartSegments(features,raster)){
      const cost=bytes(tip)+11;
      if(cost>available)break;
      if(tip.x>=0&&tip.x<=100&&tip.y>=0&&tip.y<=100){
        f.axisTip=tip;
        available-=cost;
      }
    }
  }
  // The new review layer must never evict a contour, example texture,
  // secondary axis marker or on-screen guide on densely annotated pages.
  if(outlines.length){
    let available=219900-bytes(result)-36;
    for(const outline of outlines){
      const cost=bytes(outline)+1;
      if(cost>available)continue;
      available-=cost;
      result.zones??=[];
      (result.codedOutlines??=[]).push(outline);
    }
  }
  // Named service layers are optional. Never displace existing anchors,
  // verified geometry or review hints to fit a dense set of symbols.
  if(operators&&layerNames){
    try {
      const {equipment,strokes,junctions,ports}=technicalLayerData(view,operators,layerNames,raster,lines,services);
      if(equipment.length||strokes.length){
        const runs=technicalRuns(view,strokes);
        const assigned=new Map<Detection,string>();
        if(addTechnicalFeatures(features,[...runs,...equipment],219900-bytes(result),assigned))result.partial=true;
        if(runs.length)links.push(...layerConnections(view,runs,assigned,junctions,ports));
      }
    } catch { /* Keep ordinary extraction on unsupported PDF operators. */ }
  }
  if(operators&&raster){
    const servicesDrawn=new Set(features.filter(f=>f.kind==='network'&&f.polygon).map(f=>f.label));
    if(!['Eau sanitaire','Eau chaude','Eau froide','Bouclage ECS','Eau glacée'].some(s=>servicesDrawn.has(s))){
      try {
        const water=supplyKey(view,operators,raster,labels,layerNames??{},services)??supplyStrokes(view,operators,raster,labels,layerNames??{},services)??waterInk(view,operators,raster,labels,layerNames??{},services)??fineWater(view,operators,raster,labels,layerNames??{},services)
          ??arrowWater(view,operators,raster,layerNames??{},services);
        if(water)attachInk(result,water,links,219900-bytes(result));
      }catch{ /* Corrupt PDF drawing commands are not connection evidence. */ }
    }
    if(!servicesDrawn.has('Réseau incendie')){
      try {
        const fire=fireInk(view,operators,raster,labels,layerNames??{},219900-bytes(result)-bytes(links));
        if(fire)attachInk(result,fire,links,219900-bytes(result));
      }catch{ /* Retain the previously parsed features. */ }
    }
  }
  if(!result.ink&&operators&&raster&&(!layerNames||!Object.keys(layerNames).length)){
    try {
      const printed=printedPipes(view,operators,raster,labels);
      if(printed.length&&addTechnicalFeatures(features,printed,219900-bytes(result)))result.partial=true;
    } catch { /* No inferred strokes on an incomplete operator stream. */ }
  }
  if(links.length)retainConnections(result,links,219900-bytes(result));
  return result;
}
