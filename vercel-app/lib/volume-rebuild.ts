import type { SheetPixels } from '../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, PlanMemory } from '../../lib/copilot/plan-intelligence';
import { usableRaster } from '../../lib/copilot/plan-page-cache';
import { parseElevation, type FloorElevation } from '../app/web/plan-reserve-workspace/volume-elevation';
import type { VolumeLevel } from '../app/web/plan-reserve-workspace/volume-geometry';
import { evaluateShapes, workFor } from '../app/web/plan-reserve-workspace/volume-shape-evaluation';
import { fromMask } from '../app/web/plan-reserve-workspace/volume-share';
import { sheetGeometry } from '../app/web/plan-reserve-workspace/volume-source';
import type { Sample } from './volume-community';
import { kinds } from './volume-shape-kinds';

export type VolumeRebuildInput = {
  analysis: PlanAnalysis;
  image: string;
  memory: PlanMemory;
  sheet: {planId:string; projectId:string; assetId:string; owner:string};
  masks: {collective:number; unit:number; detached:number};
  models: Sample[];
  elevation: FloorElevation | null;
};

// Node only. Keep the decoder outside the browser's geometry dependency tree.
async function decodeJPEG(jpeg:Buffer):Promise<SheetPixels> {
  const {default:sharp}=await import('sharp');
  const {data,info}=await sharp(jpeg,{limitInputPixels:4_000_000,failOn:'error'})
    .toColourspace('srgb').ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const {width,height}=info;
  if(info.channels!==4||data.length!==width*height*4)throw Error('RASTER');
  const bytes=data.byteOffset%4?Uint8Array.from(data):data;
  return {width,height,pixels:new Uint32Array(bytes.buffer,bytes.byteOffset,width*height)};
}

// The prepared layer and all feedback must come from the same authorized
// snapshot. This function never resolves an asset, URL, session or local vote.
export async function rebuildVolume(
  input:VolumeRebuildInput, decode:(jpeg:Buffer)=>Promise<SheetPixels>=decodeJPEG,
):Promise<VolumeLevel> {
  const {analysis,image,memory,sheet,masks,models}=input;
  if(!usableRaster(image,1,1))throw Error('RASTER');
  const encoded=image.slice('data:image/jpeg;base64,'.length);
  const jpeg=Buffer.from(encoded,'base64');
  if(jpeg.toString('base64')!==encoded)throw Error('RASTER');
  const elevation=input.elevation===null?null:parseElevation(input.elevation);
  if(elevation===undefined)throw Error('ELEVATION');
  if(![masks.collective,masks.unit,masks.detached].every(n=>Number.isInteger(n)&&n>=0&&n<=255))
    throw Error('MASK');
  // Only aggregated, quantized models returned by the shared shape reader.
  const counts=new Map<Sample['kind'],number>();
  if(!Array.isArray(models)||models.length>2*kinds.length)throw Error('MODEL');
  for(const sample of models){
    if(!sample||!kinds.includes(sample.kind)||!Array.isArray(sample.values)||sample.values.length!==24||
      !sample.values.every(n=>Number.isInteger(n)&&n>=4&&n<=244&&n%16===4))throw Error('MODEL');
    const count=(counts.get(sample.kind)??0)+1;
    if(count>2)throw Error('MODEL');
    counts.set(sample.kind,count);
  }
  const raster=await decode(jpeg);
  const {width:w,height:h,pixels}=raster;
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<32||h<32||Math.max(w,h)>2400||
    w*h>4_000_000||pixels.length!==w*h||!(Math.abs(w*analysis.height/h/analysis.width-1)<.003))
    throw Error('RASTER');

  const {projectId,planId,assetId,owner}=sheet;
  const {level,study}=await sheetGeometry({projectId,planId,revision:'',page:1,label:''},
    analysis,memory,[],'fr',assetId,undefined,owner,{raster,hints:family=>fromMask(masks[family])});
  if(!study||!level.quality)throw Error('EMPTY');
  const result:VolumeLevel={...level,id:'level',quality:{report:level.quality.report}};
  delete result.texture;
  if(models.length){
    const {rooms}=study();
    const {added}=evaluateShapes(workFor(raster,level,rooms,models));
    for(const item of added){
      if(item.kind==='islands')result.kitchens=[...result.kitchens??[],item.kitchen];
      else result[item.kind]=[...result[item.kind]??[],item.quad];
    }
  }
  return elevation?{...result,elevation,ceilingMeters:elevation.ceiling}:result;
}
