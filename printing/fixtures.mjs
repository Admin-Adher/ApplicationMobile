import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const source=name=>readFileSync(new URL('../vercel-app/lib/'+name+'.ts',import.meta.url),'utf8');
async function templates(){
  const dir=mkdtempSync(join(tmpdir(),'plan-report-render-'));
  try{
    const shared=['reserveCsv','reportLabels','reportReserveScope','planPinColor','pdfCompanyColors','pdfPagination'];
    for(const name of [...shared,'reportBuilder','reserveLabels','plan-numbers','reserveDescription','visit-signature']){
      const code=shared.includes(name)?readFileSync(new URL('../lib/'+name+'.ts',import.meta.url),'utf8'):source(name);
      writeFileSync(join(dir,name+'.ts'),code.replace(/from '(?:\.\/|\.\.\/\.\.\/lib\/)([a-zA-Z0-9-]+)'/g,"from './$1.ts'"));
    }
    const load=name=>import(pathToFileURL(join(dir,name+'.ts')).href);
    return {...await load('reportBuilder'),...await load('reserveCsv'),...await load('pdfPagination')};
  }finally{rmSync(dir,{recursive:true,force:true});}
}
const {buildCsvReport,buildGlobalReservesHtml,buildIndividualReserveHtml,withPdfPagination}=await templates();
const rasters=JSON.parse(readFileSync(new URL('../ios10/rasters.json',import.meta.url),'utf8'));
for(const [language,total] of [['fr',6],['en',24],['es',7]]){
 const photos=Array.from({length:total},(_,i)=>({uri:'data:image/jpeg;base64,'+rasters[i%2],
   kind:i===total-1?'resolution':'defect',annotations:[{tool:'dot',x:10,y:15,color:'#112233'}]}));
 const history=Array.from({length:16},(_,i)=>({createdAt:'2026-03-01',author:'A',action:'EventMark'+String(i).padStart(2,'0')}));
 const reserve={id:'pin',plan_id:'p',plan_number:19,plan_name:'Drawing',plan_revision:'B',title:'Fixture',
   description:'Synthetic',status:'open',priority:'medium',createdAt:'2026-03-01',photos,history,companies:['A','B']};
 const model={language,chantierName:'Fixture',companyColor:'#ADBEEF',planName:'Drawing',pinNum:19,planTextOnly:true,reserve};
 const html=withPdfPagination(buildIndividualReserveHtml(model,true));
 assert.equal(html.match(/<img /g)?.length,total);
 assert.equal(html.match(/EventMark\d+/g)?.length,16);
 assert.equal(html.match(/class="photo-item"/g)?.length,Math.ceil(total/3));
 writeFileSync(join(process.argv[2],language+'.html'),html.replace(/<head>/i,'<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">'));
}
