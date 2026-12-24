import {airSelection} from './plan-service-description';
import {printedService,sheetKey} from './plan-pipe-key';
import {fold} from '../retrieval';

type Tag={x:number;y:number;u:number;v:number;w:number;h:number;text:string};
const plain=(text:string)=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
  .replace(/[⌀∅]/g,'Ø').replace(/×/g,'X');
const heading=/^(?:LEGENDE|LEGEND|LEYENDA|SYMBOLES|SYMBOLS|SIMBOLOGIA|SCHEDULE|LISTE DES EQUIPEMENTS|NOTES?|NOTAS?)(?:\b|$)/;
const tag=/^(?:POMPE|BOMBA|PUMP|CIRCULATEUR|BOILER|CHILLER|DAMPER|VALVE|VANNE|VALVULA|PRV|FCV|VAV|FAN COIL|CHWP|HWP|VEX|ECLAIRAGE|LUMINAIRE|LIGHT FIXTURE|PRISE|ENCHUFE|SOCKET|OUTLET|PANELBOARD|BAES|TD|TDS|UPS|ATS|MDB|DB|MCC|ELECTRICAL PANEL|TABLEAU ELECTRIQUE|TABLERO ELECTRICO|SSI|RIA|FACP|HYDRANT|EXTINCTEUR|EXTINTOR|FIRE EXTINGUISHER|SMOKE DETECTOR|DETECTEUR DE FUMEE|ROCIADOR|SPRINKLER|DIFFUSEUR|DIFUSOR|THERMOSTAT|TERMOSTATO|GRILLE|REJILLA|VMC|FIRE DAMPER|CLAPET COUPE-FEU|DETECTOR DE HUMO|CCTV|CAMERA|RJ45)[ .-]+[A-Z]?\d{1,4}[A-Z]?$/;
const pipe='(?:EFS?|ECS|ECS-R|RECS|AEP|EU|EV|EP|EUN|EUV|AFS|ACS|AF|AGUA FRIA|AGUA CALIENTE|CW|CWS|HWS|HWR|DHW|SAN|WASTE|VENT|SPR|SPRINKLER|INCENDIE|GAZ|GAS|CHWS|CHWR|REFR|REFS|CONDENSATS?)';
const size='(?:(?:DN|Ø) ?[0-9]{2,4}|[0-9]{2,4} ?(?:Ø|MM))';
const service=new RegExp('^(?:'+pipe+'[ .-]+'+size+'|'+size+'[ .-]+'+pipe+'|[0-9]{2,4} EF)$');
const electrical=/^(?:CABLE|CIRCUIT|CANALISATION|CHEMIN DE CABLES|BANDEJA DE CABLES|CABLE TRAY) (?:[A-Z]{1,6}-\d{1,4}|\d{1,4} ?[GX] ?\d{1,4}(?:[.,]\d+)?(?: ?MM[2²]?)?)$/;
const vent=/^(?:[A-Z]{1,2})\s*-\s*\d{2,4}\s*(?:Ø|X\s*\d{2,4})\s*-\s*\d{1,4}$/;
const airflow=/^\d{2,4}\s*(?:Ø|[X×]\s*\d{2,4})\s*(?:[SOER]\/?A)\b/;
const shaft=/^(?:GAINE TECHNIQUE|GAINE VERTICALE|SERVICE SHAFT|RISER|PATINILLO|DUCTO VERTICAL) [A-Z]{0,3}[- ]?\d{1,4}$/;

// A diameter glyph is often a different font object. Join only pieces
// on the same baseline with a small physical gap, never unrelated codes.
function adjacent(a:Tag,b:Tag){
  const u=b.x-a.x,v=b.y-a.y,h=Math.max(a.h,b.h);
  const gap=u*a.u+v*a.v-(a.w+b.w)/2;
  return a.u*b.u+a.v*b.v>.98 && Math.abs(v*a.u-u*a.v)<h*.35&&gap>=-h*.2&&gap<h*.6;
}

export function additionalTechnicalTags(labels:Tag[],add:(kind:'network'|'equipment',label:string,pos:Tag)=>void,key=sheetKey(labels)){
  const text=labels.map(row=>plain(row.text));
  const hvac=text.filter(t=>airflow.test(t)).length>=2;
  const panel=text.includes('ACCESS PANEL');
  const paired=['ERSA','ERSR'].every(code=>text.some(t=>t.startsWith(code+', ')));
  const headers=labels.filter((_,i)=>heading.test(text[i])).slice(0,40);
  for(let i=0;i<text.length;i++){
    const p=labels[i],s=text[i];
    if(s.length>52||key.legend.has(p))continue;
    const pipeLabel=printedService(p.text,key);
    if(pipeLabel===null)continue;
    let kind:'network'|'equipment'|undefined,label=p.text;
    if(tag.test(s)||panel&&/^AP \d{2,4}\s*X\s*\d{2,4}(?:\s*[CM]M)?$/.test(s))kind='equipment';
    else if(paired&&/^ERS[AR],\s*\d{2,4}$/.test(s))kind='network';
    else if(pipeLabel){kind='network';label=pipeLabel;}
    else if(service.test(s)||electrical.test(s)||shaft.test(s))kind='network';
    else if(hvac){
      if(vent.test(s))kind='equipment';
      else if(/^[A-Z]{1,2}\s*-\s*\d{2,4}$/.test(s)&&text[i+1]==='Ø'&&
        /^-\s*\d{1,4}$/.test(text[i+2])&&adjacent(p,labels[i+1])&&adjacent(labels[i+1],labels[i+2])){
        kind='equipment';
        label=p.text+labels[i+1].text+labels[i+2].text.replace(/\s/g,'');
      }else if(/^\d{2,4}\s*X\s*\d{2,4} ACCESS$/.test(s)&&/^PANEL(?: \(TYP\.?\))?$/.test(text[i+1])){
        const next=labels[i+1],dx=next.x-p.x,dy=next.y-p.y,gap=dy*p.u-dx*p.v;
        if(gap>p.h*.65&&gap<p.h*2.7&&Math.abs(dx*p.u+dy*p.v)<p.h*2){
          kind='equipment';label=p.text+' PANEL';
        }
      }
    }
    if(!kind)continue;
    if(headers.some(a=>Math.abs(p.x-a.x)<Math.max(a.w,12*a.h)&&p.y>=a.y-a.h&&p.y-a.y<35*a.h))continue;
    add(kind,label,p);
  }
}

type Entry={kind:string;label:string};
const contains=(line:string,key:string)=>key.length>0&&(' '+line+' ').includes(' '+key+' ');
// Preserve both dimensions as one token: 150x200 is not 1150x200.
// A written nominal bore (DN) is distinct from a measured diameter.
function canonical(text:string){
  return fold(plain(text)
    .replace(/\b([A-Z])\.([A-Z])\.([A-Z])\.?/g,'$1$2$3')
    .replace(/(?:''|″|”)/g,'"')
    .replace(/(\d{1,2})[- ](\d{1,2})\/(\d{1,2})\s*"/g,' inch$1n$2d$3 ')
    .replace(/(\d{1,2})\/(\d{1,2})\s*"/g,' inch0n$1d$2 ')
    .replace(/(\d{1,2})\s*"/g,' inch$1 ')
    .replace(/(\d)\s*(?:MM\s*)?X\s*(?=\d)/g,'$1X')
    .replace(/(\d{2,4})\s*Ø/g,' DIAM$1 ')
    .replace(/Ø\s*(\d{2,4})/g,' DIAM$1 ')
    .replace(/DN\s*(\d{2,4})/g,' DN$1 ')
    .replace(/(\d)\s*MM\b/g,'$1 ')
    .replace(/(\d)\s*CM\b/g,'$1 CM')
    .replace(/\b([SOER])\s*\/\s*A\b/g,'$1A'));
}
const aliases=[
 'gaz|gas','reseau vdi|data network|red de datos','chauffage|heating|calefaccion',
 'eau glacee|chilled water|agua helada','fluide frigorigene|refrigerant|refrigerante','air comprime|compressed air|aire comprimido',
 'sprinkler|sprinklers|rociador|rociadores','alarme incendie|alarmes incendie|fire alarm|fire alarms|alarma de incendio|alarmas de incendio',
 'luminaire|luminaires|light fixture|light fixtures|luminaria|luminarias',
 'luminaire suspendu|luminaires suspendus|pendant light|pendant lights|luminaria colgante|luminarias colgantes',
 'module de capteurs|modules de capteurs|sensor module|sensor modules|modulo de sensores|modulos de sensores',
 'capteur de presence|capteurs de presence|detecteur de presence|detecteurs de presence|occupancy sensor|occupancy sensors|sensor de ocupacion|sensores de ocupacion',
 'grille de reprise cvc|grille de reprise|grilles de reprise|return air grille|return air grilles|rejilla de retorno|rejillas de retorno',
 'ventilateur de plafond|ventilateurs de plafond|ceiling fan|ceiling fans|ventilador de techo|ventiladores de techo',
 'diffuseur cvc|diffuseur|diffuseurs|diffuser|diffusers|difusor|difusores',
 'equipement cvc|hvac equipment|equipo hvac','equipement electrique|electrical equipment|equipo electrico',
 'circuit electrique|electric circuit|electrical circuit|circuito electrico',
 'eaux pluviales|stormwater|storm drain|aguas pluviales',
 'appareil sanitaire|appareils sanitaires|plumbing fixture|plumbing fixtures|aparato sanitario|aparatos sanitarios',
 'prise electrique|electrical outlet|tomacorriente','tableau electrique|electrical panel|tablero electrico',
 'detecteur de fumee|detecteurs de fumee|smoke detector|smoke detectors|detector de humo|detectores de humo','vanne|valve|valvula',
 'gaine de ventilation|gaines de ventilation|ventilation duct|ventilation ducts|conducto de ventilacion|conductos de ventilacion',
 'eau sanitaire|domestic water|agua sanitaria',
 'bouclage ecs|retour ecs|hot water return|retorno de agua caliente|recs|hwr|dhwr',
 'eau froide|cold water|agua fria|efs|dcw|cw','eau chaude|hot water|agua caliente|ecs|dhw|hw',
 'evacuation sanitaire|sanitary drain|desague sanitario',
 'reseau incendie|reseau de sprinklers|fire protection network|sprinkler piping|red contra incendios|red de rociadores',
 'chemin de cables|cable tray|bandeja de cables',
 'access panel|access panels|trappe de visite|trappes de visite|trappe d acces|trappes d acces|panel de acceso|paneles de acceso',
].map(s=>s.split('|'));
const sizeToken=/\b(?:inch\d{1,2}(?:n\d{1,2}d\d{1,2})?|\d{2,4}x\d{2,4}|diam\d{2,4}|dn\d{2,4})\b/g;
const systemToken=/\b(?:sa|oa|ea|ra|fa|ta|efs?|ecs|ep|ev|eu|dhw|dcw|cw|hw|cws|hws|hwr|dhwr|hwc|recs|becs|chws|chwr|ersa|ersr|egd|egr|ogr|spk|sprk|ria)\b/g;
const duty=[
 ['sa',/\b(soufflage|supply air|impulsion)\b/],['ra',/\b(reprise|return air|retorno)\b/],
 ['ea',/\b(extraction|exhaust air|extraccion)\b/],['oa',/\b(air neuf|outside air|aire exterior)\b/],
] as const;

// A direct dimensional query must not fall through to a different
// duct on the same system. Preserve repeated labels for disambiguation.
export function technicalSelection<T extends Entry>(question:string,items:T[]):T[]|undefined{
  const q=canonical(question);
  const sizes=q.match(sizeToken)??[];
  const shaft=q.match(/\b(?:gaine(?: technique| verticale)?|service shaft|shaft|ducto|patinillo) (?:n |no |numero |number )?(\d{1,4})\b/);
  if(!sizes.length&&shaft&&!q.match(systemToken)){
    return items.filter(t=>(t.kind==='room'||t.kind==='network')&&
      (canonical(t.label)==='ducto '+shaft[1]||canonical(t.label)===shaft[0]));
  }
  const available=items.filter(t=>t.kind==='network'||t.kind==='equipment');
  const airItems=airSelection(q,available);
  if(airItems)return airItems;
  if(/^(?:o e d|oed|bd|bdd|fd|fcu|erv|dhu)$/.test(q)){
    const wanted=q.replace(/ /g,'');
    return available.filter(f=>f.kind==='equipment'&&fold(f.label.replace(/\./g,'')).split(' ')[0]===wanted);
  }
  const defined=available.filter(f=>f.kind==='network'&&f.label.includes(' · '));
  const localCodes=new Set(defined.map(f=>canonical(f.label.split(' · ')[0]).split(' ').find(t=>/^[a-z]{2,6}$/.test(t)))
    .filter((v):v is string=>!!v&&contains(q,v)));
  const systems=new Set([...(q.match(systemToken)??[]),...localCodes]);
  const chilled=/\b(eau glacee|chilled water|agua helada)\b/.test(q);
  const feed=chilled&&/\b(depart|aller|supply|impulsion)\b/.test(q);
  const back=chilled&&/\b(retour|return|retorno)\b/.test(q);
  const loop=/\b((?:retour|bouclage) (?:d |de |de l )?(?:ecs|eau chaude(?: sanitaire)?)|hot water return|retorno de agua caliente)\b/.test(q);
  if(loop)systems.delete('ecs');
  const cold=/\b(eau froide|cold water|agua fria)\b/.test(q);
  const hot=!loop&&/\b(eau chaude|hot water|agua caliente)\b/.test(q);
  const fire=/\b(reseau (?:d )?incendie|reseau de sprinklers|sprinkler piping|fire protection network|red contra incendios)\b/.test(q);
  const specific=chilled||loop||cold||hot||fire;
  function services(key:string){
    // When the page defines a code, classify by its meaning rather than by
    // the default meaning of the first token.
    if(chilled)return feed!==back?(feed?/\b(eau glacee depart|chws)\b/:/\b(eau glacee retour|chwr)\b/).test(key)
      :/\b(eau glacee|chws|chwr)\b/.test(key);
    if(loop)return /\b(bouclage ecs|retour ecs|hot water return|retorno de agua caliente|recs|becs|d?hwr)\b/.test(key);
    if(fire)return /\b(reseau (?:incendie|de sprinklers|sprinklers|ria)|colonne seche|fire protection network|sprinkler piping|red contra incendios|red de rociadores|spk|sprk|ria)\b/.test(key);
    if(hot||cold)return cold&&/\b(efs?|dcw|cw|eau froide|cold water|agua fria)\b/.test(key)||
      hot&&/\b(ecs|dhw|hw|eau chaude|hot water|agua caliente)\b/.test(key)&&!/\b(retour|return|bouclage)\b/.test(key);
    return true;
  }
  const matchesService=(f:Entry,key:string)=>!specific||f.kind==='network'&&
    services(f.label.includes(' · ')?canonical(f.label.split(' · ')[1]):key);
  if(!sizes.length&&!/\d/.test(q)){
    if(specific||localCodes.size||/\b(ersa|ersr|egd|egr|ogr|chws|chwr|spk|sprk|becs|hwc)\b/.test(q)){
      const selected=available.filter(f=>{
        const key=canonical(f.label);
        return f.kind==='network'&&matchesService(f,key)&&(!systems.size||[...systems].some(c=>contains(key,c)));
      });
      if(!selected.length&&(hot||cold)&&!systems.size)return;
      return selected;
    }
  }
  if(sizes.length){
    const terminal=q.match(/\b[a-z]{1,2} (?:diam\d{2,4}|\d{2,4}x\d{2,4}) \d{1,4}\b/);
    if(terminal)return available.filter(f=>f.kind==='equipment'&&canonical(f.label)===terminal[0]);
    for(const [code,re] of duty)if(re.test(q))systems.add(code);
    const matches=available.map(f=>({f,key:canonical(f.label)})).filter(({f,key})=>
      matchesService(f,key)&&sizes.some(d=>contains(key,d))&&(!systems.size||f.kind==='network'&&[...systems].some(s=>contains(key,s))));
    if(sizes.some(d=>!matches.some(t=>contains(t.key,d)))||
      [...systems].some(s=>!matches.some(t=>contains(t.key,s))))return [];
    const exact=matches.filter(t=>contains(q,t.key));
    if(/\b(ap|access panel|trappe de visite|panel de acceso)\b/.test(q))
      return matches.filter(t=>t.f.kind==='equipment'&&/\b(ap|access panel|trappe de visite|panel de acceso)\b/.test(t.key)).map(t=>t.f);
    return (exact.length&&sizes.length===1?exact:matches).map(t=>t.f);
  }
  if(/\d/.test(q))return;
  const airCodes=duty.filter(([,re])=>re.test(q)).map(([code])=>code);
  if(airCodes.length&&!/\b(grille|grilles|rejilla|rejillas|fan|ventilateur|ventilador|diffuseur|diffuser)\b/.test(q)){
    const hits=available.filter(f=>f.kind==='network'&&airCodes.some(c=>contains(canonical(f.label),c)));
    if(hits.length)return hits;
  }
  // A return loop and a feed can share words, never the same pipe.
  const terms=aliases.filter(g=>g.some(word=>contains(q,word)&&
    !aliases.some(other=>other!==g&&other.some(long=>contains(long,word)&&contains(q,long))))).flat();
  if(terms.length){
    const found=available.filter(f=>{
      const key=canonical(f.label);
      if(terms.includes('luminaire suspendu')&&key==='luminaire')return false;
      if(terms.includes('luminaire')&&key==='luminaire suspendu')return true;
      if(key==='detecteur de fumee ou alarme incendie')
        return terms.includes('detecteur de fumee')||terms.includes('alarme incendie');
      if(terms.includes('access panel')&&/^(ap |.* access panel$)/.test(key))return true;
      if(f.kind==='network'&&/\b(?:recs|hwr|dhwr|becs|ecs|dhw|hw|dcw|cw|efs)\b/.test(q))
        return terms.some(t=>key===t||contains(key,t)&&/\b(dn\d+|diam\d+|inch\w+)\b/.test(key));
      return terms.includes(key);
    });
    if(found.length)return found;
  }
}

export function matchesTechnicalLabel(feature:Entry,query:string){
  if(feature.kind!=='network'&&feature.kind!=='equipment'&&feature.kind!=='room')return false;
  return !!technicalSelection(query,[feature])?.length;
}
