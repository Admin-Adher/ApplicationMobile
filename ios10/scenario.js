async function runScenario(mode) {
  const full=mode==='webkit';
  const copilot=name=>modules['lib/copilot/'+name+'.ts'];
  const {decodePlanResponse,planMediaType}=copilot('plan-wire');
  const {preparedPart}=copilot('prepared-plan');
  const {comparePlans}=copilot('plan-intelligence');
  const {comparisonRead}=copilot('comparison-read');
  const {comparisonRows}=copilot('planListWindow');
  const {openPlan}=modules['vercel-app/app/web/copilot/plan-document.ts'];
  const assert=(ok,label)=>{if(!ok)throw Error(label);};
  async function rejects(work,message){
    try{await work();}catch(e){if(!message||e.message===message)return;}
    throw Error('Expected refusal');
  }
  const bytes=id=>new Uint8Array(samples[id]);
  const response=arr=>mode==='core'?{ok:true,headers:{get:name=>name==='content-type'?planMediaType:null},
    arrayBuffer:async()=>arr.buffer}:new Response(arr,{headers:{'Content-Type':planMediaType}});
  const parts={};
  for(const id of ['A','B']){
    const data=await decodePlanResponse(response(bytes(id)));
    const part=preparedPart(data.prepared,id,data.assetId,1);
    assert(part?.analysis.features[0].label==='Évier'&&part.pageCount===1,'UTF-8');
    assert(!preparedPart(data.prepared,id,'other',1)&&!preparedPart(data.prepared,id,data.assetId,2)
      &&!preparedPart(data.prepared,'other',data.assetId,1),'Scope');
    parts[id]=part;
    if(full){
      // Exercise the same native binary branch against this engine's own
      // Blob and FileReader. This is a bridge simulation, not React Native.
      const native=await modules.bridge.decodePlanResponse(response(bytes(id)));
      assert(native.prepared.part.images[0]===part.images[0],'FileReader');
      assert(native.assetId===data.assetId,'Native binding');
    }
  }
  await rejects(()=>decodePlanResponse(response(bytes('A').slice(0,-1))));
  const corrupt=bytes('A');corrupt[0]=0;
  await rejects(()=>decodePlanResponse(response(corrupt)));
  function compare(a,b){
    const diff=comparePlans(a.analysis.features,b.analysis.features);
    assert(diff.common===1&&diff.moved.length===1&&diff.moved[0].from.label==='Prise'
      &&diff.removed.length===1&&diff.removed[0].label==='Vanne'
      &&diff.added.length===1&&diff.added[0].label==='Lampe','Comparison');
    const rows=comparisonRows(diff,false,{added:'Ajout',removed:'Retrait',moved:'Déplacement'});
    assert(rows.length===6&&rows[1].to.id==='B-Prise'&&rows[3].side==='A'&&rows[5].side==='B','Rows');
  }
  compare(parts.A,parts.B);
  if(mode==='core')return 'PASS_CORE';
  const starts=[];
  const choices=comparisonRead((choice,controller,current)=>starts.push({choice,controller,current}));
  const first={id:'B'};
  choices.begin(first);choices.begin(first);choices.begin({id:'B'});
  assert(starts.length===2&&!starts[0].current()&&starts[0].controller.signal.aborted&&starts[1].current(),'Cancel');
  choices.cancel();assert(!starts[1].current()&&starts[1].controller.signal.aborted,'Revoke');

  // A real picker selection may be claimed exactly once. No original URL,
  // account, storage handle or API endpoint exists outside the fixture.
  const owner='fixture',projectId='test',origin='https://synthetic.invalid';
  const headers={Authorization:'fixture-only','X-BuildTrack-Client':'ios','X-BuildTrack-Media-Protocol':'1'};
  const {planSelection}=copilot('planSelection');
  let sent,finish,calls=0;
  const picker=planSelection(owner,projectId,'fr',origin,()=>owner,async()=>headers,
    async (url,init)=>{calls++;sent={url,init};return new Promise(resolve=>{finish=resolve;});});
  const plan={id:'A',fileType:'pdf',uri:'btmedia://asset-A',chantierId:projectId};
  picker.select({...plan,deletedAt:'removed'});picker.select(plan);picker.select(plan);
  await Promise.resolve();
  assert(calls===1&&sent.url===origin+'/api/copilot/file'&&sent.init.headers['X-BuildTrack-Plan-Catalog']==='1','Picker');
  const init={...sent.init,signal:new AbortController().signal};
  const claimed=picker.take(owner,sent.url,init);
  assert(claimed&&!picker.take(owner,sent.url,init),'Claim');
  finish(await decodePlanResponse(response(bytes('A'))));
  assert((await claimed).assetId==='asset-A','Selected asset');
  picker.cancel();

  let reads=0,deny=false;
  const original=globalThis.fetch;
  globalThis.fetch=async (url,init)=>{
    reads++;
    assert(url==='/api/copilot/file'&&init.method==='POST'&&init.redirect==='error'&&init.cache==='no-store','Transport');
    const h=new Headers(init.headers),item=JSON.parse(init.body);
    const id=item.planId;
    assert(item.projectId===projectId&&item.task==='plan'&&item.lang==='fr'&&['A','B'].includes(id),'Input');
    assert(h.get('accept')===planMediaType&&h.get('x-buildtrack-prepared')==='1'
      &&h.get('x-buildtrack-plan-reviews')==='1'&&h.get('x-buildtrack-client')==='web','Headers');
    assert(h.get('x-buildtrack-plan-catalog')===(id==='A'?'1':null)
      &&h.get('x-buildtrack-compare')===(id==='B'?'1':null),'Modes');
    return deny?new Response(null,{status:403}):response(bytes(id));
  };
  try{
    async function read(id,signal=new AbortController().signal){
      const input={task:'plan',projectId,planId:id,lang:'fr',page:1};
      const h={'X-BuildTrack-Client':'web','X-BuildTrack-Media-Protocol':'1'};
      let catalog,opened=0,count;
      const doc=await openPlan(input,h,signal,id==='A'?data=>{catalog=data;}:undefined,owner,
        (assetId,layer,initial)=>{
          assert(assetId==='asset-'+id&&layer.planPins[0].id==='pin-'+id,'File scope');
          const scope={...input,assetId,pinLinks:true,roomExamples:true};
          assert(initial?.(owner,scope)?.version===1&&!initial(owner,scope),'Reviews');
          opened++;
        },undefined,undefined,id==='B'?'comparison':undefined);
      assert(opened===1&&(id==='A'?catalog.plans.length===2:!catalog),'Catalog');
      const page=await doc(1,signal,n=>{count=n;});
      assert(page.page===1&&count===1&&page.image===parts[id].images[0],'Preview');
      await rejects(()=>page.prepare({...input,projectId:'wrong'}),'INPUT');
      if(full){
        const image=new Image();image.src=page.image;await image.decode();
        assert(image.naturalWidth===96&&image.naturalHeight===64,'Dimensions');
        const canvas=document.createElement('canvas');canvas.width=96;canvas.height=64;
        document.body.appendChild(canvas);
        const context=canvas.getContext('2d');context.drawImage(image,0,0);
        const black=(x,y)=>context.getImageData(x,y,1,1).data[0]<80;
        assert(black(17,17)&&black(id==='A'?29:37,47)&&!black(id==='A'?37:29,47),'Pixels');
      }
      return page;
    }
    const a=await read('A'),b=await read('B');
    compare(a,b);
    assert(reads===2,'Extra requests');
    const ctl=new AbortController();ctl.abort();
    await rejects(()=>read('A',ctl.signal));assert(reads===2,'After cancellation');
    deny=true;await rejects(()=>read('A'),'FORBIDDEN');assert(reads===3,'Denial replay');
  }finally{globalThis.fetch=original;}
  return full?'PASS_WEBKIT':'PASS_NODE';
}

// A loopback-only run against the same 19 pinned sources. Keep credentials
// and origin selection out of the page, including its error output.
async function runLocalProbe(){
  const check=ok=>{if(!ok)throw Error('PROBE');};
  check(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[A-Za-z0-9_-]{1,128}\/(mac|ios)\/$/.test(location.href));
  const original=globalThis.fetch;
  const local=async(path,init={})=>{
    check(['scope','sync','file','metric','painted'].includes(path));
    const response=await original.call(globalThis,path,{...init,cache:'no-store',mode:'same-origin',
      credentials:'omit',referrerPolicy:'origin',redirect:'error'});
    check(response.ok&&!response.redirected&&response.url===new URL(path,location.href).href);
    return response;
  };
  const post=(path,data,signal)=>local(path,{method:'POST',signal,
    headers:{'content-type':'application/json'},body:JSON.stringify(data)});
  const {owner,projectId,plans,count}=await (await local('scope')).json();
  const id=x=>typeof x==='string'&&x.length>0&&x.length<=255&&x.trim()===x;
  check(id(owner)&&id(projectId)&&Array.isArray(plans)&&plans.every(id)&&new Set(plans).size===plans.length);
  check((count===75&&plans.length===35)||(count===2&&plans.length===2&&plans[0]==='A'&&plans[1]==='B'));

  const copilot=name=>modules['lib/copilot/'+name+'.ts'];
  const {planMediaType}=copilot('plan-wire');
  const {locateWithPins,comparisonFeatures,comparePlans}=copilot('plan-intelligence');
  const {comparisonRows,featureCounts}=copilot('planListWindow');
  const {openPlan}=modules['vercel-app/app/web/copilot/plan-document.ts'];
  const {beginReaderTurn}=modules['vercel-app/lib/plan-read-priority.ts'];
  const panel=document.createElement('main');
  document.body.appendChild(panel);
  const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  function visible(element){
    const box=element.getBoundingClientRect();
    check(document.visibilityState==='visible'&&box.width>0&&box.height>0&&box.top>=0&&box.left>=0&&
      box.bottom<=innerHeight&&box.right<=innerWidth&&
      document.elementFromPoint(box.left+box.width/2,box.top+box.height/2)===element);
  }
  async function paint(source,text){
    const image=new Image();
    check(source.startsWith('data:image/jpeg;base64,'));
    image.src=source;
    await image.decode();
    check(image.naturalWidth>0&&image.naturalHeight>0);
    const scale=Math.min((innerWidth-32)/image.naturalWidth,innerHeight*0.32/image.naturalHeight);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.floor(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.floor(image.naturalHeight*scale));
    const context=canvas.getContext('2d');
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const label=document.createElement('div');
    label.textContent=text;
    panel.append(canvas,label);
    await frame();await frame();
    visible(canvas);visible(label);
    // Verify that the decoded bitmap reached the visible drawing surface.
    const pixels=context.getImageData(0,0,canvas.width,canvas.height).data;
    let low=255,high=0;
    for(let i=0;i<pixels.length;i+=4){
      if(pixels[i+3]!==255)continue;
      low=Math.min(low,pixels[i],pixels[i+1],pixels[i+2]);
      high=Math.max(high,pixels[i],pixels[i+1],pixels[i+2]);
      if(high-low>4)break;
    }
    check(high-low>4);
  }

  let pending=null,reads=0,validated=0;
  globalThis.fetch=async (url,init)=>{
    const task=pending;
    check(task&&!task.requested&&!task.synced&&url==='/api/copilot/file'&&init.method==='POST'&&
      init.redirect==='error'&&init.cache==='no-store'&&init.signal===task.signal);
    const item=JSON.parse(init.body),h=new Headers(init.headers);
    check(Object.keys(item).sort().join(',')==='lang,planId,projectId,task'&&item.projectId===projectId&&
      item.planId===task.planId&&item.task==='plan'&&item.lang==='fr'&&h.get('accept')===planMediaType&&
      h.get('content-type')==='application/json'&&h.get('x-buildtrack-prepared')==='1'&&
      h.get('x-buildtrack-plan-reviews')==='1'&&h.get('x-buildtrack-client')==='web'&&
      h.get('x-buildtrack-media-protocol')==='1'&&!h.has('authorization')&&!h.has('cookie')&&
      h.get('x-buildtrack-plan-catalog')===(task.compare?null:'1')&&
      h.get('x-buildtrack-compare')===(task.compare?'1':null));
    task.requested=true;
    reads++;
    const response=await local('file',init);
    check(response.status===200&&response.headers.get('content-type')?.split(';')[0]===planMediaType);
    return response;
  };

  async function measure(planId,first){
    const compare=!!first,kind=compare?'site_plans':'reserves';
    const control=new AbortController(),signal=control.signal;
    const turn=beginReaderTurn();
    const task={planId,compare,signal,requested:false,synced:false};
    check(!pending);
    pending=task;
    async function read(){
      let catalog,memory,asset,opened=0;
      const input={task:'plan',projectId,planId,lang:'fr',page:1};
      const headers={'X-BuildTrack-Client':'web','X-BuildTrack-Media-Protocol':'1'};
      const doc=await openPlan(input,headers,signal,compare?undefined:value=>{catalog=value;},owner,
        (assetId,layer,initial)=>{
          opened++;
          asset=assetId;
          const scope={...input,assetId,pinLinks:true,roomExamples:true};
          memory=initial?.(owner,scope);
          check(memory&&Array.isArray(memory.revisions)&&!initial(owner,scope));
        },undefined,undefined,compare?'comparison':undefined);
      check(opened===1&&task.requested);
      if(!compare){
        check(catalog?.plans?.length===count);
        const ids=new Set(catalog.plans.map(p=>p.id));
        check(ids.size===count&&plans.every(id=>ids.has(id)));
      }
      let pages;
      const page=await doc(1,signal,n=>{pages=n;});
      check(page.page===1&&pages>=1&&page.assetId===asset&&Array.isArray(page.analysis?.features));
      if(!compare){
        const {features,pinRooms}=locateWithPins(page.analysis,memory,page.planPins??[]);
        const groups=featureCounts(features);
        check(pinRooms.length===(page.planPins??[]).length&&
          [...groups.values()].reduce((a,b)=>a+b,0)===features.length);
        panel.replaceChildren();
        await paint(page.image,features.length+' éléments · '+groups.size+' groupes · '+pinRooms.length+' repères');
        turn.ready();
        return features;
      }
      const other=comparisonFeatures(page.analysis,memory);
      const diff=comparePlans(first,other);
      const rows=comparisonRows(diff,false,{added:'Ajouts',removed:'Retraits',moved:'Modifiés'});
      const titles=rows.filter(r=>r.title).map(r=>r.title);
      check(titles.length===3&&rows.length===3+diff.added.length+diff.removed.length+diff.moved.length&&
        diff.common+diff.moved.length+diff.removed.length===first.filter(f=>!f.axis).length&&
        diff.common+diff.moved.length+diff.added.length===other.filter(f=>!f.axis).length);
      await paint(page.image,titles.join(' / '));
      check(panel.querySelectorAll('canvas').length===2);
      visible(panel.querySelector('canvas'));
      turn.ready();
    }
    try{
      const started=performance.now();
      const sync=post('sync',{kind},signal).then(response=>response.json()).then(data=>{
        check(task.requested&&data.kind===kind&&data.count===(compare?80:942));
        task.synced=true;
      });
      // Measure image and results through two visible animation frames.
      // Wait for sync validation separately so it cannot inflate this time.
      const [result]=await Promise.all([read().then(async features=>{
        const ms=Math.max(1,Math.ceil(performance.now()-started));
        const receipt=await post('painted',{index:Math.floor(validated/2)+1,mode:compare?'compare':'open',ms},signal);
        check((await receipt.json()).ok===true);
        return {features,ms};
      }),sync]);
      check(task.synced&&task.requested);
      validated++;
      return result;
    }finally{
      control.abort();turn.close();pending=null;
    }
  }

  try{
    for(let i=0;i<plans.length;i++){
      const left=await measure(plans[i]);
      const right=await measure(plans[(i+1)%plans.length],left.features);
      check(reads===2*(i+1)&&validated===reads);
      const receipt=await post('metric',{index:i+1,open:left.ms,compare:right.ms,plans:count,overlap:true});
      check((await receipt.json()).ok===true);
    }
    check(reads===plans.length*2&&validated===reads);
    return 'PASS_WEBKIT';
  }finally{
    panel.remove();
    globalThis.fetch=original;
  }
}
if(typeof document!=='undefined'){
  const signal=value=>{document.getElementById('result').textContent=value;globalThis.outcome=value;};
  (localProbe?runLocalProbe():runScenario('webkit')).then(signal,()=>signal('FAIL_WEBKIT'));
}
