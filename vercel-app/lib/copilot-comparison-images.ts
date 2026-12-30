// The Worker parses and serializes both JPEGs in one invocation. Bound its
// input on the server, without changing any stored image or single-sheet read.
const prefix = 'data:image/jpeg;base64,';
const maxChars = 160_000;

async function overview(value:string):Promise<string|undefined> {
  if(value.length<=maxChars)return value;
  if(value.length>1_400_000 || !value.startsWith(prefix+'/9j/') ||
      !/^[a-zA-Z0-9+/]+={0,2}$/.test(value.slice(prefix.length)))return;
  const bytes=Buffer.from(value.slice(prefix.length),'base64');
  if(bytes.readUInt16BE(bytes.length-2)!==0xffd9)return;
  const {default:sharp}=await import('sharp');
  const options={limitInputPixels:8_388_608,limitInputChannels:4,failOn:'warning' as const,ignoreIcc:true};
  const info=await sharp(bytes,options).metadata();
  if(info.format!=='jpeg'||(info.pages??1)!==1||info.width>4096||info.height>4096)return;
  for(const [edge,quality] of [[1200,74],[1024,70],[864,65]]){
    // Always start from the original. Preserve colour, orientation and the
    // full frame. Do not infer scale or dimensions from the resized raster.
    const data=await sharp(bytes,options).autoOrient().resize({
      width:edge,height:edge,fit:'inside',withoutEnlargement:true,
    }).timeout({seconds:2}).jpeg({quality,mozjpeg:true}).toBuffer();
    const view=prefix+data.toString('base64');
    if(view.length<=maxChars)return view;
  }
}

export async function comparisonOverviews(images:string[]):Promise<string[]|undefined>{
  if(images.length!==2)return images;
  if(!images[0]||!images[1]||images[0]===images[1])return;
  if(images[0].length+images[1].length<=maxChars*2)return images;
  try{
    const [a,b]=await Promise.all(images.map(overview));
    if(a&&b&&a!==b)return [a,b];
  }catch{
    // Never submit an oversized pair, drop a sheet or leak decoder details.
  }
}
