// The classifier sees use vocabulary only. Never train it on room codes,
// building names, page titles, coordinates, or the expected inventory.
const neutral=new Set(('a an the le la les l de du des d en et y del los las el and with con avec '+
  'main principal principale primary secondaire secondary guest private prive privee privado privada '+
  'number numero num no king queen twin double simple standard deluxe accessible pmr ada').split(' '));
export function spaceWords(label:string){
  const words=label.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
    .replace(/\b(?:guest ?|twin |king |queen |single |double )room\b/g,'bedroom')
    .replace(/\bopen[ -]plan\b/g,'openplan')
    .replace(/\bs\s*\.\s*s\b/g,'sanitario')
    .replace(/\bw\s*\.\s*c\b/g,'wc')
    .replace(/\b[a-z]{0,3}\d+[a-z]?\b/g,' ').split(/[^a-z]+/).filter(w=>w.length>=2&&!neutral.has(w));
  const tokens=new Set(['bias']);
  if(words.length===1&&words[0]==='sala')tokens.add('u_sala');
  for(const [index,w] of words.entries()){
    if(!['room','salle','sala','cuarto','local','piece','area','zone','espacio'].includes(w))tokens.add('w_'+w);
    if(index)tokens.add('p_'+words[index-1]+'_'+w);
  }
  return [...tokens];
}
