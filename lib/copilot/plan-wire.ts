// One authenticated response per sheet: length-prefixed UTF-8 metadata,
// then the image as raw JPEG. Never persist this response or its dynamic data.
export const planMediaType='application/vnd.buildtrack.plan-v2';
const prefix='data:image/jpeg;base64,';
const maxJSON=3_000_000;
// The reader's 1.4M character cap includes the entire data URI.
export const maxPlanJPEG=Math.floor((1_400_000-prefix.length)/4)*3;

// Hermes need not provide btoa or accept thousands of variadic arguments.
// Bound the scratch array even for the largest accepted JPEG.
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function imageURI(bytes:Uint8Array) {
  const chunks=[prefix], block:string[]=[];
  for(let i=0;i<bytes.length;i+=3) {
    const a=bytes[i], b=bytes[i+1]??0, c=bytes[i+2]??0;
    block.push(alphabet[a>>2],alphabet[((a&3)<<4)|(b>>4)],
      i+1<bytes.length ? alphabet[((b&15)<<2)|(c>>6)] : '=',
      i+2<bytes.length ? alphabet[c&63] : '=');
    if(block.length===4096) { chunks.push(block.join('')); block.length=0; }
  }
  chunks.push(block.join(''));
  return chunks.join('');
}

function utf8Decoder() {
  if(typeof TextDecoder==='function') {
    try { return new TextDecoder('utf-8',{fatal:true}); }
    catch { /* Older decoders may reject the constructor options. */ }
  }
  return null;
}

function metadata(bytes:Uint8Array,decoder=utf8Decoder()) {
  if(decoder) {
    // A native implementation may ignore the byteOffset of a subarray.
    try {
      const text=decoder.decode(
        bytes.byteOffset===0 && bytes.byteLength===bytes.buffer.byteLength ? bytes : bytes.slice());
      // Some bridges ignore fatal:true and silently replace damaged bytes.
      if(!text.includes('\ufffd'))return text;
    } catch { /* The byte fallback also rejects malformed UTF-8. */ }
  }
  // Escape literal percent signs too: signed URLs must round-trip exactly.
  const chunks:string[]=[], block:string[]=[];
  for(let i=0;i<bytes.length;i++) {
    const x=bytes[i];
    block.push(x<128 && x!==37 ? String.fromCharCode(x) : '%'+x.toString(16));
    if(block.length>=4096 && (i+1===bytes.length || (bytes[i+1]&192)!==128)) {
      chunks.push(decodeURIComponent(block.join('')));
      block.length=0;
    }
  }
  chunks.push(decodeURIComponent(block.join('')));
  return chunks.join('');
}

// Only a missing body reader permits renegotiation. Truncated transfers,
// malformed frames and cancellation must never be treated as missing APIs.
export class PlanBinaryUnavailable extends Error {}

export function canReadPlanBinary() {
  if(typeof Response==='undefined') return false;
  return typeof Response.prototype?.arrayBuffer==='function' ||
    (typeof Response.prototype?.blob==='function' &&
      ((typeof Blob!=='undefined' && typeof Blob.prototype?.arrayBuffer==='function') ||
       (typeof FileReader!=='undefined' && typeof FileReader.prototype?.readAsArrayBuffer==='function')));
}

function unsupported(reason:unknown) {
  return (reason as { name?:string } | null)?.name==='NotSupportedError';
}

function close(blob:Blob) {
  (blob as Blob & {close?:()=>void}).close?.();
}

async function blobBytes(blob:Blob):Promise<ArrayBuffer> {
  if(typeof blob.arrayBuffer==='function') {
    try { return await blob.arrayBuffer(); }
    catch(reason) { if(!unsupported(reason)) throw Error('BODY'); }
  }
  if(typeof FileReader==='undefined' || typeof FileReader.prototype?.readAsArrayBuffer!=='function')
    throw new PlanBinaryUnavailable();
  return new Promise<ArrayBuffer>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(Error('BODY'));
    reader.onerror=reader.onabort=()=>reject(Error('BODY'));
    reader.readAsArrayBuffer(blob);
  });
}

function lengths(bytes:Uint8Array,size:number) {
  if(bytes.length<12 || size<15)throw Error('SHORT');
  const header=new DataView(bytes.buffer,bytes.byteOffset,12);
  const n=header.getUint32(4), m=header.getUint32(8);
  if(header.getUint32(0)!==0x42545032 || !n || n>maxJSON || m<3 || m>maxPlanJPEG || 12+n+m!==size)
    throw Error('FRAME');
  return {n,m};
}

function parse(text:string) {
  const data=JSON.parse(text);
  const part=data?.prepared?.part;
  if(!data?.assetId || data.prepared?.assetId!==data.assetId || data.prepared?.version!==1 ||
      data.prepared.page!==1 || !Array.isArray(part?.images) || part.images.length!==0)throw Error('FRAME');
  return data;
}

function decodeBytes(buffer:ArrayBuffer) {
  const bytes=new Uint8Array(buffer);
  const {n}=lengths(bytes,bytes.length);
  const image=bytes.subarray(12+n);
  if(image[0]!==255||image[1]!==216||image[2]!==255)throw Error('JPEG');
  const data=parse(metadata(bytes.subarray(12,12+n)));
  data.prepared.part.images=[imageURI(image)];
  return data;
}

// React Native keeps fetch blobs in native storage. Read only the header
// and JSON into Hermes and let FileReader encode the JPEG once, natively.
async function section(blob:Blob,start:number,end:number) {
  const part=blob.slice(start,end);
  try {
    const bytes=new Uint8Array(await blobBytes(part));
    if(bytes.length!==end-start)throw Error('FRAME');
    return bytes;
  } finally { close(part); }
}

// A native readAsArrayBuffer may shuttle bytes as Base64, then rebuild
// a second byte array in Hermes. Read UTF-8 directly for the JSON section.
// Validate its encoded byte count without allocating a second copy. An
// ambiguous substitution character needs the original strict byte reader.
function utf8Size(text:string) {
  let n=text.length;
  const wide=/[^\x00-\x7f]/g;
  while(wide.test(text)) {
    const c=text.charCodeAt(wide.lastIndex-1);
    if(c===0xfffd)return;
    if(c>=0xd800 && c<=0xdfff) {
      const low=text.charCodeAt(wide.lastIndex);
      if(c>=0xdc00 || !(low>=0xdc00 && low<=0xdfff))return;
      wide.lastIndex++;
    }
    n+=c<0x800 ? 1 : 2;
  }
  return n;
}

async function nativeMetadata(part:Blob,n:number) {
  const decoder=utf8Decoder();
  if(!decoder && typeof FileReader.prototype?.readAsText==='function') {
    try {
      const text=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>typeof reader.result==='string' ? resolve(reader.result) : reject(Error('BODY'));
        reader.onerror=reader.onabort=()=>reject(Error('BODY'));
        reader.readAsText(part,'utf-8');
      });
      if(utf8Size(text)===n && text.charCodeAt(0)!==0xfeff)return text;
    } catch(reason) {
      if(!unsupported(reason))throw reason;
    }
  }
  // Older runtimes can strip a BOM or replace malformed characters.
  // Read just these bytes from the same blob, never from the server.
  const bytes=new Uint8Array(await blobBytes(part));
  if(bytes.length!==n)throw Error('FRAME');
  return metadata(bytes,decoder);
}

async function nativeJPEG(jpeg:Blob,m:number) {
  const uri=await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>typeof reader.result==='string' ? resolve(reader.result) : reject(Error('BODY'));
    reader.onerror=reader.onabort=()=>reject(Error('BODY'));
    reader.readAsDataURL(jpeg);
  });
  // Older bridges can ignore the slice MIME type. Reuse the same blob
  // locally in that case, never replay the authenticated HTTP request.
  if(!uri.startsWith(prefix))return;
  if(uri.length!==prefix.length+4*Math.ceil(m/3) ||
     (uri.endsWith('==') ? 2 : uri.endsWith('=') ? 1 : 0)!==(3-m%3)%3)throw Error('FRAME');
  if(!uri.startsWith('/9j/',prefix.length))throw Error('JPEG');
  return uri;
}

async function decodeNative(blob:Blob) {
  if(blob.size<15)throw Error('SHORT');
  if(blob.size>maxPlanJPEG+maxJSON+12)throw Error('SIZE');
  const {n,m}=lengths(await section(blob,0,12),blob.size);
  const part=blob.slice(12,12+n,'application/json');
  let jpeg:Blob|undefined;
  try {
    if(part.size!==n)throw Error('FRAME');
    jpeg=blob.slice(12+n,blob.size,'image/jpeg');
    if(jpeg.size!==m)throw Error('FRAME');
    // Keep the shared native storage alive until both readers have stopped,
    // including when one fails synchronously or the text needs a byte check.
    const [info,image]=await Promise.allSettled([
      nativeMetadata(part,n).then(parse),nativeJPEG(jpeg,m)
    ]);
    // An unsupported bridge must never mask a corrupt or aborted sibling.
    if(info.status==='rejected' && !unsupported(info.reason))throw info.reason;
    if(image.status==='rejected' && !unsupported(image.reason))throw image.reason;
    if(info.status==='rejected' || image.status==='rejected' || !image.value)return;
    const data=info.value;
    data.prepared.part.images=[image.value];
    return data;
  } finally {
    try { close(part); } finally { if(jpeg)close(jpeg); }
  }
}

async function readFrame(res:Response) {
  const native=typeof navigator!=='undefined' && navigator.product==='ReactNative' &&
    typeof FileReader!=='undefined' && typeof FileReader.prototype?.readAsDataURL==='function' &&
    typeof FileReader.prototype?.readAsArrayBuffer==='function' && typeof res.blob==='function';
  if(!native && typeof res.arrayBuffer==='function') {
    let buffer:ArrayBuffer;
    try { buffer=await res.arrayBuffer(); }
    catch(reason) {
      if(!unsupported(reason)) throw Error('BODY');
      if(res.bodyUsed) throw new PlanBinaryUnavailable();
      return readBlob(res,false);
    }
    return decodeBytes(buffer);
  }
  try { return await readBlob(res,native); }
  catch(reason) {
    // The native path already has both readers. A bridge failure must
    // never renegotiate JSON and issue another authenticated POST.
    if(native && (reason instanceof PlanBinaryUnavailable || unsupported(reason)))throw Error('BODY');
    throw reason;
  }
}

async function readBlob(res:Response,native:boolean) {
  if(typeof res.blob!=='function') throw new PlanBinaryUnavailable();
  let blob:Blob;
  try { blob=await res.blob(); }
  catch(reason) {
    // The bridge may expose blob() without implementing it. A used or
    // interrupted response must never be consumed twice.
    if(!native || !unsupported(reason) || res.bodyUsed || typeof res.arrayBuffer!=='function')throw reason;
    return decodeBytes(await res.arrayBuffer());
  }
  try {
    if(native && typeof blob.slice==='function' && Number.isSafeInteger(blob.size)) {
      try {
        const data=await decodeNative(blob);
        if(data)return data;
      } catch(reason) {
        if(!unsupported(reason))throw reason;
      }
    }
    return decodeBytes(await blobBytes(blob));
  } finally { close(blob); }
}

export async function decodePlanResponse(res:Response):Promise<any>{
  if(!res.ok || res.headers?.get?.('content-type')?.split(';')[0].trim().toLowerCase()!==planMediaType)
    return res.json();
  if(Number(res.headers.get('content-length'))>maxPlanJPEG+maxJSON+12)throw Error('SIZE');
  try { return await readFrame(res); }
  catch(reason) {
    if(reason instanceof PlanBinaryUnavailable || unsupported(reason)) throw new PlanBinaryUnavailable();
    // A TypeError during binary consumption can also mean a truncated body.
    // Avoid the transport retry used for interruptions of legacy JSON.
    if(reason instanceof TypeError)throw Error('BODY');
    throw reason;
  }
}
