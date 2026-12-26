import { planMediaType, maxPlanJPEG } from '../../lib/copilot/plan-wire';
import type { Row } from './copilot-data';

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
  return new Response(wire,{headers:{...headers,'Content-Type':planMediaType,'Cache-Control':'private, no-store',Vary:'Accept, Authorization'}});
}
