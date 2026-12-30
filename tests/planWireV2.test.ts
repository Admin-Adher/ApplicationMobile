import {describe,it,expect} from 'vitest';
import {planFrame} from '../vercel-app/lib/plan-wire-server';
import {planMediaType,decodePlanResponse} from '../lib/copilot/plan-wire';
const req=new Request('https://reader.invalid',{headers:{Accept:planMediaType}});
function sheet(n=8192){
 const pixels=Buffer.alloc(n,255);pixels[1]=216;
 return {assetId:'asset',planPins:[{title:'Étage • pièce №1'}],catalog:{name:'建築'},prepared:{
   page:1,version:1,assetId:'asset',part:{images:['data:image/jpeg;base64,'+pixels.toString('base64')],pages:[],analysis:{features:[]}}
 }};
}
describe('negotiated plan transport',()=>{
 it.each([3,6143,6144,6145,1000000,1049982])('round-trips JPEG bytes and Unicode with size %d',async n=>{
  const data=sheet(n),r=planFrame(req,data,{})!;
  expect(r.headers.get('cache-control')).toBe('private, no-store');
  expect(await decodePlanResponse(r)).toEqual(data);
 });
 it('respects the full image URI limit before framing a JPEG',()=>{
  expect(planFrame(req,sheet(1049983),{})).toBeUndefined();
 });
 it('supports existing readers and JSON errors',async()=>{
  expect(planFrame(new Request('https://reader.invalid'),sheet(),{})).toBeUndefined();
  expect(await decodePlanResponse(Response.json({code:'FORBIDDEN'},{status:403}))).toEqual({code:'FORBIDDEN'});
  expect(planFrame(req,{...sheet(),assetId:'other'},{})).toBeUndefined();
 });
 it('rejects partial, oversized and misaligned binary responses',async()=>{
  const wire=new Uint8Array(await planFrame(req,sheet(),{})!.arrayBuffer());
  for(const frame of [wire.slice(0,11),wire.slice(0,-1),wire.slice(1),wire.fill(255,4,8)])
   await expect(decodePlanResponse(new Response(frame,{headers:{'Content-Type':planMediaType}}))).rejects.toThrow();
 });
});
