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
