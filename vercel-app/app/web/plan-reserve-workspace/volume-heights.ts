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

// A ceiling clearance is a user measurement, not a storey pitch. Limit
// unitless entries to a plausible range in metres to catch unlabelled cm/mm.
export function parseCeilingMeters(value:unknown):number|undefined {
  if(typeof value==='string' && value.length<=32){
    const match=/^(\d{1,6}(?:[.,]\d{1,3})?)\s*(mm|cm|m)?$/i.exec(value.trim());
    if(!match)return;
    const unit=match[2]?.toLowerCase();
    value=Number(match[1].replace(',','.'))/(unit==='mm'?1000:unit==='cm'?100:1);
  }
  if(positive(value)&&value>=.5&&value<=100)return value;
}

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

type VerticalMeasures={ceilingMeters?:number;floorToFloorMeters?:number;finishedFloorMeters?:number};

// Keep the datum independent of the two distances. A room-specific value
// may veto a general note, but cannot set the height of the whole storey.
export function printedHeights(sheet:Sheet|undefined):VerticalMeasures {
  if(!sheet||sheet.partial||!positive(sheet.width)||!positive(sheet.height)||
     !Array.isArray(sheet.lines)||sheet.lines.length>3500)return {};
  const ceiling=new Set<number>(),pitch=new Set<number>(),floor=new Set<number>();
  let generalCeiling=false,generalPitch=false;
  for(const row of sheet.lines){
    if(!Array.isArray(row))return {};
    const [x,y,text]=row;
    if(!Number.isFinite(x)||!Number.isFinite(y)||x<0||x>100||y<0||y>100||
       typeof text!=='string'||text.length>360)return {};
    const s=text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toUpperCase().replace(/\s+/g,' ');
    const datum=/^(?:N\.? ?P\.? ?T\.?|F\.? ?F\.? ?L\.?|NIVEAU (?:DU )?SOL FINI|FINISHED FLOOR LEVEL|NIVEL DE PISO TERMINADO)(?=\s|[:=+\-]|$)/.exec(s);
    if(datum){
      const amount=/^\s*[:=]?\s*([+\-−±]?)\s*(\d{1,4}(?:[.,]\d{1,3})?)\s*(M|CM|MM)?$/.exec(s.slice(datum[0].length));
      if(!amount||(!amount[3]&&!/[.,]/.test(amount[2]))){floor.add(NaN);continue;}
      const n=Number(amount[2].replace(',','.'))/(amount[3]==='MM'?1000:amount[3]==='CM'?100:1);
      floor.add(amount[1]==='±'&&n!==0?NaN:/[-−]/.test(amount[1])?-n:n);
      continue;
    }
    const label=/^(?:(GENERAL|TYPICAL|STANDARD) )?(H\.? ?S\.? ?P\.?|HAUTEUR SOUS PLAFOND|ALTURA LIBRE|CEILING HEIGHT|CLEAR HEIGHT|HAUTEUR SOL A SOL|ALTURA DE PISO A PISO|FLOOR[ -]TO[ -]FLOOR HEIGHT)(?: (GENERALE?|TYPE|TIPICA))?(?=\s|[:=]|$)/.exec(s);
    if(!label)continue;
    const isPitch=/SOL A SOL|PISO A PISO|FLOOR/.test(label[2]);
    const general=!!(label[1]||label[3]);
    const measure=s.slice(label[0].length).replace(/^\s*[:=]?\s*/,'');
    const n=parseCeilingMeters(measure);
    const valid=n&&n>=1.8&&n<=12&&(/[.,]/.test(measure)||/M$/.test(measure));
    (isPitch?pitch:ceiling).add(valid?n:NaN);
    if(isPitch)generalPitch||=general;
    else generalCeiling||=general;
  }
  const result:VerticalMeasures={};
  const [c]=ceiling,[p]=pitch,[z]=floor;
  if(floor.size===1&&Number.isFinite(z))result.finishedFloorMeters=z;
  if(generalCeiling&&ceiling.size===1&&positive(c))result.ceilingMeters=c;
  if(generalPitch&&pitch.size===1&&positive(p)){
    if(result.ceilingMeters&&p<result.ceilingMeters)delete result.ceilingMeters;
    else if(p>=(result.ceilingMeters??2.7))result.floorToFloorMeters=p;
  }
  return result;
}
