import {keyText,symbolTable,type SheetKey} from './plan-pipe-key';
import {alignCaps,ductOutline,isDuctCap,redPipe,sprinklerPipeLayers,stripAxes} from './plan-service-geometry';
import { compose, type Operators } from '../plan-extract-vector';
import { compactLoop, outline, technicalContacts, type Outline } from '../plan-technical-contacts';

type Point={x:number;y:number};
type View={width:number;height:number;transform:number[]};
type Names=Record<string,string>;
type Device=Point&{kind:'equipment';label:string};
type Stroke={pairedOnly?:boolean;a:Point;b:Point;layer:string;label:string;strip?:boolean;duct?:boolean};
type Layer={foreground?:boolean;checkKey?:boolean;pairedOnly?:boolean;mixed?:boolean;id:string;label:string;network:boolean;only?:string};
type Box=Outline&{x:number;y:number;u:number;v:number;lines:number;arcs:number;up:number;down:number};
type Group={spec:Layer;boxes:Box[]};
type Raster={width:number;height:number;pixels:Uint32Array};
type State={dark:boolean;m:number[];ink:boolean;opaque:boolean;fill:boolean;alpha:number;clip:number[]};

// Only admit named, visible service layers. Match complete CAD tokens,
// including a referenced drawing's suffix, never a generic "M" or "E".
function service(id:string,name:string,keyMap:SheetKey|undefined,firePlan:boolean):Layer|undefined{
  if(typeof name!=='string'||name.length>512)return;
  const n=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().split(/\||\$\d+\$/).pop()!.trim().replace(/[ _]+/g,'-');
  if(/(?:^|-)(?:ANNO|DIMS?|TAG[S]?|SYMB|IDEN|TEXT|HIDL|HDLN|HATCH|REF|DEMO|LEGD|LEGEND[A-Z]*|LEYENDA[S]?|TTLB|NOTE[S]?|DETAIL|DETL|SCHEM|ABND|AXIS|GRID|LABEL[S]?)(?:-|$)/.test(n))return;
  const item=(label:string,network=false)=>({id,label,network});
  if(/^(?:F-SPRN-(?:STD|HEADS?|EQPM)|SPRINKLER-HEADS?|ROCIADORES|SPRINKLERS|SPRNKS)$/.test(n))return item('Sprinkler');
  if(/^(?:FIRE-ALARM-(?:DEVICES|EQPM)|E-FIRE-ALRM|ALARME-INCENDIE|F-ALRM-DEVC)$/.test(n))return item('Alarme incendie');
  if(/^(?:SMOKE-DETECTORS?|DETECTEURS?-DE-FUMEE|F-SMOK-DETC)$/.test(n))return item('Détecteur de fumée');
  if(/^(?:A-CLNG-LITE|E-LITE-(?:FIXT|EQPM)|LUMINAIRES?|LUMINARIAS|LIGHTING-FIXTURES)$/.test(n))return item('Luminaire');
  if(/^(?:M-HVAC-(?:CDFF|DIFF|GRIL)|DIFFUSERS|DIFFUSEURS|DIFUSORES)$/.test(n))return item('Diffuseur CVC');
  if(/^(?:M-EQP[MT]|M-HVAC-EQP[MT]|HVAC-EQUIPMENT|EQUIPOS-HVAC)$/.test(n))return item('Équipement CVC');
  if(/^(?:P-(?:SANR-|PLBG-)?FIXT|PLUMBING-FIXTURES|APPAREILS-SANITAIRES|APARATOS-SANITARIOS)$/.test(n))return item('Appareil sanitaire');
  if(/^(?:E-POWR-(?:RECP|OUTL)|PRISES-ELECTRIQUES|TOMACORRIENTES)$/.test(n))return item('Prise électrique');
  if(/^(?:E-POWR-PANL|TABLEAUX-ELECTRIQUES|TABLEROS-ELECTRICOS)$/.test(n))return item('Tableau électrique');
  if(/^(?:E-EQP[MT]|E-POWR-EQP[MT]|ELECTRICAL-EQUIPMENT)$/.test(n))return item('Équipement électrique');
  if(/^(?:P-(?:CWTR-|HWTR-)?VALV|VANNES|VALVES|VALVULAS)$/.test(n))return {...item('Vanne'),
    only:n==='P-CWTR-VALV'?'Eau froide':n==='P-HWTR-VALV'?'Eau chaude':undefined};
  // Some exporters put the phase before the system, others after it.
  // Strip it for classification only. The original OCG still owns the line.
  const key=n.replace(/-(?:NEW|EXISTING|EXIST|EXST|N|E)$/,'')
    .replace(/^(M|F|FP|P)-(?:NEW|EXISTING|EXIST|EXST)-/,'$1-');
  if(/^P-(?:SPRN|SPRK|SPKL|SPRINKLER)-(?:PIPE|PIPING)$/.test(key)){
    const meaning=keyMap?.codes.get(key.split('-')[1]);
    if(!firePlan||meaning!==undefined&&meaning!=='Réseau sprinklers')return;
    return {...item('Réseau incendie',true),checkKey:true};
  }
  const local=key.match(/^(?:(?:CVC|PLB|PLOMBERIE|P|M|F|FP)-)?([A-Z]{2,6})-(?:PIPE|PIPING|TUYAUTERIE|RESEAU)$/)
    ??key.match(/^(?:CVC|PLB|PLOMBERIE|RESEAU)-([A-Z]{2,6})$/);
  if(local&&keyMap?.codes.has(local[1])){
    const meaning=keyMap.codes.get(local[1]);
    if(!meaning)return;
    return {...item(local[1]+' · '+meaning,true),checkKey:true};
  }
  if(/^(?:CVC|M)-(?:EGD|EGR)(?:-PIPE)?$/.test(key)){
    const code=key.split('-')[1];
    if(keyMap?.codes.has(code)){
      const meaning=keyMap.codes.get(code);
      return meaning?item(code+' · '+meaning,true):undefined;
    }
    // Preserve the actual unexpanded code until its meaning is verified.
    return item(code,true);
  }
  // Distribution layers also contain diffuser symbols and grille
  // diagonals. Only admit geometry with independent wall evidence.
  if(/^M-HVAC-(?:SUPP|RETN|EXHS|OUTD)$/.test(key))
    return {...item('Gaine de ventilation',true),pairedOnly:true};
  if(/^(?:M-(?:HVAC-)?(?:DUCTS?(?:-STD)?(?:-(?:SUPP|SUPPLY|RETN|RETURN|EXHS|EXHAUST|OUTSIDE|SA|RA|EA|OA|FLEX))?|(?:SUPP|SUPPLY|RETN|RETURN|EXHS|EXHAUST|SA|RA|EA|OA)-DUCT|FLEX-(?:SUPPLY|RETURN))|HVAC-DUCTS?|DUCTWORK|(?:CVC-)?GAINES?-(?:VENTILATION|SOUFFLAGE|REPRISE|EXTRACTION|AIR-NEUF)|DUCTOS?-(?:VENTILACION|RETORNO|EXTRACCION))$/.test(key))
    return item('Gaine de ventilation',true);
  // A domestic piping layer may contain both feeds even when its
  // name suggests a temperature. Keep the indication deliberately broad.
  if(/^P-DOMW-(?:[HC]PIP|PIPING|PIPE)$/.test(key))return item('Eau sanitaire',true);
  const water=key.replace(/^P-(?:DOMW|WATR|WATER|WS|PIPING|PIPE|PLBG|PLMB-SERV-WTR)-/,'P-');
  if(/^(?:P-(?:CWTR|DCW|CW|COLD|COLD-WATER|EFS?)(?:-PIPE)?|D?CW-PIPE|(?:PLB-|PLOMBERIE-)?EFS|EAU-FROIDE|AGUA-FRIA|(?:DOMESTIC-)?COLD-WATER)$/.test(water))
    return item('Eau froide',true);
  if(/^(?:P-(?:HWTR|DHW|HW|HOT|HOT-WATER|ECS)(?:-PIPE)?|D?HW-PIPE|(?:PLB-|PLOMBERIE-)?ECS|EAU-CHAUDE|AGUA-CALIENTE|(?:DOMESTIC-)?HOT-WATER)$/.test(water))
    return item('Eau chaude',true);
  if(/^(?:P-(?:D?HWR|RECS)(?:-PIPE)?|(?:PLB-|PLOMBERIE-)?RECS|BOUCLAGE-ECS|HOT-WATER-RETURN)$/.test(water))
    return item('Bouclage ECS',true);
  if(/^(?:P-(?:PIPING-)?(?:SANR|SANT|SAN|WASTE|SEWER)(?:-PIPE|-ABOVE|-BELOW|-UNDG)?|(?:PLB-|PLOMBERIE-)EU|EAUX-USEES|AGUAS-RESIDUALES|SANITARY-DRAINAGE)$/.test(key))
    return item('Évacuation sanitaire',true);
  if(/^(?:P-STRM(?:-PIPE)?|EAUX-PLUVIALES|AGUAS-PLUVIALES)$/.test(n))return item('Eaux pluviales',true);
  if(/^(?:P-(?:GAS|NGAS)(?:-PIPE)?|GAZ-NATUREL|GAS-NATURAL|NATURAL-GAS)$/.test(n))return item('Gaz',true);
  if(/^(?:[ET]-DATA-(?:WIRE|CABL)|T-CABL-DATA|VDI-CABLES|RESEAU-VDI|DATA-CABLES|CABLEADO-DE-DATOS)$/.test(n))return item('Réseau VDI',true);
  if(/^(?:M-(?:HWS|HWR|HHWS|HHWR)(?:-PIPE)?|CHAUFFAGE-(?:ALLER|RETOUR)|HOT-WATER-HEATING)$/.test(n))return item('Chauffage',true);
  if(/^(?:M-(?:CHWS|CHWR)(?:-PIPE)?|EAU-GLACEE-(?:ALLER|RETOUR)|CHILLED-WATER)$/.test(n))return item('Eau glacée',true);
  if(/^(?:M-(?:REFR|REFG)(?:-PIPE)?|FLUIDE-FRIGORIGENE|REFRIGERANT-PIPE)$/.test(n))return item('Fluide frigorigène',true);
  if(/^(?:P-COMP-AIR|AIR-COMPRIME|COMPRESSED-AIR)$/.test(n))return item('Air comprimé',true);
  if(/^(?:(?:F|FP)-(?:SPRN|SPRK|SPKL|SPRINKLER|WET|DRY|FIRE)-(?:PIPE|PIPING|MAIN|BRANCH)|SPRKVIEW|(?:FP|FF|FIRE|SPRINKLER|FIRE-PROTECTION)-(?:PIPE|PIPING)|RESEAU-(?:INCENDIE|SPRINKLERS?|RIA)|RED-(?:CONTRA-INCENDIO|DE-ROCIADORES))$/.test(key))
    return item('Réseau incendie',true);
  if(/^(?:[ET]-(?:POWR-)?(?:CTRY|CABL-TRAY)|CABLE-TRAY|CHEMIN-DE-CABLES|BANDEJA-DE-CABLES)$/.test(n))return item('Chemin de câbles',true);
  if(/^(?:E-(?:POWR|LITE)-(?:WIRE|CIRC|COND)|ELECTRICAL-CONDUIT)$/.test(n))return item('Circuit électrique',true);
}

function cluster(rows:Box[],pad:number){
  const groups:Box[]=[];
  for(const a of rows.sort((a,b)=>a.x-b.x)){
    // Merge the outlines of the same symbol across separate PDF paths.
    // Avoid treating the many tiny segments of a hatch as separate items.
    for(let i=groups.length-1;i>=0;i--){
      const b=groups[i];
      if(b.u+pad<a.x||b.x>a.u+pad||b.v+pad<a.y||b.y>a.v+pad)continue;
      // A compound symbol retains an outline only if that verified contour
      // fully encloses the other strokes.
      if(b.x<=a.x&&b.u>=a.u&&b.y<=a.y&&b.v>=a.v&&b.outline)a.outline=b.outline;
      else if(a.x>b.x||a.u<b.u||a.y>b.y||a.v<b.v)a.outline=undefined;
      a.x=Math.min(a.x,b.x);a.y=Math.min(a.y,b.y);a.u=Math.max(a.u,b.u);a.v=Math.max(a.v,b.v);
      a.lines+=b.lines;a.arcs+=b.arcs;a.up+=b.up;a.down+=b.down;
      groups.splice(i,1);
    }
    groups.push(a);
    if(groups.length>1200)return [];
  }
  return groups;
}
const middle=(b:Box)=>({x:(b.x+b.u)/2,y:(b.y+b.v)/2});
const span=(b:Box)=>Math.max(b.u-b.x,b.v-b.y);
function deviceLabel(b:Box,label:string,unit:number){
  const w=b.u-b.x,h=b.v-b.y,size=span(b),small=Math.min(w,h);
  if(size<unit*.002||size>unit*.11||small<unit*.001||b.lines+b.arcs<3)return;
  if(label==='Diffuseur CVC'){
    if(small>=size*.04&&b.lines>=4&&size>unit*.005)return label;
    return;
  }
  if(small<size*.28)return;
  if(label==='Appareil sanitaire'){
    if(b.arcs>=4&&b.lines>=3&&size>unit*.005&&size<unit*.055)return label;
    return;
  }
  if(label==='Sprinkler'||label==='Alarme incendie'||label==='Détecteur de fumée'){
    if(small>=size*.68&&size<unit*.03&&b.arcs>=(label==='Sprinkler'?6:4))return label;
    return;
  }
  if(label==='Luminaire'){
    if(size>unit*.045){
      // Three curved blades extend around a central hub in this symbol.
      if(small>=size*.88&&b.arcs>=15&&b.lines>=3&&b.lines<=12)return 'Ventilateur de plafond';
      return;
    }
    if(small<size*.5||size<unit*.005)return;
    if(b.lines>80)return 'Équipement de plafond';
  }
  return label;
}

// A general arrangement and an enlarged sanitary detail can share the
// same sheet. Suppress duplicate markers only for a complete matched
// constellation of several differently sized fixtures on the same layer.
function smallerCopies(boxes:Box[],unit:number){
  const skip=new Set<Box>();
  if(boxes.length<10||boxes.length>64)return skip;
  for(const a of boxes)for(const b of boxes){
    const scale=span(b)/span(a);
    if(!(scale>1.3&&scale<4)||skip.has(a))continue;
    const c=middle(a),d=middle(b);
    if(Math.hypot(d.x-c.x,d.y-c.y)<unit*.2)continue;
    const sources:Box[]=[],targets=new Set<Box>();
    for(const s of boxes){
      const p=middle(s);
      const x=d.x+(p.x-c.x)*scale,y=d.y+(p.y-c.y)*scale;
      const t=boxes.find(t=>{
        if(s===t||targets.has(t))return false;
        const q=middle(t);
        return Math.hypot(q.x-x,q.y-y)<unit*.002&&
          Math.abs((t.u-t.x)/(s.u-s.x)-scale)<scale*.09&&Math.abs((t.v-t.y)/(s.v-s.y)-scale)<scale*.09;
      });
      if(t){sources.push(s);targets.add(t);}
    }
    const sizes=sources.map(span);
    if(sources.length>=5&&sources.length*2===boxes.length&&!sources.some(s=>targets.has(s))&&
      Math.max(...sizes)>Math.min(...sizes)*1.3)for(const s of sources)skip.add(s);
  }
  return skip;
}

type Line=[number,number,string];
// Learn the key from the numbered legend on this page. CAD categories can
// include the controls and access hatches of the equipment they serve.
function legendHints(lines:Line[],view:View){
  const codes=lines.filter(t=>/^\d{1,4}$/.test(t[2]));
  const keys=new Map<string,Set<string>>(),legendCodes=new Set<Line>();
  const entries=[
    ['module',/\b(MODULO DE SENSORES|SENSOR MODULE|MODULE DE CAPTEURS)\b/],
    ['panel',/\b(PANEL DE ACCESO|ACCESS PANEL|TRAPPE DE VISITE)\b/],
    ['occupancy',/\b(SENSOR DE OCUPACION|OCCUPANCY SENSOR|CAPTEUR DE PRESENCE)\b/],
    ['pendant',/\b(LUMINARIA COLGANTE|PENDANT LIGHT|LUMINAIRE SUSPENDU)\b/],
    ['alarm',/\b(DETECTOR DE HUMO|SMOKE DETECTOR|DETECTEUR DE FUMEE)\b.*\b(ALARMA|ALARM|ALARME)\b/],
    ['return',/\b(REJILLA DE RETORNO|RETURN AIR GRILLE|GRILLE DE REPRISE)\b/],
  ] as const;
  for(const [x,y,text] of lines){
    const value=text.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
    const entry=entries.find(([,pattern])=>pattern.test(value));
    if(!entry)continue;
    const left=codes.filter(([u,v])=>x>u&&x-u<16&&Math.abs(v-y)<.15);
    if(left.length!==1)continue;
    const key=entry[0],set=keys.get(key)??new Set<string>();
    set.add(left[0][2]);keys.set(key,set);legendCodes.add(left[0]);
  }
  function nearby(key:string,p:Point,limit:number){
    const refs=keys.get(key);
    return refs?.size===1&&codes.some(([x,y,value])=>refs.has(value)&&
      Math.hypot((p.x-x)*view.width,(p.y-y)*view.height)<limit*Math.max(view.width,view.height));
  }
  const key=keys.get('module');
  const modules=key?.size===1?codes.filter(t=>!legendCodes.has(t)&&key.has(t[2])).map(([x,y])=>({x:x*view.width/100,y:y*view.height/100})):[];
  const refine=(label:string,b:Box,p:Point)=>{
    if(label==='Équipement CVC'&&b.up>=3&&b.down>=3&&!b.arcs&&keys.has('panel'))
      return 'Trappe de visite';
    if(label==='Luminaire'&&b.lines===0&&b.arcs===4&&nearby('occupancy',p,2.5))
      return 'Capteur de présence';
    if((label==='Luminaire'||label==='Équipement de plafond')&&b.lines>=20&&b.arcs>=8&&
       Math.min(b.u-b.x,b.v-b.y)>.9*span(b)&&keys.has('pendant'))return 'Luminaire suspendu';
    if(label==='Alarme incendie'&&nearby('alarm',p,6))return 'Détecteur de fumée ou alarme incendie';
    if(label==='Diffuseur CVC'&&nearby('return',p,5))return 'Grille de reprise CVC';
    return label;
  };
  return {refine,modules};
}

const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);
// Generic linework and fire layers also carry small empty circles. Accept
// a sensor module only when its own numbered leader points at the circle.
function moduleLinks(notes:Point[],unit:number){
  const leaders:{tail:Point;tip:Point}[]=[],heads:Point[][]=[];
  const within=(a:Point,b:Point)=>distance(a,b)<unit*.0005;
  function collect(path:ArrayLike<number>,point:(path:ArrayLike<number>,i:number)=>Point,valid:(p:Point)=>boolean){
    if(path[0]!==0||![6,9,12].includes(path.length)||heads.length+leaders.length>=1000)return;
    const points=[point(path,1)];
    for(let i=3;i<path.length;i+=3){
      if(path[i]!==1)return;
      points.push(point(path,i+1));
    }
    if(!points.every(valid))return;
    if(points.length===4){
      const [a,b,c,end]=points;
      const area=Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x));
      if(within(a,end)&&Math.max(distance(a,b),distance(a,c),distance(b,c))<unit*.012&&
        area>unit*unit*.000001)heads.push([a,b,c]);
    }else leaders.push({tail:points[0],tip:points[points.length-1]});
  }
  function matches(boxes:Box[]){
    const out=new Set<Box>();
    if(boxes.length>1000)return out;
    for(const n of notes){
      const links=leaders.flatMap(({tail,tip})=>[tail,tip].flatMap((p,i)=>{
        const d=distance(n,p)/unit;
        return d>.006&&d<.016?[i?tail:tip]:[];
      }));
      if(links.length!==1)continue;
      const tip=links[0];
      if(!heads.some(h=>h.some(q=>within(q,tip))))continue;
      const candidates=boxes.filter(b=>distance(middle(b),tip)<span(b)*.7);
      if(candidates.length===1)out.add(candidates[0]);
    }
    return out;
  }
  return {collect,matches};
}

export function technicalLayerData(view:View,ops?:Operators,layerNames?:Names,sheet?:Raster,lines:Line[]=[],keyMap?:SheetKey){
  const equipment:Device[]=[],strokes:Stroke[]=[];
  const strips:(Stroke&{width:number})[]=[],ducts:Stroke[]=[];
  const pct=(p:Point)=>({x:Math.round(p.x*100000/view.width)/1000,y:Math.round(p.y*100000/view.height)/1000});
  const contacts=technicalContacts(view,pct,sheet);
  const result={equipment,strokes,junctions:contacts.junctions,ports:contacts.ports};
  const {width,height}=view,unit=Math.min(width,height);
  if(!ops||!layerNames||!(unit>0)||!Number.isFinite(width+height))return result;
  const layers=new Map<string,Group>();
  const headings=lines.map(r=>keyText(r[2]));
  const firePlan=headings.some(t=>/\b(?:FIRE PROTECTION|SPRINKLER PIPING|PROTECTION INCENDIE|EXTINCION DE INCENDIOS)\b/.test(t))&&
    headings.some(t=>/^(?:FP|SP|PCI) ?\d{1,4}[A-Z]?$/.test(t)||/\b(?:FIRE PROTECTION PLAN|SPRINKLER PLAN|PLAN SPRINKLER)\b/.test(t));
  const sprinkler=headings.some(t=>/\b(?:SPRINKLER|SPRINKLERS)\b/.test(t))&&
    headings.some(t=>/\bPLAN\b/.test(t))&&headings.some(t=>/^SP \d+(?:\.\d+)?$/.test(t));
  const names=new Set(Object.values(layerNames).map(n=>typeof n==='string'?keyText(n.replace(/_/g,' ')):''));
  const coordinated=sprinkler&&names.has('SP HEAD')&&(names.has('SP PIPE')||names.has('SP PIPE E'));
  const hasKey=headings.some(t=>/\b(?:SYMBOLS?|SCHEDULES?|LEGEND|LEGENDE|LEYENDA|SYMBOLES?|ABBREVIATIONS)\b/.test(t));
  const mixed=sprinklerPipeLayers(Object.values(layerNames).filter(n=>typeof n==='string'&&n.length<=512));
  for(const [id,name]of Object.entries(layerNames)){
    // Some CAD exports include new pipe runs in the head layer and
    // existing runs in a separate layer. Ignore screened backgrounds.
    const paired=coordinated&&typeof name==='string'&&/^SP (?:HEAD|PIPE(?: E)?)$/.test(keyText(name.replace(/_/g,' ')));
    const spec=paired?{id,label:'Réseau incendie',network:true,foreground:true,checkKey:true}:mixed.has(name)?{id,network:true,label:'Réseau incendie',mixed:true}:service(id,name,keyMap,firePlan);
    if(spec)layers.set(id,{spec,boxes:[]});
  }
  const {fnArray,argsArray}=ops;
  if(fnArray.length>1200000||(!layers.size&&!Object.values(layerNames).includes('A-TTLB-BORD')))return result;
  const {refine,modules}=legendHints(lines,view);
  const links=modules.length&&modules.length<=100?moduleLinks(modules,unit):undefined;
  const symbols:Box[]=[];
  if(links)for(const [id,name]of Object.entries(layerNames)){
    if(name==='A-TTLB-BORD'||name==='Lines'){
      layers.set(id,{spec:{id,label:name,network:false},boxes:[]});
    }
  }
  if(!layers.size)return result;
  let clip=[0,0,width,height];
  const valid=(p:Point)=>p.x>clip[0]&&p.y>clip[1]&&p.x<clip[2]&&p.y<clip[3];
  function intersect(rect:ArrayLike<number>){
    const p=point(rect,0),q=point(rect,2);
    clip=[Math.max(clip[0],Math.min(p.x,q.x)),Math.max(clip[1],Math.min(p.y,q.y)),
      Math.min(clip[2],Math.max(p.x,q.x)),Math.min(clip[3],Math.max(p.y,q.y))];
  }
  // Cropped viewports or white overlays can hide valid-looking PDF paths.
  function visible(b:Box){
    if(!sheet||sheet.width*sheet.height!==sheet.pixels.length)return true;
    const dx=sheet.width/width,dy=sheet.height/height;
    let hits=0;
    for(let y=Math.floor(b.y*dy);y<b.v*dy;y++)for(let x=Math.floor(b.x*dx);x<b.u*dx;x++){
      const pixel=sheet.pixels[y*sheet.width+x];
      if(pixel>>>24&&((pixel&255)+(pixel>>>8&255)+(pixel>>>16&255))<3*197&&++hits>=3)return true;
    }
    return false;
  }
  const stack:State[]=[];
  type Content=Group|undefined|null;
  const marks:Content[]=[];
  let dark=true;
  let layer:Content,m=view.transform,ink=true,opaque=true,fill=true,alpha=1,budget=150000;
  function point(path:ArrayLike<number>,i:number){
    const x=path[i],y=path[i+1];
    return {x:m[0]*x+m[2]*y+m[4],y:m[1]*x+m[3]*y+m[5]};
  }
  function parse(path:ArrayLike<number>,group:Group,solid:boolean){
    const {spec,boxes}=group;
    if(spec.foreground){
      if(path.length%3||path.length>6000||path[0]!==0)return;
      for(let j=3;j<path.length;j+=3)if(path[j]!==0&&path[j]!==1)return;
    }
    if(spec.mixed&&path.length>15)return;
    if(spec.label==='A-TTLB-BORD'){
      links?.collect(path,point,valid);
      return;
    }
    if(spec.label==='Lines'&&(path.length!==31||path[3]!==2))return;
    const shape=spec.network?undefined:outline(path,point);
    let a:Point|undefined,b:Box|undefined;
    function save(){
      if(!b||spec.network||!valid(b)||!valid({x:b.u,y:b.v})||span(b)>=unit*.115)return;
      if(solid&&shape==='circle'&&span(b)<=unit*.012)return;
      if(links&&symbols.length<=1000&&(spec.label==='Lines'||spec.label==='Sprinkler')&&b.lines===0&&b.arcs===4&&
          span(b)>unit*.004&&span(b)<unit*.013&&Math.abs((b.u-b.x)-(b.v-b.y))<span(b)*.03)symbols.push({...b});
      if(shape){
        b.outline=shape;
        if(shape==='rectangle'&&b.lines===3)b.lines=4;
      }
      if(spec.label!=='Lines'&&boxes.length<10000)boxes.push(b);
    }
    for(let i=0;i<path.length;){
      const op=path[i++];
      if(op===4)continue;
      if(op===0){
        save();
        a=point(path,i);i+=2;
        b={x:a.x,u:a.x,y:a.y,v:a.y,lines:0,arcs:0,up:0,down:0};
        continue;
      }
      if(!a||!b||!(op===1||op===2||op===3))return;
      const count=op===1?1:op===2?3:2;
      if(i+count*2>path.length)return;
      if(op===1)b.lines++;else b.arcs++;
      for(let j=0;j<count;j++){
        const p=point(path,i);i+=2;
        b.x=Math.min(b.x,p.x);b.u=Math.max(b.u,p.x);b.y=Math.min(b.y,p.y);b.v=Math.max(b.v,p.y);
        if(!spec.network&&op===1){
          const dx=p.x-a.x,dy=p.y-a.y;
          if(Math.min(Math.abs(dx),Math.abs(dy))>.45*Math.max(Math.abs(dx),Math.abs(dy))){
            if(dx*dy>0)b.up++;else b.down++;
          }
        }
        if(spec.network&&op===1&&valid(a)&&valid(p)&&strokes.length<6000&&
          Math.hypot(a.x-p.x,a.y-p.y)>unit*.0004&&(!spec.mixed||redPipe(a,p,width,height,sheet))){
          strokes.push({a:pct(a),b:pct(p),label:spec.label,layer:spec.id,...(spec.pairedOnly?{pairedOnly:true}:{})});
        }
        a=p;
      }
    }
    save();
  }
  for(let i=0;i<fnArray.length;i++){
    const op=fnArray[i],args=argsArray[i];
    if(op===69||op===70){
      if(marks.length>=128)return {equipment:[],strokes:[],ports:[],junctions:[]};
      marks.push(layer);
      if(op===70&&args?.[0]==='OC'&&layer!==null){
        const oc=args[1] as {type?:string;id?:string}|undefined;
        const id=oc?.type==='OCG'?oc.id:undefined;
        // A missing ID represents a hidden or unresolved optional group.
        layer=id&&Object.prototype.hasOwnProperty.call(layerNames,id)?layers.get(id):null;
      }
    }else if(op===71)layer=marks.pop();
    else if(op===10||op===74||op===76){
      if(stack.length>=256)return {equipment:[],strokes:[],ports:[],junctions:[]};
      stack.push({m,ink,opaque,fill,alpha,clip,dark});
      if(op===74){
        if(args?.[0])m=compose(m,args[0]as number[]);
        if(args?.[1])intersect(args[1]as number[]);
      }
    }else if(op===11||op===75||op===77){
      const prev=stack.pop();
      if(prev)({m,ink,opaque,fill,alpha,clip,dark}=prev);
    }else if(op===12)m=compose(m,args as number[]);
    else if((op===29||op===30)&&fnArray[i+1]===91){
      const bounds=argsArray[i+1]?.[2] as number[]|undefined;
      if(bounds?.length===4)intersect(bounds);
    }else if(op===58){
      ink=args[0]!=='#ffffff';
      const rgb=String(args[0]);
      dark=/^#[0-9a-f]{6}$/i.test(rgb)&&[1,3,5].some(i=>parseInt(rgb.slice(i,i+2),16)<120);
    }
    else if(op===59){
      const color=String(args[0]);
      const rgb=Number.parseInt(color.slice(1),16);
      fill=/^#[0-9a-f]{6}$/i.test(color)&&((rgb&255)+(rgb>>>8&255)+(rgb>>>16&255))<660;
    }else if(op===92)ink=false;
    else if(op===93)fill=false;
    else if(op===9&&Array.isArray(args[0])){
      for(const [key,value]of args[0]as [string,number][]){
        if(key==='CA')opaque=value>0;
        if(key==='ca')alpha=value;
      }
    }else if(layer&&op===91){
      const [paint,paths]=args as [number,ArrayLike<number>[]];
      if(!(paint>=20&&paint<28)||!Array.isArray(paths))continue;
      // Fill-only and fill+stroke disks have no network edges. Composite
      // paths can have holes and must not imply a junction.
      if(layer.spec.foreground&&(!dark||paint>21))continue;
      if(layer.spec.mixed&&paint>=22)continue;
      if(layer.spec.network&&paint>=22){
        if(paths.length===1&&paths[0]?.length&&fill&&alpha>=.95&&
          ['Gaine de ventilation','Réseau incendie','Eau sanitaire','Eau froide','Eau chaude','Bouclage ECS','Évacuation sanitaire'].includes(layer.spec.label)){
          const axes=stripAxes(paths[0],point,valid,unit);
          if(axes.length){
            if((budget-=paths[0].length)<0)return {equipment:[],strokes:[],ports:[],junctions:[]};
            for(const axis of axes){
              if(strips.length>=6000)break;
              // Thin glyphs and short transverse end bars share the
              // duct layer on some symbol libraries.
              if(layer.spec.label==='Gaine de ventilation'&&(axis.width<unit*.00085||
                distance(axis.a,axis.b)<Math.max(axis.width*6,unit*.012)))continue;
              strips.push({...axis,layer:layer.spec.id,label:layer.spec.label});
            }
            continue;
          }
        }
        if(paths.length===1&&paths[0]?.length&&alpha>0)
          contacts.dot(paths[0],point,layer.spec,fill&&alpha>=.95,valid);
        // A two-point cable may be painted with a fill and a stroke together.
        if(paint<24||paths.length!==1||paths[0]?.length!==6)continue;
      }
      if(!ink||!opaque||paint===22||paint===23)continue;
      for(const path of paths){
        if(!path?.length)continue;
        if((budget-=path.length)<0)return {equipment:[],strokes:[],ports:[],junctions:[]};
        if(layer.spec.label==='Gaine de ventilation'){
          const axis=ductOutline(path,point,valid,unit);
          if(axis){
            if(ducts.length<6000)ducts.push({a:pct(axis.a),b:pct(axis.b),label:layer.spec.label,layer:layer.spec.id,duct:true});
            continue;
          }
        }
        if(layer.spec.network&&compactLoop(path,point,unit))continue;
        parse(path,layer,paint>=24&&fill&&alpha>=.95);
      }
    }
  }
  for(const {spec,boxes}of layers.values()){
    const pad=unit*(spec.label==='Diffuseur CVC'?.0022:.0003);
    const candidates=cluster(boxes,pad).filter(b=>deviceLabel(b,spec.label,unit)&&visible(b));
    const duplicates=spec.label==='Appareil sanitaire'?smallerCopies(candidates,unit):undefined;
    for(const b of candidates){
      if(duplicates?.has(b))continue;
      const anchor=pct(middle(b));
      const label=refine(deviceLabel(b,spec.label,unit)!,b,anchor);
      if(anchor.x<1||anchor.y<1||anchor.x>99||anchor.y>99||equipment.length>=500)continue;
      if(!equipment.some(t=>t.label===label&&Math.hypot(t.x-anchor.x,t.y-anchor.y)<.06)){
        const device:Device={...anchor,kind:'equipment',label};
        equipment.push(device);
        contacts.device(device,b,spec);
      }
    }
  }
  if(links)for(const box of links.matches(symbols)){
    const p=pct(middle(box));
    if(p.x<=1||p.y<=1||p.x>=99||p.y>=99||!visible(box)||equipment.length>=500)continue;
    if(!equipment.some(o=>distance(p,o)<.15))equipment.push({...p,label:'Module de capteurs',kind:'equipment'});
  }
  if(strips.length){
    const retained=strokes.filter(s=>!isDuctCap(s,strips,width,height));
    strokes.length=0;
    for(const s of retained)strokes.push(s);
    alignCaps(strips,unit);
  }
  for(const {a,b,label,layer} of strips){
    if(strokes.length>=6000)break;
    strokes.push({a:pct(a),b:pct(b),label,layer,strip:true});
  }
  for(const s of ducts)if(strokes.length<6000)strokes.push(s);
  if(hasKey){
    const checked=new Map<string,Stroke[]>();
    for(const s of strokes){
      if(!layers.get(s.layer)?.spec.checkKey)continue;
      if(!checked.has(s.layer))checked.set(s.layer,[]);
      checked.get(s.layer)!.push(s);
    }
    const reject=new Set<Stroke>();
    for(const rows of checked.values()){
      const boxes=symbolTable(rows);
      const sample=(p:Point)=>boxes.some(b=>p.x>=b.x&&p.x<=b.u&&p.y>=b.y&&p.y<=b.v);
      // If a schedule-only page gives no separable key, abstain.
      const uncertain=!boxes.length&&headings.some(t=>/^(SYMBOLS?|LEGEND|LEGENDE|LEYENDA|SCHEDULES?)\b/.test(t));
      for(const line of rows)if(uncertain||sample(line.a)&&sample(line.b))reject.add(line);
    }
    if(reject.size){
      const keep=strokes.filter(s=>!reject.has(s));
      strokes.length=0;
      for(const s of keep)strokes.push(s);
    }
  }
  contacts.resolve(strokes);
  return result;
}

export function technicalLayers(view:View,ops?:Operators,layerNames?:Names,sheet?:Raster,lines:Line[]=[]){
  return technicalLayerData(view,ops,layerNames,sheet,lines).equipment;
}
export function technicalStrokes(view:View,ops?:Operators,layerNames?:Names,sheet?:Raster,lines:Line[]=[]){
  return technicalLayerData(view,ops,layerNames,sheet,lines).strokes;
}
