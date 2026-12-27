import React from 'react';
import {registerRootComponent} from 'expo';
import {Image, Text, View, Pressable} from 'react-native';
import {planMediaType, decodePlanResponse, canReadPlanBinary} from '../../lib/copilot/plan-wire';
import {planImageLayout} from '../../lib/copilot/plan-image-layout';
import {comparisonRead} from '../../lib/copilot/comparison-read';


function requireTest(value) {
  if(!value) throw Error('Unexpected plan response');
}
function Drawing({sheet,ready,fail}) {
  const size=React.useMemo(planImageLayout,[]);
  function decoded(ratio) {
    if(ratio===undefined) return;
    if(Math.abs(ratio-1.6)<0.02) ready();
    else fail();
  }
  return <Image source={{uri:sheet.images[0]}} resizeMode="contain" style={{width:256,height:160}}
    onLayout={e=>{const {width,height}=e.nativeEvent.layout; decoded(size.layout(sheet,width,height));}}
    onLoad={e=>{const {width,height}=e.nativeEvent.source; decoded(size.decoded(sheet,width,height));}}
    onError={fail}/>;
}
async function read(id,signal,revoked=false) {
  requireTest(canReadPlanBinary());
  const res=await fetch('http://127.0.0.1:18761/'+id,{method:'POST',signal,body:'{}',
    headers:{Accept:planMediaType,'X-BuildTrack-Compare':id==='B'?'1':'0'}});
  if(revoked) {
    requireTest(res.status===403 && (await res.text())==='');
    return;
  }
  requireTest(res.status===200 && res.headers.get('content-type')===planMediaType);
  const data=await decodePlanResponse(res);
  requireTest(data.assetId==='asset-'+id && data.plans.length===2);
  if(id==='A') requireTest(data.pins.length===1 && data.pins[0].id==='repère-A' && data.plans[0].name==='Étage A');
  else requireTest(data.pins.length===0 && data.plans.every(p=>!('name' in p)));
  return data.prepared.part;
}
function Fixture(){
  const [status,set]=React.useState('OPEN');
  const [a,left]=React.useState(null), [b,right]=React.useState(null);
  const failed=error=>{console.error('Fixture failure',error?.message||error?.nativeEvent?.error||status);set('FAILED');};
  const slot=React.useMemo(()=>comparisonRead((choice,controller,current)=>{
    read('B',controller.signal).then(result=>{
      requireTest(current() && result.images[0]!==choice.images[0]);
      const {comparePlans}=require('../../lib/copilot/plan-intelligence');
      const diff=comparePlans(choice.features,result.features);
      requireTest(diff.common===1 && diff.moved.length===1 && !diff.added.length && !diff.removed.length);
      right(result);
    }).catch(failed);
  }),[]);
  async function press(){
    set('LOADING');
    try {
      if(status==='OPEN') left(await read('A'));
      else if(status==='COMPARE') slot.begin(a);
      else if(status==='REVOKE') {
        slot.cancel();
        left(null);right(null);
        await read('A',undefined,true);
        set('DENIED');
      }
    } catch (error) {failed(error);}
  }
  return <View style={{flex:1,paddingTop:70,alignItems:'center',backgroundColor:'white'}}>
    <Text>BuildTrack · V3 · synthetic test</Text>
    {a && <Drawing sheet={a} ready={()=>set('COMPARE')} fail={failed}/>}
    {b && <Drawing sheet={b} ready={()=>set('REVOKE')} fail={failed}/>}
    {status==='REVOKE' && <Text>ONE MOVED</Text>}
    <Pressable onPress={press} disabled={!['OPEN','COMPARE','REVOKE'].includes(status)}
      accessible accessibilityRole="button" testID={"V3_"+status} accessibilityLabel={status} style={{padding:18}}><Text style={{color:'#141414',fontSize:18}}>{status}</Text></Pressable>
  </View>;
}
registerRootComponent(Fixture);
