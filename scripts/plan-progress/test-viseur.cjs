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
const screens=(process.env.SIZES||'320x568,360x720,390x844,412x915,768x1024,568x320,844x390').split(',').map(d=>d.split('x').map(Number));
process.env.PORTIONS ??= '1';
const cases=(process.env.CASES||'path,segment,polygon,rectangle,rotated,calibrate,touch,edge,keyboard,orientation,cancel,retained,buttons,manual,existing,loop,closeArea,magnet').split(',');
const reset=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const expectNear=(a,b,tol,msg)=>assert(Number.isFinite(a)&&Math.abs(a-b)<=tol,msg+' got '+a+' expected '+b+' ±'+tol);
const number=s=>Number((s.trim().replace(/[\s\u202f]+/g,'').replace(',','.').match(/-?\d+(?:\.\d+)?/)||[])[0]);
const length=points=>points.slice(1).reduce((sum,p,i)=>sum+Math.hypot(p.x-points[i].x,p.y-points[i].y),0)*scale;
const area=points=>Math.abs(points.reduce((sum,p,i)=>{const n=points[(i+1)%points.length];return sum+(p.x*n.y-n.x*p.y);},0))/2*scale*scale;
const warnings=[],failures=[];
async function run(browser,w,h){
 const label=w+'×'+h;
 const page=await browser.newPage({viewport:{width:w,height:h},hasTouch:true,locale:'fr-FR',isMobile:true,deviceScaleFactor:2});
 page.setDefaultTimeout(5500);
 const $=s=>page.locator(s).first();
 const visible=async s=>$(s).isVisible();
 const tap=async s=>{
   if(process.env.HOLD&&s.startsWith('#aim')){
    await $(s).waitFor();
    const box=await $(s).boundingBox();
    await touch('touchStart',[[box.x+box.width/2,box.y+box.height/2]]);
    await reset(+process.env.HOLD);await touch('touchEnd',[]);
   }else await $(s).tap();
   await reset(65);
   if(process.env.TRACEQA)console.log(label,name,s,await page.evaluate(()=>[window.trace?.splice(0).join(' '),document.querySelector('#aimPointCount')?.dataset.count,document.querySelector('.aim-path')?.getAttribute('points')]));
  };
 const fill=async(s,v)=>$(s).fill(v);
 const msg=async s=>$(s).textContent();
 const select=async(s,v)=>{await $(s).selectOption(String(v));await reset(80)};
 const shot=async()=>{};
 const debug=(...s)=>{if(process.env.DEBUGQA)console.log(label,...s)};
 let name,stage;
 const errors=[];
 let minView=Infinity,maxView=0;
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>r.request().url().startsWith(base)?r.fulfill({contentType:'text/html; charset=utf-8',body:html}):r.abort());
 const cdp=await page.context().newCDPSession(page);
 const touch=(type,pts)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:pts.map(([x,y],id)=>({x,y,id:id+1,radiusX:9,radiusY:9,force:.6}))});
 const pinchZoomGuard=async()=>{
  const counts=await numPoints();
  const returns=await page.evaluate(()=>[...document.querySelectorAll('.draft-point')].map(e=>[+e.getAttribute('cx'),+e.getAttribute('cy')]));
  if(await visible('#zoomIn')&&await visible('#zoomOut')){
   await tap('#zoomIn');await reset(130);await tap('#zoomOut');await reset(150);
   assert.equal(await numPoints(),counts,'zoom inserted point');
   assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('.draft-point')].map(e=>[+e.getAttribute('cx'),+e.getAttribute('cy')])),returns,'zoom changed points');
  }
 };
 const vp=()=>$('#planViewport').boundingBox();
 const center=async()=>{const v=await vp();return [Math.floor(v.x+v.width/2),Math.floor(v.y+v.height/2)]};
 const pinch=async ()=>{
  const [x,y]=await center();
  await touch('touchStart',[[x-25,y],[x+25,y]]);
  for(const z of [38,62,99])await touch('touchMove',[[x-z,y],[x+z,y]]);
  await touch('touchEnd',[]);await reset(220);
  expectNear(number(await msg('#zoomValue')),396,1,'pinch zoom');
 };
 const drag=async(dx,dy)=>{
  const [x,y]=await center(), startX=x-Math.floor(dx/2),startY=y-Math.floor(dy/2);
  await touch('touchStart',[[startX,startY]]);
  for(const r of [.25,.5,.75,1])await touch('touchMove',[[startX+Math.round(r*dx),startY+Math.round(r*dy)]]);
  await reset(+process.env.DRAGEND||135);
  const live=await visible('#aimTotal')?await msg('#aimTotal'):'';
  await touch('touchEnd',[]);await reset(+process.env.PAUSE||410);
  const done=await visible('#aimTotal')?await msg('#aimTotal'):'';
  debug('drag',dx,dy,live,done);
  if(live!==done)warnings.push([label,name,'preview mismatch',live,done]);
 };
 const layout=async step=>{
  const result=await page.evaluate(()=>{
   const v=document.querySelector('#planViewport').getBoundingClientRect();
   const entries=[...document.querySelectorAll('#magnetBar button,#aimDock button,#aimDock select,#aimVariant,#aimAlign,#aimSkip,#zoomIn,#zoomOut,#fitButton,#aimSegment,#aimTotal,#aimEdit,#aimPlace,#aimFinish,#aimFine,#aimLength,#aimUndo,#aimCancel')].filter(el=>el.getClientRects().length);
   const probs=[];
   for(const el of entries){
    const box=el.getBoundingClientRect();
    const id=el.id||el.getAttribute('aria-label')||el.textContent;
    const at=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);
    const inside=box.left>=-1&&box.top>=-1&&box.right<=innerWidth+1&&box.bottom<=innerHeight+1;
    const active=!el.matches('button,select')||el.disabled||el.contains(at);
    if(!inside||!active)probs.push([id,inside?'blocked by '+(at?.id||at?.className):'outside',Math.round(box.x),Math.round(box.y),Math.round(box.width),Math.round(box.height)]);
    if(el.matches('button')&&(el.scrollWidth>el.clientWidth+2||el.scrollHeight>el.clientHeight+2))probs.push([id,'clipped',el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight]);
   }
   if(document.documentElement.scrollWidth>innerWidth+1)probs.push(['document overflow',document.documentElement.scrollWidth,innerWidth]);
   const stable=entries.find(x=>x.id==='aimPlace')?.getBoundingClientRect().y;
   return {issues:probs,v:[v.x,v.y,v.width,v.height,stable].map(Math.round),width:innerWidth,height:innerHeight};
  });
  assert.equal(result.width,w);assert.equal(result.height,h);
  minView=Math.min(minView,result.v[3]);maxView=Math.max(maxView,result.v[3]);
  if(result.issues.length)warnings.push([label,name,step,result.issues]);
  debug('layout',step,result);
  await shot(name+'-'+step);return result.v;
 };
 const numPoints=async()=>page.evaluate(()=>Number(document.querySelector('#aimPointCount').dataset.count));
 const pending=async()=>page.evaluate(()=>window.saves.length);
 const overview=async()=>page.evaluate(()=>({
  plan:document.getElementById('planViewport').getBoundingClientRect().toJSON(),
  controls:[...document.querySelectorAll('[id^=aim]')].filter(x=>x.getClientRects().length).map(el=>[el.id,el.tagName,el.value,el.disabled,el.children.length>5?'':el.textContent.slice(0,84)]),
  options:[...document.querySelectorAll('#aimEdit option')].map(o=>[o.value,o.textContent]),
  toast:document.getElementById('toast')?.textContent,
  dlg:document.querySelector('dialog[open]')?.id, saved:window.saves.length
 }));
 const place=async()=>{await tap('#aimPlace');await reset(120)};
 const exact=async distance=>{
  stage='exact '+distance;await tap('#aimLength');await $('#aimMeters').waitFor();
  await shot(name+'-exact');
  const numeric=await $('#aimMeters').getAttribute('type')==='number';
  await fill('#aimMeters',numeric?distance.replace(',','.'):distance);await tap('#aimApplyLength');
  await $('#aimMeters').waitFor({state:'hidden'});await reset(80);
  expectNear(number(await msg('#aimSegment')),number(distance),.006,'exact input preview');
 };
 const choose=async value=>{await select('#aimAlign',value);};
 const save=async (title,duct=false)=>{
  stage='save '+title;
  if(!await visible('#elementDialog')&&await visible('#aimFinish'))await tap('#aimFinish');
  await $('#elementDialog').waitFor();await shot(name+'-form');
  debug('form',await msg('#newElementInfo'));
  assert.equal(await pending(),0,'no write until save');
  await fill('#elementName',title);
  if(duct){
   await tap('#mepEnabled');await select('#mepDiscipline','hvac');
   await fill('#mepNetwork','Soufflage');await fill('#mepZone','Hall');
  }
  await tap('#elementSubmit');await page.waitForFunction(()=>window.saves.length===1);
  const el=await page.evaluate(()=>window.saves[0].elements[0]);
  assert.equal(el.name,title);
  assert(el.points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1000&&p.y>=0&&p.y<=700));
  if(duct){
   assert.equal(el.mep.discipline,'hvac');assert.equal(el.mep.quantityMode,'drawing');
   expectNear(number(await msg('#ductPercent')),0,.01,'initial duct progress');
   if(process.env.PORTIONS){
    for(const [mode,span,fraction,count] of [['add','3,00',3/3.91,2],['remove','0,50',2.5/3.91,3]]){
     stage='portion '+mode;await tap('#inspector [data-mep-portion-'+mode+']');await $('#aimDock').waitFor();
     await reset(220);await layout('portion-'+mode);
     await place();await exact(span);await place();await layout('portion-chosen');
     assert.equal(await pending(),count-1,'partial work persisted before confirmation');
     await tap('#aimFinish');await page.waitForFunction(n=>window.saves.length===n,count);
     const saved=await page.evaluate(()=>window.saves.at(-1).elements[0]);
     const [a,b]=saved.executedRanges[0];
     expectNear(b-a,fraction,.00002,mode+' portion ratio');
     expectNear(number(await msg('#ductPercent')),fraction*100,.06,mode+' duct progress');
     expectNear(number(await msg('#linePercent')),fraction*100,.06,mode+' plan progress');
     debug('portion checked',mode,b-a);
    }
   }
   await tap('#inspector [data-status="installed"]');
   await page.waitForFunction(n=>window.saves.length===n,process.env.PORTIONS?4:2);
   expectNear(number(await msg('#ductPercent')),100,.01,'completed duct progress');
   expectNear(number(await msg('#linePercent')),100,.01,'plan progress');
  }
  assert(!await visible('#aimDock'),'dock still active after save');
  return el;
 };
 const reports=[];
 for(name of cases){
  errors.splice(0);stage='initial load';
  try{
   await page.goto(base+'?'+name);
   await page.waitForSelector('#pdfCanvas[data-rendered-page="1"]',{state:'attached'});
   if(process.env.TRACEQA)await page.evaluate(()=>{window.trace=[];for(const e of ['pointerdown','pointermove','pointerup','click','pointercancel'])document.addEventListener(e,event=>trace.push(e.slice(e.startsWith('p')?7:0)+' '+(event.target.id||event.target.closest('button')?.id||event.target.tagName)+' '+Math.round(performance.now())),true)});
   const family=['polygon','rotated','rectangle','closeArea'].includes(name)?'area':'line';
   await tap('#inspector [data-add-kind="'+family+'"]');
   await page.waitForSelector('body.is-drawing',{state:'attached'});await reset(240);
   if(name==='pre'){reports.push('pre');continue;}
   if(name==='old'){
    const [x,y]=await center();
    await page.touchscreen.tap(x-50,y);await reset(100);
    await page.touchscreen.tap(x+50,y);await reset(300);
    await page.touchscreen.tap(x+50,y-35);await reset(100);
    await tap('#finishDrawing');
    const line=await save('Gaine de soufflage',true);assert.equal(line.points.length,3);
    reports.push('form verified');continue;
   }
   await $('#aimDock').waitFor();
   if(['segment','rectangle','rotated'].includes(name))await select('#aimVariant',name);
   await reset(140);
   stage='initial layout';
   const before=await layout('0');
   const [centerX,centerY]=await center();
   const ret=await $('#aimReticle').boundingBox(), lens=await $('#aimLoupe').boundingBox();
   expectNear(ret.x+ret.width/2,centerX,1.3,'reticle X');
   expectNear(ret.y+ret.height/2,centerY,1.3,'reticle Y');
   assert(lens && lens.width>=40 && lens.height>=40 && (lens.x+lens.width<centerX-10 || lens.x>centerX+10),'loupe separation');
   assert(lens.y>=before[1]-1 && lens.y+lens.height<=before[1]+before[3]+1,'loupe out of viewport');
   if(process.env.DEBUGQA)console.log('start',JSON.stringify(await overview()));
   assert.equal(await pending(),0);
   if(name==='loop'||name==='closeArea'){
    stage='variable length closure';
    await choose('square');
    await tap('#magnetSettings');
    await select('#magnetMode','off');await tap('#magnetDone');
    assert.equal(await $('#magnetToggle').getAttribute('aria-pressed'),'false');
    await place();await exact('4');await place();
    assert(!await visible('#magnetClose'));
    await drag(0,-32);await exact('3');await place();
    assert(await visible('#magnetClose'));
    await drag(40,0);await exact('4');await place();
    await layout('4 points');
    if(name==='loop'){
     expectNear(number(await msg('#aimTotal')),11,.001,'open');
     await tap('#magnetToggle');
     const delta=Math.round(60*(await $('#planOverlay').boundingBox()).width/1000);
     await drag(0,delta+2);
     await page.waitForSelector('#draftLayer .mag-lock');
     assert.equal(await msg('#aimPlace'),'Fermer le tracé');
     assert.equal(await msg('#magnetBadge'),'Point de départ');
     expectNear(number(await msg('#aimSegment')),3,.001,'last edge');
     expectNear(number(await msg('#aimTotal')),14,.001,'loop total');
     await layout('closure');await tap('#aimPlace');
    }else{
     expectNear(number(await msg('#aimTotal')),12,.001,'area');
     await tap('#magnetClose');
    }
    await $('#elementDialog').waitFor();
    assert.equal(await pending(),0);
    const el=await save('Boucle');
    if(name==='loop'){
     assert.equal(el.kind,'line');assert.equal(el.points.length,5);assert.deepEqual(el.points[0],el.points[4]);
     expectNear(length(el.points),14,.0001,'saved loop');
     await reset(200);await tap('#inspector [data-adjust-element]');await reset(450);
     await tap('#precisionAim');await reset(210);await tap('#aimFine');await reset(170);
     await tap('[data-aim-nudge="1,0"]');await place();await reset(200);
     await tap('[data-precision-apply]');await reset(250);
     if(await visible('#decisionConfirm'))await tap('#decisionConfirm');
     await page.waitForFunction(()=>window.saves.length===2);
     const pts=await page.evaluate(()=>window.saves.at(-1).elements[0].points);
     assert.deepEqual(pts[0],pts.at(-1));expectNear(pts[0].x-el.points[0].x,.2,.001,'linked closure edit');
    }else{
     assert.equal(el.kind,'area');assert.equal(el.points.length,4);expectNear(area(el.points),12,.0001,'saved area');
    }
    assert.deepEqual(errors,[]);reports.push(name+' OK');continue;
   }
   if(name==='magnet'){
    stage='magnet preferences';
    await tap('#magnetSettings');await select('#magnetMode','precise');await select('#magnetRange','16');
    await tap('#magnetAxes');
    assert(await $('#magnetTypes input[value="axis"]').isChecked());
    assert(!await $('#magnetTypes input[value="line"]').isChecked());
    await tap('#magnetAll');
    assert(await $('#magnetTypes input[value="line"]').isChecked());
    await tap('#magnetTypes input[value="middle"]');
    await page.waitForFunction(()=>document.querySelector('#magnetSource').textContent.includes('traits'));
    await tap('#magnetDone');await reset(100);
    await drag(-25,-15);await layout('precise');
    await tap('#magnetToggle');assert.equal(await $('#magnetToggle').getAttribute('aria-pressed'),'false');
    await tap('#magnetToggle');await tap('#magnetSettings');
    assert.equal(await $('#magnetMode').inputValue(),'precise');
    assert.equal(await $('#magnetRange').inputValue(),'16');
    assert(!await $('#magnetTypes input[value="middle"]').isChecked());
    await tap('#magnetDone');await place();await exact('2,22');
    await tap('#magnetToggle');await tap('#magnetToggle');
    expectNear(number(await msg('#aimSegment')),2.22,.001,'no snap over typed length');
    await place();const line=await save('Test aimant');
    expectNear(length(line.points),2.22,.0001,'magnet and exact length');
    assert.deepEqual(errors,[]);reports.push('magnet OK');continue;
   }
   if(name==='existing'){
    await place();await exact('2,50');await place();await tap('#aimFinish');await save('Longueur');
    await reset(240);
    stage='existing adjust';
    await tap('#inspector [data-adjust-element]');await reset(450);await shot('adjustment');
    await select('#precisionPoint','1');await tap('#precisionAim');await reset(230);await shot('existing');
    await layout('pick');await exact('3,12');await tap('#aimCancel');await reset(200);
    assert(await visible('#precisionPoint'));assert.equal(await pending(),1);
    await tap('#precisionAim');await reset(220);
    expectNear(number(await msg('#aimSegment')),2.5,.0001,'cancelled reposition kept 2.5');
    await exact('3,12');await tap('#aimFine');await reset(210);await shot('fine');await layout('adjust');
    await tap('[data-aim-nudge="1,0"]');await place();await reset(180);assert.equal(await pending(),1);
    await tap('[data-precision-apply]');await reset(250);
    if(await visible('#decisionConfirm'))await tap('#decisionConfirm');
    await page.waitForFunction(()=>window.saves.length===2);
    const el=await page.evaluate(()=>window.saves.at(-1).elements[0]);
    expectNear(length(el.points),3.13,.0001,'saved new length');
    reports.push('existing 2,50 -> 3,13 m');
   }else if(name==='path'){
    stage='touch targeting';
    await pinch();
    const [x,y]=await center();
    await page.touchscreen.tap(x+15,y+8);await page.touchscreen.tap(x+15,y+8);await reset(120);
    assert.equal(await numPoints(),0,'double tap or pinch committed a point');
    await choose('square');await place();assert.equal(await numPoints(),1,'first point');
    await drag(-60,-3);assert.equal(await numPoints(),1,'drag must not add');
    await exact('2,50');
    await place();assert.equal(await numPoints(),2,'second point');
    const after=await layout('2');assert.deepEqual(before,after,'plan geometry shifted');
    await pinchZoomGuard();
    await drag(-2,-50);await exact('1,25');
    const predicted=number(await msg('#aimTotal'));
    expectNear(predicted,3.75,.006,'total preview');
    await place();assert.equal(await numPoints(),3,'third point');
    await tap('#aimUndo');await reset(130);assert.equal(await numPoints(),2,'undo');
    await drag(-1,-30);await exact('1,25');await place();assert.equal(await numPoints(),3);
    stage='fine tune';
    await select('#aimEdit','2');await tap('#aimFine');await reset(150);await shot('fine');await layout('adjust');
    for(const step of [1,5,10]){await select('#aimStep',step);await tap('[data-aim-nudge="0,1"]');}
    if(await visible('#aimFine')&&await visible('#aimStep'))await tap('#aimFine');
    await reset(120);await place();assert.equal(await numPoints(),3,'edit replaces one point');
    await layout('3');
    await tap('#aimFinish');const line=await save('Gaine de soufflage',true);
    assert.equal(line.kind,'line');assert.equal(line.points.length,3);
    const [a,b,c]=line.points;
    expectNear(a.y,b.y,.0001,'first axis');expectNear(b.x,c.x,.0001,'turn');
    expectNear((b.x-a.x)*scale,2.5,.0001,'first leg');
    expectNear((c.y-b.y)*scale,1.41,.0001,'edited second leg');
    expectNear(length(line.points),3.91,.0001,'duct saved');
    reports.push(name+' '+length(line.points).toFixed(2)+' m, 100 %');
   }else if(name==='buttons'){
    stage='touch drag on disabled action zones';
    const b=await $('#aimPlace').boundingBox();
    const [x,y]=[b.x+b.width/2,b.y+b.height/2];
    await touch('touchStart',[[x,y]]);await touch('touchMove',[[x-32,y]]);await touch('touchMove',[[x,y]]);await touch('touchEnd',[]);await reset(200);
    assert.equal(await numPoints(),0,'dragging a button committed a point');
    await touch('touchStart',[[x-4,y],[x+5,y]]);await touch('touchEnd',[]);await reset(220);
    assert.equal(await numPoints(),0,'multi touch committed a point');
    await touch('touchStart',[[x,y]]);await touch('touchCancel',[]);await reset(120);
    assert.equal(await numPoints(),0,'cancel committed a point');
    await place();await drag(-43,0);await place();await drag(-36,0);await place();
    await tap('#aimUndo');assert.equal(await numPoints(),2,'one undo only');
    await tap('#aimFinish');const line=await save('Deux points');
    assert.equal(line.points.length,2,'two points retained');
    reports.push('touch guards ok');
   }else if(name==='manual'){
    stage='without scale, MEP estimate';
    await tap('#aimSkip');await reset(180);assert.equal(await $('#aimVariant').inputValue(),'path');
    await place();await drag(-38,0);assert(await $('#aimLength').isDisabled());await place();await tap('#aimFinish');
    await $('#elementDialog').waitFor();
    await fill('#elementName','Gaine sans métrage');await select('#mepDiscipline','hvac');
    await fill('#mepNetwork','Soufflage');await fill('#mepZone','Hall');
    await select('#mepQuantityMode','estimate');await tap('#elementSubmit');await page.waitForFunction(()=>window.saves.length===1);
    const el=await page.evaluate(()=>window.saves[0].elements[0]);assert.equal(el.mep.quantityMode,'estimate');
    assert((await msg('#ductPercent')).includes('*'),'missing estimated indicator');
    reports.push('manual ok');
   }else if(name==='retained'){
    stage='pending point confirmation';await place();await exact('2,50');await place();await drag(0,-29);await exact('1,25');
    await tap('#aimFinish');await $('#decisionDialog').waitFor();
    assert.equal(await pending(),0);assert((await msg('#decisionBody')).includes('2,5'));
    await tap('#decisionDialog [value="cancel"]');await reset(140);
    expectNear(number(await msg('#aimTotal')),3.75,.01,'cancel keeps pending');
    await place();await tap('#aimUndo');await reset(140);
    expectNear(number(await msg('#aimTotal')),2.5,.01,'undo updates total');
    await drag(0,-30);await exact('1,25');await tap('#aimFinish');await tap('#decisionConfirm');const line=await save('Deux points');
    expectNear(length(line.points),2.5,.0001,'unconfirmed excluded');
    reports.push('confirmation ok');
   }else if(name==='touch'){
    stage='396% reproduction';
    await pinch();await choose('off');await place();
    const sx=await page.evaluate(()=>document.querySelector('#planOverlay').getScreenCTM().a);
    let sum=0;
    for(const delta of [5,12,25]){
     await drag(-delta,0);sum+=delta;
     assert.equal(await numPoints(),1,'drag must not add point');
     expectNear(number(await msg('#aimSegment')),sum*scale/sx,.006,'distance while dragging');
     const [x,y]=await center();
     await page.touchscreen.tap(x+18,y+3);await reset(100);
     assert.equal(await numPoints(),1,'tap must not add point');
     expectNear(number(await msg('#aimSegment')),sum*scale/sx,.006,'distance after extra tap');
    }
    await place();await tap('#aimFinish');await $('#elementDialog').waitFor();
    await tap('#elementDialog [data-close-dialog]');await reset(180);assert.equal(await numPoints(),2,'restored draft');
    await tap('#aimFinish');const line=await save('Glissements');
    expectNear(length(line.points),sum*scale/sx,.0001,'396% saved without drift');
    reports.push('396 % '+length(line.points).toFixed(2)+' m');
   }else if(name==='keyboard'){
    stage='numeric keyboard';
    await place();await tap('#aimLength');await $('#aimMeters').focus();
    const visibleHeight=Math.max(270,Math.round(h*.56));
    await page.setViewportSize({width:w,height:visibleHeight});await reset(320);
    await fill('#aimMeters','1,25');
    const control=await $('#aimMeters').boundingBox();
    assert(control.y>=-1&&control.y+control.height<=visibleHeight+1,'input behind keyboard');
    await tap('#aimApplyLength');await page.setViewportSize({width:w,height:h});await reset(350);
    expectNear(number(await msg('#aimSegment')),1.25,.006,'exact length after keyboard closes');
    await place();await tap('#aimFinish');const line=await save('Clavier');
    expectNear(length(line.points),1.25,.0001,'saved after keyboard closes');
    reports.push('keyboard ok');
   }else if(name==='orientation'){
    stage='orientation change';
    await pinch();await place();await drag(-48,0);await exact('2,50');
    await page.setViewportSize({width:h,height:w});await reset(550);
    assert.equal(await numPoints(),1);expectNear(number(await msg('#aimSegment')),2.5,.006,'rotation preserves pending segment');
    await place();await page.setViewportSize({width:w,height:h});await reset(550);
    assert.equal(await numPoints(),2);await tap('#aimFinish');const line=await save('Orientation');
    expectNear(length(line.points),2.5,.0001,'saved after rotation');
    reports.push('rotation ok');
   }else if(name==='cancel'){
    stage='temporary point, invalid input and cancellation';
    await place();await drag(-37,0);
    await tap('#aimLength');await fill('#aimMeters','500');await tap('#aimApplyLength');
    assert(await visible('#aimMeters'),'out-of-sheet length accepted');assert.equal(await numPoints(),1);
    await page.keyboard.press('Escape');await reset(120);
    if(await visible('#aimMeters'))await page.locator('#aimMeters').evaluate(el=>el.closest('dialog').close());
    await tap('#aimCancel');
    if(await visible('#decisionConfirm'))await tap('#decisionConfirm');
    await $('#aimDock').waitFor({state:'hidden'});assert.equal(await pending(),0,'writes on cancel');
    reports.push('cancel ok');
   }else if(name==='edge'){
    stage='map edges';
    await choose('off');
    for(let i=0;i<3;i++)await drag(Math.floor((await vp()).width*.65),Math.floor((await vp()).height*.65));
    await place();
    for(let i=0;i<3;i++)await drag(-Math.floor((await vp()).width*.65),-Math.floor((await vp()).height*.65));
    await place();
    await tap('#aimFinish');const line=await save('Coins opposés');
    const [a,b]=line.points;expectNear(a.x,0,.001,'left');expectNear(a.y,0,.001,'top');expectNear(b.x,1000,.001,'right');expectNear(b.y,700,.001,'bottom');
    reports.push('edges ok');
   }else if(name==='segment'){
    stage='straight segment';await choose('off');await place();await drag(-38,-24);
    await exact('2,5');await place();const line=await save('Canalisation');
    assert.equal(line.points.length,2);expectNear(length(line.points),2.5,.0001,'straight length');
    assert(Math.abs(line.points[0].y-line.points[1].y)>0.1,'free segment direction was lost');
    reports.push(name+' 2,50 m');
   }else if(name==='calibrate'){
    stage='two endpoints for calibration';await place();await drag(-60,0);
    const paper=await $('#planOverlay').boundingBox();
    await place();
    if(!await visible('#calibrationDialog')&&await visible('#aimFinish'))await tap('#aimFinish');
    await $('#calibrationDialog').waitFor();assert.equal(await pending(),0);
    await fill('#realDistance','5');await tap('#calibrationForm [type="submit"]');
    await page.waitForFunction(()=>window.saves.length===1);await reset(200);
    const s=await page.evaluate(()=>window.saves[0].calibrations['p:1']);
    expectNear(s*1000*60/paper.width,5,.25,'calibration');assert(await visible('#aimDock'),'did not return to selected tool');
    assert.equal(await numPoints(),0,'calibration leaked points');
    reports.push(name+' 5,00 m');
   }else{
    stage='area '+name;
    await place();
    if(name==='rectangle'){
     await drag(-45,-35);await place();
    }else{
     await choose(name==='polygon'?'square':'off');await drag(-47,name==='polygon'?0:-14);await place();await drag(0,-38);await place();
     if(name==='polygon'){await drag(47,0);await place();await tap('#aimFinish');}
    }
    const el=await save('Surface '+name);assert.equal(el.kind,'area');assert.equal(el.points.length,4);
    const [a,b,c,d]=el.points;
    assert(area(el.points)>.001,'empty surface');
    if(name==='rotated'||name==='rectangle'){
     expectNear((b.x-a.x)*(c.x-b.x)+(b.y-a.y)*(c.y-b.y),0,.001,'rectangle angle');
     expectNear(c.x-b.x,d.x-a.x,.001,'rectangle edge x');
     expectNear(c.y-b.y,d.y-a.y,.001,'rectangle edge y');
    }
    reports.push(name+' '+area(el.points).toFixed(2)+' m²');
   }
   assert.deepEqual(errors,[],'page exceptions');
  }catch(e){
   await shot('fail');const info=await overview().catch(()=>({}));
   const err=[label,name,stage,e.message.slice(0,430),errors,info];
   console.error('FAIL',JSON.stringify(err).slice(0,process.env.DEBUGQA?5000:400));failures.push(err);
   if(name==='orientation'||name==='keyboard')await page.setViewportSize({width:w,height:h});if(process.env.STOP)break;
  }
 }
 console.log(label,'map '+minView+'–'+maxView+'px',reports.join(' / '));
 await page.close();
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_BIN, headless:true});
 const pool=[...screens];
 try{await Promise.all(Array.from({length:Number(process.env.JOBS||2)},async()=>{while(pool.length){const [w,h]=pool.shift();await run(browser,w,h);}}));}
 finally{await browser.close();}
 console.log('surfaces',screens.length,'cases',cases.length,'failures',failures.length,'layout/preview warnings',warnings.length);
 if(warnings.length)console.log(JSON.stringify(warnings.slice(0,14)));
 if(failures.length||warnings.length)process.exitCode=1;
})().catch(err=>{console.error(err.message.slice(0,900));process.exitCode=1});
