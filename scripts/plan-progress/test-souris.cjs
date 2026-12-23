/* Depuis la racine du dépôt avec playwright-core, CHROME_BIN défini et les fichiers générés. */
'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const read=f=>fs.readFileSync(f,'utf8');
const source=read('assets/plan-progress/editor.html.txt');
assert(source===read('vercel-app/public/plan-progress/editor.html'),'unequal web and native assets');
const base='https://buildtrack.test/';
const scale=.05;
const boot={
 nonce:'fixture', projectName:'Chantier de test', syncText:'Données fictives',
 plan:{id:'p',name:'Plan de ventilation',pages:1,building:'Villa',level:'RDC'},
 document:{elements:[],billed:{},calibrations:{'p:1':scale}},
 permissions:{edit:true,delete:true,export:true},
 groups:[{id:'["c","l"]',companyId:'c',name:'CVC',company:'Test',price:0,unit:'m',icon:'building'}],
 people:[],userId:'demo',
 pdfSource:'data:application/pdf;base64,'+fs.readFileSync(path.join(__dirname,'Ventilation-test.pdf')).toString('base64'),
 pdfjs:{moduleSource:read('assets/pdfjs/pdf.min.mjs.txt'), workerSource:read('assets/pdfjs/pdf.worker.min.mjs.txt')}
};
const html=source.replace('/* BUILDTRACK_BOOT */',()=>`
 window.BT_BOOT=${JSON.stringify(boot).replace(/</g,'\\u003c')};
 window.saves=[];
 if(location.search.includes('calibrate')||location.search.includes('manual'))window.BT_BOOT.document.calibrations={};
 window.ReactNativeWebView={postMessage(raw){
  const {channel,nonce,id,type,payload:body}=JSON.parse(raw);
  if(type==='save')window.saves.push(body);
  const payload=type==='save'?{text:'Fictif'}:{};
  queueMicrotask(()=>window.dispatchEvent(new MessageEvent('message',{data:{channel,nonce,id,payload}})));
 }};
`);
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN, headless:true});
 try {
 for(const [w,h] of [[1024,768],[1280,720],[1440,900]]){
 const page=await browser.newPage({viewport:{width:w,height:h},hasTouch:false,locale:'fr-FR'});
 const errors=[];
 page.setDefaultTimeout(4800);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>r.request().url()===base?r.fulfill({contentType:'text/html; charset=utf-8',body:html}):r.abort());
 const click=async s=>page.locator(s).first().click();
 await page.goto(base);
 await page.waitForSelector('#pdfCanvas[data-rendered-page="1"]',{state:'attached'});
 await click('#inspector [data-add-kind="line"]');await page.waitForTimeout(380);
 const vp=await page.locator('#planViewport').boundingBox(),x=Math.round(vp.x+vp.width/2),y=Math.round(vp.y+vp.height/2);
 assert(!await page.locator('#aimDock').isVisible());
 for(const [dx,dy] of [[-60,0],[45,0],[45,37]])await page.mouse.click(x+dx,y+dy);
 assert.equal(await page.locator('.draft-point').count(),3);
 await click('#finishDrawing');
 await page.fill('#elementName','Cheminement souris');await click('#elementSubmit');await page.waitForFunction(()=>window.saves.length===1);
 assert.equal(await page.evaluate(()=>window.saves[0].elements[0].points.length),3);
 await page.reload();await page.waitForSelector('#pdfCanvas[data-rendered-page="1"]',{state:'attached'});
 await click('#inspector [data-add-kind="line"]');await click('#activateAim');await page.waitForTimeout(340);await click('#aimPlace');
 await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-60,y-8,{steps:5});await page.mouse.up();
 await click('#aimLength');await page.fill('#aimMeters','3,25');await click('#aimApplyLength');await click('#aimPlace');await click('#aimFinish');
 await page.fill('#elementName','Viseur souris');await click('#elementSubmit');await page.waitForFunction(()=>window.saves.length===1);
 const [a,b]=await page.evaluate(()=>window.saves[0].elements[0].points);
 assert(Math.abs(Math.hypot(a.x-b.x,a.y-b.y)*scale-3.25)<1e-6);
 assert.deepEqual(errors,[]);console.log('PASS',w,h,'mouse path, opt-in aim, 3.25 m');await page.close();
 }
 }finally{await browser.close()}
})().catch(err=>{console.error(err.message.slice(0,600));process.exitCode=1});
