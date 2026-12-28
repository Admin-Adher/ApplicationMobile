// Node 24, no package install. Only the exact source files in the manifest
// may run. Supply a local checkout, never a deployment URL or credentials.
import fs from 'node:fs';
import {dirname,join,resolve,posix} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const root=resolve(process.argv[2]||join(here,'..'));
const probe=process.env.BT_PROBE==='1';
if(probe)assert.ok(process.env.BT_OUTPUT&&fs.lstatSync(process.env.BT_OUTPUT).isDirectory());
const output=resolve(probe?process.env.BT_OUTPUT:process.argv[3]||join(here,'.tmp','out'));
if(probe)fs.mkdirSync(join(output,'fixtures'),{mode:0o700});
const file=name=>fs.readFileSync(join(here,name),'utf8');
const sources=new Map();
for(const [name,digest] of Object.entries(JSON.parse(file('sources.json')))){
  const src=fs.readFileSync(join(root,name),'utf8');
  assert.equal(createHash('sha256').update(src).digest('hex'),digest,'Candidate differs: '+name);
  sources.set(name,stripTypeScriptTypes(src,{mode:'transform'}));
}
const wire='lib/copilot/plan-wire.ts';
const encoder='vercel-app/lib/plan-wire-server.ts';
const toURL=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64');
const {planMediaType}=await import(toURL(sources.get(wire)));
const {planFrame}=await import(toURL(sources.get(encoder).replace('../../lib/copilot/plan-wire',toURL(sources.get(wire)))));
const samples={};
for(const [i,pixels] of JSON.parse(file('rasters.json')).entries()){
  const id=i?'B':'A',assetId='asset-'+id;
  const feature=(label,x,y,extra={})=>({id:id+'-'+label,kind:'equipment',label,x,y,...extra});
  const features=[feature('Évier',18,27),feature('Prise',i?39:30,73),
    feature(i?'Lampe':'Vanne',79,i?70:25),feature('Axe '+id,50,5,{axis:true})];
  const part={pageCount:1,images:['data:image/jpeg;base64,'+pixels],pages:[{page:1,text:'Essai '+id}],
    analysis:{width:96,height:64,features,lines:[]}};
  const data={assetId,url:'https://synthetic.invalid/unused/'+id,planPins:[{id:'pin-'+id}],
    prepared:{version:1,page:1,planId:id,assetId,part},
    reviews:{owner:'fixture',planId:id,projectId:'test',page:1,lang:'fr',assetId,memory:{version:1,revisions:[]}}};
  const catalog={project:'Test',enabled:true,canCreate:false,canExport:false,
    plans:['A','B'].map(id=>({id,label:id})),visits:[],companies:[],documents:[],reserves:[]};
  if(!i)data.catalog=catalog;
  const encode=item=>planFrame(new Request('https://synthetic.invalid/api/copilot/file',
    {method:'POST',headers:{Accept:planMediaType}}),item,{});
  if(probe){
    // Public, synthetic frames for the isolated transport rehearsal only.
    for(const mode of ['open','compare']){
      const sample=encode({...data,catalog:mode==='open'?catalog:undefined});
      assert.equal(sample.headers.get('Content-Type'),planMediaType);
      fs.writeFileSync(join(output,'fixtures',id+'-'+mode),new Uint8Array(await sample.arrayBuffer()),{mode:0o600});
    }
  }
  const frame=encode(data);
  assert.equal(frame?.headers.get('Content-Type'),planMediaType);
  samples[id]=Array.from(new Uint8Array(await frame.arrayBuffer()));
}
// A small dependency-order bundler for these pinned named ES exports. No
// replacement of reader logic. Loading a raw PDF is forbidden in this test.
const units=[],seen=new Set();
function include(name){
  if(seen.has(name))return;
  seen.add(name);
  assert.ok(sources.has(name),name);
  const names=[];
  const code=sources.get(name)
    .replace(/^import \{ ([^}]+) \} from ['"]([^'"]+)['"];$/gm,(_,bindings,request)=>{
      const other=posix.join(posix.dirname(name),request+'.ts');
      include(other);
      return 'const {'+bindings+'}=modules['+JSON.stringify(other)+'];';
    })
    .replace(/^export ((?:async )?(?:function|class|const) (\w+))/gm,(_,decl,key)=>{names.push(key);return decl;})
    .replace(/import\(['"]\.\/read-file['"]\)/g,'Promise.reject(Error("RAW_PDF_FORBIDDEN"))');
  assert.ok(!/^\s*(import |export )/m.test(code),'Unsupported module '+name);
  const factory='(navigator)=>{\n'+code+'\nreturn {'+names.join(',')+'};\n}';
  units.push('modules['+JSON.stringify(name)+']=('+factory+')(globalThis.navigator);');
  if(name===wire)units.push('modules.bridge=('+factory+')({product:"ReactNative"});');
}
for(const name of sources.keys())if(name!==encoder)include(name);
const script=['"use strict";','const modules=Object.create(null);',...units,
  'const localProbe='+probe+';', 'const samples='+JSON.stringify(samples)+';',file('scenario.js')].join('\n');
new Script(script);
fs.mkdirSync(output,{recursive:true});
const html=`<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; img-src data:; connect-src '${probe?"self":"none"}'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>BuildTrack</title><body><pre id="result">PENDING</pre><script>${script.replace(/<\/script/gi,'<\\/script')}<\/script></body>`;
fs.writeFileSync(join(output,'index.html'),html);
if(!probe)fs.writeFileSync(join(output,'core.js'),script+'\nrunScenario("core").then(()=>globalThis.outcome="PASS_CORE",()=>globalThis.outcome="FAIL_CORE");');
const result=await new Script(script+'\nrunScenario("node")').runInThisContext();
assert.equal(result,'PASS_NODE');
console.log(JSON.stringify({candidate:'85e1fde03c7bccd77fa6498c78c7c4453eda38d7',sources:sources.size,tests:result}));
