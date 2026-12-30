import type { Input,Result } from '../../lib/copilot/contracts';
import type { Sheet } from './copilot-compare';
import type { Row } from './copilot-data';
import { check } from './copilot-input';
import { say } from './copilot-evidence';

export type SurveySheet=Sheet&{surveyIdentity?:string};
export type SurveyLoader=(row:Row,selection:Row[])=>Promise<SurveySheet|Result>;
export type Coverage={total:number;read:number;distinctFiles?:number;pages:number;missingPages:number;partialPages:number};

// Bound only simultaneous opens. Consume evidence in catalogue order so a
// slow file cannot change the result. Never retain the site's raster images.
export async function surveyPlans(input:Input,rows:Row[],load:SurveyLoader,signal:AbortSignal,
    consume:(row:Row,sheet:Sheet)=>void):Promise<Coverage>{
  const identities=new Set<string>();
  let identified=0;
  const coverage:Coverage={total:rows.length,read:0,pages:0,missingPages:0,partialPages:0};
  const width=4;
  for(let offset=0;offset<rows.length;offset+=width){
    check(!signal.aborted,'NETWORK');
    const batch=rows.slice(offset,offset+width);
    const opened=await Promise.all(batch.map(row=>load(row,rows)));
    check(!signal.aborted,'NETWORK');
    for(const [index,sheet] of opened.entries()){
      if('mode' in sheet)continue;
      const row=batch[index], file=sheet.input;
      check(sheet.source.kind==='plan'&&sheet.source.id===row.id&&file.planId===row.id&&
        file.projectId===input.projectId&&file.page===1,'FORBIDDEN');
      const count=file.pageCount||1;
      const pages=new Map((file.pages||[]).map(p=>[p.page,p]));
      let read=0;
      for(let page=1;page<=count;page++){
        const part=pages.get(page);
        const analysis=page===1?file.analysis:undefined;
        if(!part?.text.trim()&&!analysis){coverage.missingPages++;continue;}
        if(analysis?.partial||part&&part.text.length>=120000)coverage.partialPages++;
        consume(row,{source:{...sheet.source,page},memory:page===1?sheet.memory:{version:0,revisions:[]},
          input:{...file,page,analysis,images:undefined,pages:part?[part]:[]}});
        read++;
      }
      if(read){
        coverage.read++;
        if(sheet.surveyIdentity){identified++;identities.add(sheet.surveyIdentity);}
      }
      coverage.pages+=read;
    }
  }
  if(identified&&identified===coverage.read)coverage.distinctFiles=identities.size;
  return coverage;
}

export function incomplete(c:Coverage){
  return c.total!==c.read||!!c.missingPages||!!c.partialPages;
}

export function coverageLine(c:Coverage,lang:Input['lang']){
  const assignments=c.read===1?say(lang,'affectation lue','drawing assignment read','asignación leída'):
    say(lang,'affectations lues','drawing assignments read','asignaciones leídas');
  const files=c.distinctFiles===1?say(lang,'PDF distinct','distinct PDF','PDF distinto'):say(lang,'PDF distincts','distinct PDFs','PDF distintos');
  return c.read+'/'+c.total+' '+assignments+
    (c.distinctFiles?' · '+c.distinctFiles+' '+files:'')+' · '+c.pages+' '+
    (c.pages===1?say(lang,'page analysée','page analysed','página analizada'):say(lang,'pages analysées','pages analysed','páginas analizadas'))+
    (c.missingPages||c.partialPages?' · '+(c.missingPages+c.partialPages)+' '+
      say(lang,'pages manquantes ou partielles','missing or partial pages','páginas incompletas o ausentes'):'')+'.';
}
