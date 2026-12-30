import type { PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';

type Sheet = Pick<PlanAnalysis,'width'|'height'|'lines'|'partial'>;
const positive = (n: unknown): n is number => typeof n==='number' && Number.isFinite(n) && n>0;

// Denominator of a reduction ratio. Do not treat arbitrary dimension text,
// the time in a print stamp, or an architectural foot/inch scale as a ratio.
export function parseScale(value:unknown):number|undefined {
  if(typeof value==='string' && value.length<=32){
    const match=/^(?:1\s*[:/]\s*)?([1-9]\d{0,4}(?:[.,]\d{1,3})?)$/.exec(value.trim());
    if(!match)return;
    value=Number(match[1].replace(',','.'));
  }
  if(positive(value)&&value>=1&&value<=10000)return value;
}

function normalize(text:string){
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase().replace(/\s+/g,' ')
    .replace(/[−–]/g,'-').replace(/(^|[^A-Z])(MILLI|MILI|CENTI)?M(?:ETRES?|ETROS?|ETERS?)\b/g,
      (_,before,prefix)=>before+(prefix==='CENTI'?'CM':prefix?'MM':'M')).replace(/M\.$/,'M');
}

// Accept architectural notation such as 2m75 and grouped millimetres.
// Conversion is done once. A negative elevation can never enter this path.
function metric(s:string){
  const compound=/^(\d{1,2}) *M *(\d{2,3})$/.exec(s);
  if(compound)return Number(compound[1]+'.'+compound[2]);
  const amount=/^(\d{1,6}(?:[.,]\d{1,6})?|\d{1,3} \d{3}(?= *MM$)) *(MM|CM|M)?$/.exec(s);
  if(!amount)return;
  const fraction=amount[1].split(/[.,]/)[1]?.length??0;
  if(fraction>(amount[2]==='MM'?3:amount[2]==='CM'?4:6))return;
  const n=Number(amount[1].replace(' ','').replace(',','.'));
  // Keep equivalent m, cm and mm notes identical at micrometre precision.
  const meters=n/(amount[2]==='MM'?1000:amount[2]==='CM'?100:1);
  return Math.round(meters*1e6)/1e6;
}

export function parseCeilingMeters(value:unknown):number|undefined {
  if(typeof value==='string' && value.length<=32)value=metric(normalize(value));
  if(positive(value)&&value>=.5&&value<=100)return value;
}

export const defaultCeiling=2.7;

// Input is the displayed vector PDF viewport at scale 1, in PDF points.
// The result spans the entire page including margins, never the building.
export function metersAtScale(widthPoints: number, denominator: unknown):number|undefined {
  const scale=parseScale(denominator);
  if(!positive(widthPoints)||!scale)return;
  const meters=widthPoints/72*scale*25.4/1000;
  if(positive(meters))return meters;
}

// prepareVolumes uses metres only when every level has a calibration.
// With mixed levels, the width of each page is 100 scene units.
export function heightUnits(ceilingMeters:unknown,metersPerWidth:number|undefined,calibrated:boolean):number|undefined {
  const height=parseCeilingMeters(ceilingMeters);
  if(!height||!positive(metersPerWidth))return;
  const units=calibrated?height:100*height/metersPerWidth;
  if(positive(units))return units;
}

// A scale must be printed beside a plan caption. A title-block value can
// corroborate that caption or veto it, but cannot calibrate a view by itself.
// Missing or conflicting scale labels require manual confirmation.
export function printedScale(sheet:Sheet|undefined):number|undefined {
  if(!sheet||sheet.partial||!positive(sheet.width)||!positive(sheet.height)||
     !Array.isArray(sheet.lines)||sheet.lines.length>3500)return;
  const ratios:{x:number;y:number;n:number}[]=[];
  const labels:{x:number;y:number;n?:number}[]=[];
  const captions:{x:number;y:number}[]=[];
  const values=new Set<number>();
  for(const row of sheet.lines){
    if(!Array.isArray(row))return;
    const [x,y,text]=row;
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100||
        typeof text!=='string'||text.length>360)return;
    const s=text.trim().toUpperCase();
    if(/^(?:NOT TO SCALE|N\.?T\.?S\.?|SIN ESCALA|SANS [ÉE]CHELLE|HORS [ÉE]CHELLE)$/.test(s))return;
    if(/^(?:PLANTA|PLANO|PLAN|(?:[A-Z]+ )?FLOOR PLAN)\b/.test(s))captions.push({x,y});
    const label=/^(?:ÉCHELLE|ECHELLE|ESCALA|SCALE)\b\s*:?\s*(.*)$/.exec(s);
    if(label&&!label[1]){
      labels.push({x,y});
      continue;
    }
    const ratio=label?label[1]:s;
    if(!/^1\s*[:/]\s*\d/.test(ratio)){
      if(label)return;
      // An inset may put the ratio at the end of its title, without a
      // second scale label. It can disqualify an otherwise plausible scale.
      const inset=/\s(1\s*[:/]\s*\d+(?:[.,]\d+)?)$/.exec(s);
      if(inset){
        const n=parseScale(inset[1]);
        if(!n)return;
        values.add(n);
      }
      continue;
    }
    const n=parseScale(ratio);
    if(!n)return;
    values.add(n);
    if(label)labels.push({x,y,n});
    else ratios.push({x,y,n});
  }
  if(values.size!==1||!labels.length||labels.length>32)return;
  let found=false;
  for(const label of labels){
    const {x,y}=label;
    if(!label.n && ratios.filter(r=>r.x>x&&r.x-x<=6&&Math.abs(r.y-y)<=.3).length!==1)return;
    // Keep marginal legends and revision tables from serving as anchors.
    if(x<80&&y<88&&captions.some(c=>Math.abs(c.x-x)<=20&&c.y<y&&y-c.y<=3))found=true;
  }
  if(found)return [...values][0];
}

type Dimension='ceiling'|'pitch'|'datum';
type Warning='local'|'ambiguous'|'conflict'|'partial'|'incompatible';
export type VerticalMeasures={
  ceilingMeters?:number;
  floorToFloorMeters?:number;
  finishedFloorMeters?:number;
  heightWarnings?:Partial<Record<Dimension,Warning>>;
};
type Row={x:number;y:number;text:string};
const datum=/^(?:N\.? ?P\.? ?T\.?|F\.? ?F\.? ?L\.?|NIVEAU (?:DU )?SOL FINI|FINISHED FLOOR LEVEL|NIVEL (?:DE )?PISO TERMINADO)(?= |[:=+±-]|$)/;
const label=/^(?:(GENERAL|TYPICAL|STANDARD) )?(H\.? ?S\.? ?P\.?|HAUTEUR (?:LIBRE )?SOUS PLAFOND|ALTURA LIBRE(?: DE PISO A TECHO)?|(?:CLEAR )?CEILING HEIGHT|CLEAR HEIGHT|HAUTEUR (?:DE )?SOL(?: FINI)? A SOL(?: FINI)?|ALTURA (?:DE )?PISO A PISO|FLOOR[ -]TO[ -]FLOOR HEIGHT)(?: (GENERALE?|TYPE|TIPICA|TIPO|TYPICAL))?(?= |[:=]|$)/;
const unit=/^(?:M|CM|MM)$/;
const marked=(s:string)=>/[.,]|M/.test(s);

// PDF exporters can place the label, value and unit in separate objects.
// Only join a single short chain on the same baseline. Neither the order
// of the stream nor the nearest number on another row is evidence.
function complete(row:Row,tail:string,rows:Row[]){
  const neighbours=rows.filter(p=>p.x>row.x&&p.x-row.x<=6&&Math.abs(p.y-row.y)<=.18)
    .sort((a,b)=>a.x-b.x);
  let current=tail,previous=row.x;
  for(const p of neighbours){
    if(current&&unit.test(p.text)){
      if(/M/.test(current)||p.x-previous>(previous===row.x?5:1.8))return '';
      current+=' '+p.text;
      previous=p.x;
      continue;
    }
    if(current&&current!=='+'&&current!=='-'&&current!=='±'){
      if(/^[+±-]? *\d/.test(p.text)||/^(?:MAX|MIN|VARIABLE|TO|A|FT|CM|MM|M)\b|^[±+\-⁄/′'″"]/.test(p.text))return '';
      break;
    }
    if(!/^[:=+±-]$|^[+±-]? *\d/.test(p.text))break;
    if(p.x-previous>5.5)return '';
    if(!/^[:=]$/.test(p.text))current+=p.text;
    previous=p.x;
  }
  return current;
}

// A datum, a clear ceiling and a floor pitch are independent observations.
// Local notes can veto a general value but may never establish one. Never
// retain the source text, room names or coordinates in the view metadata.
export function printedHeights(sheet:Sheet|undefined,diagnostics=false):VerticalMeasures {
  const incomplete=():VerticalMeasures=>diagnostics?{heightWarnings:{ceiling:'partial'}}:{};
  if(!sheet||sheet.partial||!positive(sheet.width)||!positive(sheet.height)||
     !Array.isArray(sheet.lines)||sheet.lines.length>3500)return incomplete();
  const rows:Row[]=[];
  for(const row of sheet.lines){
    if(!Array.isArray(row))return incomplete();
    const [x,y,text]=row;
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100||
       typeof text!=='string'||text.length>360)return incomplete();
    rows.push({x,y,text:normalize(text)});
  }
  const measures={ceiling:new Set<number>(),pitch:new Set<number>(),datum:new Set<number>()};
  const general={ceiling:false,pitch:false,datum:true};
  let joins=0;
  for(const row of rows){
    const floor=datum.exec(row.text);
    const note=floor??label.exec(row.text);
    if(!note){
      // A room prefix can hide a contrary instruction, e.g. "Bath — HSP".
      if(/\b(?:H\.? ?S\.? ?P\.?|HAUTEUR SOUS PLAFOND|CEILING HEIGHT|ALTURA LIBRE)\b/.test(row.text))
        measures.ceiling.add(NaN);
      continue;
    }
    const kind:Dimension=floor?'datum':/SOL(?: FINI)? A SOL|PISO A PISO|FLOOR/.test(note[2])?'pitch':'ceiling';
    const tail=row.text.slice(note[0].length).replace(/^ *[:=]? */,'');
    // Bound the cost of joining fragments on crowded plans.
    const fragments=!tail||/^[+±-]$|^[+±-]? *\d[\d., CM]*$/.test(tail);
    if(fragments&&++joins>96)return incomplete();
    const joined=fragments?complete(row,tail,rows):tail;
    const sign=joined[0];
    const raw=floor?joined.replace(/^[+±-] */, ''):joined;
    const value=marked(raw)?metric(raw):undefined;
    if(floor){
      const valid=value!==undefined&&value<=10000&&(sign!=='±'||value===0);
      measures.datum.add(valid?(sign==='-'?-value:value):NaN);
    }else{
      general[kind]||=!!(note[1]||note[3]);
      measures[kind].add(value&&value>=1.8&&value<=12?value:NaN);
    }
  }
  const result:VerticalMeasures={},warnings:NonNullable<VerticalMeasures['heightWarnings']>={};
  for(const kind of ['ceiling','pitch','datum'] as const){
    const values=measures[kind];
    if(!values.size)continue;
    const [n]=values;
    if(values.has(NaN))warnings[kind]='ambiguous';
    else if(values.size>1)warnings[kind]='conflict';
    else if(!general[kind])warnings[kind]='local';
    else if(kind==='ceiling')result.ceilingMeters=n;
    else if(kind==='pitch')result.floorToFloorMeters=n;
    else result.finishedFloorMeters=n;
  }
  // A local clearance higher than a supposedly general pitch is also a
  // conflict. Do not retain the general value when the other is local.
  const {ceilingMeters, floorToFloorMeters}=result;
  if((floorToFloorMeters&&[...measures.ceiling].some(c=>c>floorToFloorMeters))||
     (ceilingMeters&&[...measures.pitch].some(p=>p<ceilingMeters))){
    delete result.ceilingMeters;
    delete result.floorToFloorMeters;
    warnings.pitch='incompatible';
  }
  if(diagnostics&&Object.keys(warnings).length)result.heightWarnings=warnings;
  return result;
}

export type HeightChoice={ceilingMeters?:number;floorToFloorMeters?:number;scale?:number};
export type HeightError='ceiling'|'pitch'|'order'|'scale';

// Validate the entire edit before committing it to this temporary view.
// Never reinterpret an absolute floor datum or a room number as a height.
export function heightChoice(level:VerticalMeasures&{metersPerWidth?:number},height:string,pitch:string,scale:string):HeightChoice|HeightError{
  const c=height.trim()?parseCeilingMeters(height):level.ceilingMeters;
  const p=parseCeilingMeters(pitch),s=parseScale(scale);
  if(!positive(level.metersPerWidth)&&!s)return 'scale';
  if(height.trim()&&!c)return 'ceiling';
  if(pitch.trim()&&!p)return 'pitch';
  if(p&&p<(c??defaultCeiling))return 'order';
  return {ceilingMeters:c===level.ceilingMeters?undefined:c,floorToFloorMeters:p,
    scale:positive(level.metersPerWidth)?undefined:s};
}
