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
if(typeof document!=='undefined'){
  const signal=value=>{document.getElementById('result').textContent=value;globalThis.outcome=value;};
  runScenario('webkit').then(signal,()=>signal('FAIL_WEBKIT'));
}
