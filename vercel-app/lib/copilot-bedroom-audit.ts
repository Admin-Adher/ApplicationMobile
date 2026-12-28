import type { Input,Result,Source } from '../../lib/copilot/contracts';
import { fold } from '../../lib/copilot/retrieval';
import { clean,say } from './copilot-evidence';
import { ModelError,type ModelInput,type ModelResult } from './copilot-model';
import { matchGrids,type Grid } from './copilot-grid';

export type FloorEvidence={building:string;level:string;labels:string[];estimated:number};
export type DrawingEvidence={building:string;level:string;label:string;labels:string[];
  grid?:Grid;source:Source};

export function roomAlignment(floors:FloorEvidence[],drawings:DrawingEvidence[]){
  const proposals=new Map<string,{building:string;level:string;referenceBuildings:string[];
    vertical:number;horizontal:number;errorPoints:number;candidate:string;sources:Source[]}>();
  for(const slab of drawings){
    if(!slab.grid||slab.labels.length||!/\b(dalle|slab|losa)\b/.test(fold(slab.label)))continue;
    const floor=floors.find(f=>f.building===slab.building&&f.level===slab.level);
    if(!floor||floor.estimated||floor.labels.length<4||!floor.labels.every(s=>/^\d+$/.test(s)))continue;
    const refs=drawings.flatMap(ref=>{
      if(!ref.grid||ref.building===floor.building||ref.level!==floor.level||ref.labels.length!==floor.labels.length+1)return [];
      const match=matchGrids(slab.grid!,ref.grid);
      if(!match||!floor.labels.every(id=>ref.labels.includes(id)))return [];
      const other=floors.find(f=>f.building===ref.building&&f.level===ref.level);
      if(!other||other.estimated||other.labels.length!==ref.labels.length||
        !other.labels.every(id=>ref.labels.includes(id)))return [];
      const extra=ref.labels.find(id=>!floor.labels.includes(id))!;
      const sorted=ref.labels.map(Number).sort((a,b)=>a-b);
      if(!/^\d+$/.test(extra)||!sorted.every((n,i)=>i===0||n===sorted[i-1]+1))return [];
      return [{ref,match,extra}];
    });
    const buildings=[...new Set(refs.map(r=>r.ref.building))];
    // Two separately assigned peer buildings and complete matching grids.
    // The inferred room stays conditional even with identical coordinates.
    if(buildings.length<2||new Set(refs.map(r=>r.extra)).size!==1)continue;
    const [first]=refs;
    proposals.set(JSON.stringify([floor.building,floor.level]),{building:floor.building,level:floor.level,
      referenceBuildings:buildings,vertical:first.match.vertical,horizontal:first.match.horizontal,
      errorPoints:Math.max(...refs.map(r=>r.match.error)),candidate:first.extra,
      sources:[slab.source,...refs.map(r=>r.ref.source)]});
  }
  return proposals.size===1?[...proposals.values()][0]:undefined;
}
type Alignment=ReturnType<typeof roomAlignment>;

export function auditGroups(floors:FloorEvidence[]){
  const groups=new Map<string,{buildings:string[];copies:number;level:string;labels:string[];
    perFloor:{numbered:number;estimated:number}}>();
  for(const floor of floors){
    if(!floor.labels.length&&!floor.estimated)continue;
    const labels=[...floor.labels].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    const k=JSON.stringify([floor.level,labels,floor.estimated]);
    const g=groups.get(k)??{buildings:[],copies:0,level:floor.level,labels,
      perFloor:{numbered:labels.length,estimated:floor.estimated}};
    g.buildings.push(floor.building);g.copies++;
    groups.set(k,g);
  }
  return [...groups.values()];
}

// A conditional count derived from the drawings can still be displayed on
// days with exhausted free budget. It does not claim model verification.
export async function auditBedrooms(input:Input,baseline:Result,floors:FloorEvidence[],alignment:Alignment,
    sources:Source[],generate:(input:ModelInput)=>Promise<ModelResult>,eligible:boolean):Promise<Result>{
  const {lang}=input;
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const known=floors.reduce((n,f)=>n+f.labels.length,0);
  const estimates=floors.reduce((n,f)=>n+f.estimated,0);
  const base=known+estimates;
  if(!base)return baseline;
  const chosen=[...new Map([...(alignment?.sources??[]),...sources].map(s=>[s.id+'|'+s.page,s])).values()];
  const note=alignment?t(
    'Total possible : '+(base+1)+' chambres si la chambre '+alignment.candidate+' du bâtiment '+alignment.building+' est confirmée. Trame commune ('+alignment.vertical+' × '+alignment.horizontal+' axes) avec les plans des bâtiments homologues. Vérifier le plan de distribution.',
    'Possible total: '+(base+1)+' bedrooms if room '+alignment.candidate+' in '+alignment.building+' is confirmed. Common grid ('+alignment.vertical+' × '+alignment.horizontal+' axes). Check the layout drawing.',
    'Total posible: '+(base+1)+' habitaciones si se confirma la '+alignment.candidate+' en '+alignment.building+'. Ejes coincidentes ('+alignment.vertical+' × '+alignment.horizontal+'). Verificar la distribución.'):'';
  const fallback=(reason:string):Result=>({...baseline,text:[baseline.text.split('\n')[0],note,...baseline.text.split('\n').slice(1)].filter(Boolean).join('\n'),
    sources:chosen.slice(0,12),warning:[baseline.warning,reason].filter(Boolean).join(' ')||undefined});
  if(!eligible)return fallback(t('Vérification IA non effectuée.','AI cross-check not performed.','Sin verificación de IA.'));
  const groups=auditGroups(floors);
  // No expected answer, candidate number or total is supplied to the model.
  const geometry=alignment&&{building:alignment.building,level:alignment.level,referenceBuildings:alignment.referenceBuildings,
    vertical:alignment.vertical,horizontal:alignment.horizontal,errorPoints:alignment.errorPoints};
  const context=JSON.stringify({bedroomSurvey:{version:1,groups,...(geometry?{alignment:geometry}:{})},
    sources:chosen.map(({kind,label,detail,page},i)=>({n:i+1,kind,label:clean(label,160),detail:clean(detail,160),page}))});
  if(context.length>34_500)return fallback(t('Vérification IA non effectuée : dossier trop volumineux.','AI cross-check skipped: context is too large.','Verificación IA omitida: contexto demasiado grande.'));
  try{
    const model=await generate({task:'chat',lang,question:input.question||'',context,images:[]});
    const result=model.inventory;
    if(!result||!model.settledNeurons||result.numbered!==known||result.estimated!==estimates||
      result.base!==base||result.possible!==base+Number(!!alignment)||result.extraLabel!==(alignment?.candidate??'')){
      const observed=result?t('Réponse IA non validée : '+result.numbered+' + '+result.estimated+' = '+result.base+
        ', total possible '+result.possible+'.','Unverified AI output: '+result.numbered+' + '+result.estimated+' = '+result.base+
        ', possible total '+result.possible+'.','Respuesta IA no validada: '+result.numbered+' + '+result.estimated+' = '+result.base+
        ', total posible '+result.possible+'.'):'';
      return fallback([t('Seconde lecture IA non validée. Les chiffres ci-dessus proviennent du relevé local.',
        'AI cross-check unverified. These figures come from the local inventory.',
        'Segunda lectura IA no validada. Cifras del recuento local.'),observed].filter(Boolean).join(' '));
    }
    const verified=t('Seconde lecture IA concordante ('+result.numbered+' + '+result.estimated+' = '+result.base+', total possible '+result.possible+').',
      'Independent AI check agrees ('+result.numbered+' + '+result.estimated+' = '+result.base+', possible total '+result.possible+').',
      'La segunda lectura por IA coincide ('+result.numbered+' + '+result.estimated+' = '+result.base+', total posible '+result.possible+').');
    return {...fallback(verified+' '+t('Neurones réglés : ','Settled neurons: ','Neuronas liquidadas: ')+
      String(Math.round(model.settledNeurons*100)/100)+'.'),mode:'model',remaining:model.remaining,limit:model.limit};
  }catch(e){
    if(!(e instanceof ModelError))throw e;
    return fallback(t('Vérification IA indisponible ou budget insuffisant.','AI check unavailable or insufficient budget.','Verificación de IA no disponible o presupuesto insuficiente.'));
  }
}
