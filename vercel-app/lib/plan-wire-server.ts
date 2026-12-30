import { gzipSync } from 'node:zlib';
import { planMediaType, maxPlanJPEG } from '../../lib/copilot/plan-wire';
import type { Row } from './copilot-data';

// Only opt in on an explicit gzip offer. Ambiguous or malformed weights
// keep the existing identity response, including gzip;q=0 with a wildcard.
function acceptsGzip(request:Request) {
  const offers=(request.headers.get('accept-encoding')??'').split(',')
    .map(value=>value.trim()).filter(value=>/^gzip\b/i.test(value));
  if(offers.length!==1)return false;
  const weight=/^gzip(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(offers[0]);
  return !!weight && Number(weight[1]??1)>0;
}

// A byte-for-byte lossless representation. Unsupported or oversized pages
// use the existing JSON response; negotiation never changes authorization.
export function planFrame(request:Request,data:Row,headers:Record<string,string>) {
  if(request.headers.get('accept')!==planMediaType) return;
  const item=data.prepared,part=item?.part,prefix='data:image/jpeg;base64,';
  if(item?.version!==1 || item?.page!==1 || !data.assetId || data.assetId!==item.assetId ||
    part?.images?.length!==1 || !part.images[0]?.startsWith(prefix+'/9j/')) return;
  const pixels=Buffer.from(part.images[0].slice(prefix.length),'base64');
  if(pixels.length>maxPlanJPEG || prefix+pixels.toString('base64')!==part.images[0])return;
  const meta=Buffer.from(JSON.stringify({...data,prepared:{...item,part:{...part,images:[]}}}));
  if(meta.length>3_000_000) return;
  const wire=new Uint8Array(12+pixels.length+meta.length);
  const head=new DataView(wire.buffer);
  head.setUint32(0,0x42545032);
  head.setUint32(4,meta.length);
  head.setUint32(8,pixels.length);
  wire.set(meta,12);wire.set(pixels,12+meta.length);
  const split=typeof data.sheet==='string' && /^[a-f0-9]{64}$/.test(data.sheet) &&
    process.env.VERCEL_ENV==='preview' && process.env.VERCEL_GIT_COMMIT_REF==='perf/mobile-drawing-refresh-pressure' &&
    request.headers.get('x-buildtrack-client')==='web' && request.headers.get('x-buildtrack-split')==='1';
  const responseHeaders=new Headers(headers);
  responseHeaders.set('Content-Type',planMediaType);
  responseHeaders.set('Cache-Control','private, no-store');
  responseHeaders.append('Vary',split?'Accept, Authorization, Accept-Encoding':'Accept, Authorization');
  // JPEG is already compressed. Only spend CPU for substantial metadata,
  // and keep gzip only when the complete transmitted frame actually shrinks.
  if(split && meta.length>=4096 && acceptsGzip(request)) {
    const packed=gzipSync(wire,{level:1});
    if(packed.length+1024<=wire.length) {
      responseHeaders.set('Content-Encoding','gzip');
      responseHeaders.delete('Content-Length');
      return new Response(new Uint8Array(packed),{headers:responseHeaders});
    }
  }
  return new Response(wire,{headers:responseHeaders});
}
