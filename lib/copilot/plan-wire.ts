// One authenticated response per sheet: length-prefixed UTF-8 metadata,
// then the image as raw JPEG. Never persist this response or its dynamic data.
export const planMediaType='application/vnd.buildtrack.plan-v2';
const prefix='data:image/jpeg;base64,';
const maxJSON=3_000_000;
// The reader's 1.4M character cap includes the entire data URI.
export const maxPlanJPEG=Math.floor((1_400_000-prefix.length)/4)*3;
function imageURI(bytes:Uint8Array) {
  // Chunk sizes divisible by three prevent internal Base64 padding.
  const chunks=[prefix];
  for(let i=0;i<bytes.length;i+=6144)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+6144))));
  return chunks.join('');
}

export async function decodePlanResponse(res:Response):Promise<any>{
  if(!res.ok || res.headers?.get?.('content-type')?.split(';')[0]!==planMediaType)
    return res.json();
  if(Number(res.headers.get('content-length'))>maxPlanJPEG+maxJSON+12)throw Error('SIZE');
  const bytes=new Uint8Array(await res.arrayBuffer());
  if(bytes.length<15)throw Error('SHORT');
  const header=new DataView(bytes.buffer,bytes.byteOffset,12);
  const n=header.getUint32(4), m=header.getUint32(8);
  if(header.getUint32(0)!==0x42545032 || !n || n>maxJSON || m<3 || m>maxPlanJPEG || 12+n+m!==bytes.length)
    throw Error('FRAME');
  const image=bytes.subarray(12+n);
  if(image[0]!==255||image[1]!==216||image[2]!==255)throw Error('JPEG');
  const data=JSON.parse(new TextDecoder().decode(bytes.subarray(12,12+n)));
  const part=data?.prepared?.part;
  if(!data?.assetId || data.prepared?.assetId!==data.assetId || data.prepared?.version!==1 ||
      data.prepared.page!==1 || !Array.isArray(part?.images) || part.images.length!==0)throw Error('FRAME');
  part.images=[imageURI(image)];
  return data;
}
