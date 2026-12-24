import { technicalSelection } from '../../lib/copilot/plan-technical-labels';
import type { Input,Result,PlanPin } from '../../lib/copilot/contracts';
import { sectorSummary,locateWithPins,roomTranslation,type PinRoom,type PlanMemory,type Point,type PlanFeature } from '../../lib/copilot/plan-intelligence';
import { fold,terms,relevance } from '../../lib/copilot/retrieval';
import { axisKey, planFeatureView } from '../../lib/copilot/plan-axis-view';
import { issueNumbers } from './copilot-plan';
import { say } from './copilot-evidence';

const groups=[
  'salle de bains|salle de bain|bathroom|bano|sdb','reception|recepcion','vestibule|vestibulo|lobby',
  'douche|ducha|shower','exterieur|outdoor|exterior','interieur|indoor|interior',
  'principal|master|main|principal','piscine|piscina|pool','cuisine|kitchen|cocina',
  'chambre|chambres|habitacion|bedroom|bedrooms|dormitorio','terrasse|terraza|terrace','passage|connector|conector','dressing|closet|vestidor','couloir|corridor|pasillo',
  'gaine|duct|conducto','mur|wall|muro|pared','maçonnerie|mamposteria|masonry',
  'plafond|cielo|ceiling','incendie|incendio|fire|fuego','coupe feu|fire rated|cortafuego',
  'eau|water|agua','electrique|electrico|electrical','drainage|drenaje','prise|outlet|tomacorriente',
  'urinoir|urinal|mingitorio|orinal','wc|inodoro|toilet','grille|grille|rejilla','surface|area|superficie',
  'equipement|equipo|equipment','ventilation|ventilacion','climatisation|hvac|acondicionado',
  'debit|airflow|caudal','detection|detector','legende|legend|leyenda',
].map(g=>g.split('|').map(fold));
const has=(text:string,word:string)=>!!word&&(' '+text+' ').includes(' '+word+' ');
function expand(question:string){
  return [question,...groups.filter(g=>g.some(w=>has(question,w))).flat()].join(' ');
}
const round=(n:number)=>Math.round(n*100)/100;
const xy=(p:Point)=>({x:p.x,y:p.y});
const labelPoint=(f:PlanFeature)=>({...xy(f),label:f.label});

// In “the shower in bedroom 42”, bedroom 42 identifies the unit.
// Treat only the requested subspace as a location. A missing subspace
// must not fall through to a pin on the bed or to another unit.
function roomSubject(q:string){
  const nested=q.match(/\b(?:de|dans|pour|en|of|in|for) (?:la |l |the )?(?:chambre|habitacion|dormitorio|bedroom|room) (?:n |no |numero |number )?(\d+[a-z]?)\b/);
  const unit=nested||q.match(/\b(?:chambre|habitacion|dormitorio|bedroom|room) (?:n |no |numero |number )?(\d+[a-z]?)\b/);
  if(!unit)return;
  const subject=q.replace(unit[0],' ').replace(/ +/g,' ').trim();
  if(!/\b(salle de bain[s]?|sdb|bathroom|bano|wc|toilet|inodoro|douche|shower|ducha|terrasse|terrace|terraza|couloir|corridor|pasillo|passage|connector|conector)\b/.test(subject))return;
  if(!nested && /\b(et|and|y|or)\b/.test(q))return;
  return {id:unit[1],terms:expand(subject)};
}

// French inversion can look like grid Y or the Spanish conjunction "y".
// Keep a standalone Y searchable and stop code lists at the verb.
const frenchInversion=/\by\s+a(?:[\s\u2010-\u2015-]+t)?[\s\u2010-\u2015-]+il\b/gi;

// Parse the printed code before folding text. A decimal, a lettered
// sub-axis or a prime must never silently select the main grid line.
function symbolRequest(question:string) {
  const text=question.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(frenchInversion,'?');
  const lead=/\b(axes?|axis|grid(?:\s+lines?)?|ejes?|bulles?|callouts?|burbujas?|circulos?|globos?)\b/gi;
  const ids=new Set<string>();
  let grid=false,bubble=false;
  for (const match of text.matchAll(lead)){
    if(/^(?:ax|grid|eje)/i.test(match[1]))grid=true;else bubble=true;
    let tail=text.slice(match.index!+match[0].length).replace(/^\s*(?:(?:de|du|del)\s+)?(?:n[°º]|nos?\.?|numeros?|numbers?|#|:)?\s*/i,'');
    for(let i=0;i<32;i++){
      const code=tail.match(/^((?:[a-z]{1,2}(?:[.,]?\d{1,3})?|\d{1,4}(?:[.,]\d{1,2})?[a-z]?)(?:['’′]{1,2}|″)?)(?![a-z0-9'’′]|[.,]\d)/i);
      if(!code || /^(?:de|du|en|of|on|in|la|le|is|se|un|et|ou|do)$/i.test(code[1]))break;
      ids.add(axisKey(code[1]));
      tail=tail.slice(code[0].length);
      const next=tail.match(/^(?:\s*(?:,|;|\/|&)\s*|\s+(?:et|and|y|e|ou|or)\s+)/i);
      if(!next)break;
      tail=tail.slice(next[0].length);
    }
  }
  return {grid,bubble,ids};
}

export function spatial(input:Input,memory:PlanMemory,pins:PlanPin[]){
  const a=input.analysis!;
  const q=fold(input.question||''),expanded=expand(q),query=terms(expanded).slice(0,60);
  const {features:items,pinRooms:rooms}=locateWithPins(a,memory,pins);
  const refs=new Set(q.match(/\b\d+[a-z]?\b/g)||[]);
  const {grid,bubble,ids}=symbolRequest(input.question||'');
  const isBubble=grid||bubble;
  const count=/\b(combien|nombre|compter|how many|count|cuant[oa]s|cantidad)\b/.test(q);
  const position=/\b(ou|where|donde|localise|localiser|locate|ubica|place|placer|montre|show|situe|marca|point|position|pointe|indique moi)\b/.test(q);
  const indexed=items.map(f=>({f,key:fold(f.label),rank:relevance(query,f.label)}));
  // Do not mix a numbered technical callout with a grid marker of
  // the same name. Preserve separate endpoints in the source evidence.
  const relevant=(f:PlanFeature)=>!ids.size || ids.has(axisKey(f.label));
  const symbols=grid&&bubble ? [] : items.filter(f=>f.kind==='symbol' && !!f.axis===grid && relevant(f));
  const missingCode=[...ids].some(key=>!symbols.some(f=>axisKey(f.label)===key));
  const gridGroups=grid ? planFeatureView(items).axes.filter(relevant).length : 0;
  let targets:PlanFeature[]=[];
  if(isBubble)targets=(ids.size || count) && !missingCode ? symbols : [];
  else if(position){
    const subject=roomSubject(q);
    const choices=indexed.filter(({f,key})=>key.length>1&&f.kind!=='symbol'&&(
      has(expanded,key)||(f.kind==='room'&&has(expanded,key.replace(/ [a-z]?\d+([ ]\d+)?$/,''))) ||
      (f.kind==='network' && has(expanded,key.split(' ').pop()!) && /[a-z]$/.test(key))
    ));
    const roomId=(key:string)=>key.match(/ (\d+[a-z]?)(?: \d+)?$/)?.[1];
    const focused=subject ? choices.filter(({f,key})=>f.kind==='room' &&
      roomId(key)===subject.id && has(subject.terms,key.replace(/ \d+[a-z]?(?: \d+)?$/,''))) : choices;
    const rank=({key,f}:typeof indexed[number])=>
      (f.kind==='room'&&roomId(key)&&refs.has(roomId(key)!)?12:0)+
      (has(q,key)?8:0)+(f.kind==='network'&&/\b(gaine|duct|conducto)\b/.test(expanded)?10:0)
      +(has(q,key.replace(/ [a-z]?\d+([ ]\d+)?$/,''))?2:0);
    const top=Math.max(...focused.map(rank));
    targets=focused.filter(t=>rank(t)===top).map(c=>c.f);
    if(!subject)targets=technicalSelection(input.question||"",items)??targets;
    if(refs.size && targets.length && targets.every(f=>f.reference && !refs.has(roomId(fold(f.label))||'')))targets=[];
    if(targets.length>1 && /\b(sous|below|debajo)\b/.test(q)){
      const anchors=choices.filter(c=>c.f.kind==='room'&&has(q,c.key));
      const below=targets.filter(t=>anchors.some(({f})=>t.y>f.y&&t.y-f.y<15&&Math.abs(t.x-f.x)<4));
      if(below.length)targets=below;
    }
  }
  // Corrections supersede old OCR coordinates for subsequent searches.
  const changed=new Set(memory.revisions.filter(r=>r.action==='correct'||r.action==='reject').map(r=>r.feature.id));
  const obsolete=a.features.filter(f=>changed.has(f.id));
  const lines=a.lines.filter(([x,y])=>!obsolete.some(f=>Math.abs(x-f.x)<.09&&Math.abs(y-f.y)<.09));
  const scores=lines.map(([, ,t])=>{
    const key=fold(t);
    const typed=key.length>1&&has(expanded,key);
    return relevance(query,t)+(typed?8:0)+(refs.has(key)?6:0);
  });
  // Single-letter note identifiers are normally stop words. Retain the
  // paragraph following an explicit reference, not a matching grid axis.
  const letters=[...q.matchAll(/\b(?:notes?|notas?) (?:generales? )?([a-z])\b/g)].map(m=>m[1]);
  const paragraphs:string[]=[];
  if(letters.length)lines.forEach(([x,y,t],i)=>{
    const start=t.match(/^([A-Za-z])\s*[.)-]\s*(.+)$/);
    if(!start||start[2].length<5||!/[A-Za-z]{3}/.test(start[2])||!letters.includes(fold(start[1])))return;
    scores[i]+=25;
    const block=[t];
    for(const [u,v,str] of lines.slice(i+1,i+5)){
      if(Math.abs(x-u)>15||v<y||v-y>6||str.length<4||/^[a-z0-9]{1,4}\s*[.)-]/i.test(str))break;
      block.push(str);
    }
    paragraphs.push(block.join(' '));
  });
  const weights=scores.slice();
  const anchors=scores.map((s,i)=>({s,i})).filter(t=>t.s>0).sort((a,b)=>b.s-a.s).slice(0,40);
  // A note number often lives in its own PDF text object. Keep both the
  // adjacent objects and their physical neighbours, including stacked units.
  for(const {s,i} of anchors){
    const [x,y]=lines[i];
    for(let j=0;j<lines.length;j++){
      const [u,v]=lines[j],d=Math.hypot(u-x,(v-y)*a.height/a.width);
      const note=refs.has(fold(lines[i][2]))&&u>x&&u-x<24&&Math.abs(y-v)<.18&&lines[j][2].length>12;
      if(note||d<3||Math.abs(i-j)<=4)weights[j]=Math.max(weights[j],note?s+5:s/(1+Math.min(d,Math.abs(i-j))*.6));
    }
  }
  const picked=new Set<number>();
  const rendered=lines.map(([x,y,t])=>'['+round(x)+','+round(y)+'] '+t);
  let length=0;
  for(const {i} of weights.map((score,i)=>({score,i})).sort((a,b)=>b.score-a.score)){
    const size=rendered[i].length+1;
    if(length+size>5600)continue;
    picked.add(i);length+=size;
  }
  const excerpt=rendered.filter((_,i)=>picked.has(i)).join('\n');
  const summary=indexed.filter(({f})=>f.kind!=='symbol' || (isBubble && symbols.includes(f))).filter(({f,rank})=>f.reference||f.confirmed||f.pins.length||rank>0||f.area||f.length)
    .sort((a,b)=>Number(!!b.f.confirmed)-Number(!!a.f.confirmed)||b.rank-a.rank).slice(0,22)
    .map(({f})=>({kind:f.kind,label:f.label,x:round(f.x),y:round(f.y),reviewed:f.confirmed,gridAxis:f.axis,projectedFromDetail:f.reference,
      room:f.room,issuesInContour:f.pins.length?f.pins.slice(0,50):undefined,
      approxAreaM2:f.area?round(f.area):undefined,approxLengthM:f.length?round(f.length):undefined}));
  const tally:Record<string,number>={};
  if(isBubble)for(const f of symbols){
    const code=grid?axisKey(f.label):f.label;
    tally[code]=(tally[code]||0)+1;
  }
  const projections=items.filter(f=>f.reference);
  const numbers=issueNumbers(input.question||'');
  const requested=rooms.filter(r=>numbers.has(r.pin.number)).sort((a,b)=>a.pin.number-b.pin.number);
  // Only short, explicit location questions. Never interpret a room code,
  // a range, a count or an unrelated trade question as a list of pin IDs.
  const asksRoom=/\b(?:quelles? pieces?|pieces? (?:de|des|pour)|leurs pieces|which rooms?|what rooms?|que estancias?|que habitacion(?:es)?|en que salas?)\b/.test(q);
  const extraIntent=/\b(?:statut|etat|status|estado|entreprise|lot|responsable|travaux|pourquoi|why|porque|combien|how many|cuantas|surface|mesure|longueur|largeur|hauteur)\b/.test(q);
  const direct=asksRoom && !extraIntent && numbers.size>0 && numbers.size<=20 &&
    (q.match(/\b\d+\b/g)||[]).length===numbers.size &&
    !/\d+\s*(?:à|au|to|hasta|[-–])\s*\d+/i.test(input.question||'') &&
    requested.length===numbers.size && new Set(requested.map(r=>r.pin.number)).size===numbers.size
    ?requested:[];
  const geometry={
    issueLocations:rooms.length?{
      rule:'Use only these room links for issues. Never infer a room from proximity. No link means unverified. Projected boundaries are estimates.',
      links:(requested.length?requested:rooms.filter(r=>r.room)).slice(0,40).map(({pin,room,manual})=>
        [pin.number,room?.label,manual?'user':room?room.reference?'projected':'contour':'unverified']),
    }:undefined,
    crossSheet:projections.length?{
      method:'Projected via matching grid axes from same-level detail sheets. State the source and uncertainty. These are not names printed on the selected sheet. Never infer dimensions or a complete building count. Ignore the legend when counting rooms.',
      details:projections.map(f=>[f.label,f.reference]),
      located:targets.filter(f=>f.reference).map(labelPoint),
      categories:projections.reduce<Record<string,number>>((totals,f)=>{
        const kind=f.label.split(' ')[0];totals[kind]=(totals[kind]||0)+1;return totals;
      },{}),
    }:undefined,
    coordinateKey:'[x,y] = printed centre in % from top left, never a dimension. Link text by spatial proximity and note ID. Reviewed features supersede OCR. Contours and measured quantities are estimates.',
    referencedNoteParagraphs:paragraphs.length?paragraphs.slice(0,3):undefined,
    selectedPageFeatures:summary,verifiedCalloutsExcludingLegend:!grid&&Object.keys(tally).length?tally:undefined,
    gridMarkers:grid?{labels:tally,markerCount:symbols.length,groupCount:gridGroups,
      rule:'Printed grid references only. Repeated labels can belong to distinct drawings. Never count them as callouts, rooms or issues.'}:undefined,
    incompleteIndex:!!a.partial,selectedExcerpts:picked.size<lines.length};
  return {excerpt,geometry,direct,targets,position,count,grid,bubble,gridGroups,missingCode,isBubble,tally,partial:a.partial,projected:!!projections.length};
}

// Direct questions about issue locations are answered from the freshly authorized
// drawing and personal confirmations, even when generation is unavailable.
export function roomAnswer(input:Input,entry:PinRoom,source:Result['sources']):Result{
  const {pin,room,manual,candidates}=entry;
  const t=(fr:string,en:string,es:string)=>say(input.lang,fr,en,es);
  const name=(f:PlanFeature)=>[roomTranslation(f,input.lang),f.label].filter(Boolean).join(' · ');
  const prefix=t('Réserve','Issue','Incidencia')+' #'+pin.number+' · ';
  const label=room?name(room):t('Pièce à vérifier','Room to check','Estancia por verificar');
  const areas=sectorSummary(entry,input.lang);
  const message=manual?t('Vous avez confirmé cette pièce.','You confirmed this room.','Confirmaste esta estancia.')
    :room?room.reference?t('Le contour provient du plan de détail. Vérifiez les limites sur place.','The outline is projected from the detail drawing. Check boundaries on site.','El contorno procede del plano de detalle. Verifica los límites en obra.')
    :t('La position enregistrée est à l’intérieur du contour estimé.','The stored position is inside the estimated outline.','La posición registrada está dentro del contorno estimado.')
    :candidates.length?t('Le repère est proche d’une limite ou de plusieurs pièces. Vérifiez les contours voisins.','The pin is near a boundary or multiple rooms. Check nearby outlines.','El marcador está cerca de un límite o de varias estancias. Verifica los contornos cercanos.')+' '+candidates.slice(0,4).map(name).join(' / ')+(areas?'\n'+areas:'')
    :areas?areas
    :t('Aucun contour de pièce fiable à cet endroit.','No reliable room outline at this location.','No hay un contorno de estancia fiable en este punto.');
  return {text:prefix+label+'\n'+message,mode:'rules',sources:source,
    reliability:manual?'anchored':room?'review':'ambiguous',
    evidence:[{x:pin.x,y:pin.y,label:prefix+label}]};
}

export function issueRoomAnswers(input:Input,rows:PinRoom[],sources:Result['sources']):Result{
  const answers=rows.map(row=>roomAnswer(input,row,[]));
  const evidence=answers.flatMap(a=>a.evidence??[]);
  return {mode:'rules',text:answers.map(a=>a.text).join('\n\n'),sources,evidence,
    reliability:answers.some(a=>a.reliability==='ambiguous')?'ambiguous':
      answers.every(a=>a.reliability==='anchored')?'anchored':'review'};
}

export function ground(input:Input,s:ReturnType<typeof spatial>,result:Result,issues?:boolean):Result {
  const {lang}=input;
  const t=(fr:string,en:string,es:string)=>say(lang,fr,en,es);
  const r={...result,marker:undefined,reliability:'review'} as Result;
  const warnings=[r.warning];
  // Retain original technical terms so they can be located in the legend.
  if(lang!=='es'){
    const glossary:[RegExp,string,string][]=[
      [/\bbajante\s+p[l]?uvial\b/i,'descente pluviale','rainwater downpipe'],
      [/\btomacorriente\b/i,'prise de courant','power outlet'],
      [/\brepisa\b/i,'tablette','shelf'],
      [/\bcenefa\b/i,'bandeau','fascia'],
      [/\bpanel de acceso\b/i,'panneau d’accès','access panel'],
      [/\brejilla\b/i,'grille','grille'],
      [/\brociador\b/i,'sprinkleur','sprinkler'],
      [/\bducto\b/i,'gaine','duct'],
      [/\binodoro\b/i,'WC','toilet'],
    ];
    for(const [term,fr,en] of glossary){
      const def=lang==='fr'?fr:en;
      if(!has(fold(r.text),fold(def)))r.text=r.text.replace(term,m=>m+' ('+def+')');
    }
  }
  // Where a legend uses hours, make requested units explicit without
  // reporting a rating the drawing did not give.
  if(/\b(minutos?|minutes?)\b/.test(fold(input.question||''))){
    r.text=r.text.split('\n').map(line=>{
      if(/\bmin(?:utes?|utos?)?\b/i.test(line))return line;
      return line.replace(/\b(\d{1,3}(?:[.,]\d+)?)(?:\s*\/\s*(\d{1,2}))?\s*(hr|hrs|hours?|heures?|horas?)\b/i,
        (match,n:string,den)=>Number(den)===0?match:match+' ('+round(Number(n.replace(',','.'))*60/Number(den||1))+' min)');
    }).join('\n');
  }
  if(s.projected)warnings.push(t('Pièces reconstituées à partir des plans de détail. Vérifiez les limites sur place.','Rooms projected from detail drawings. Check boundaries on site.','Estancias proyectadas a partir de planos de detalle. Verifica los límites en obra.'));
  if(s.partial)warnings.push(t('Index partiel. Vérifiez le dessin.','Partial index. Check the drawing.','Índice parcial. Revise el dibujo.'));
  if (!issues && s.isBubble && !s.targets.length && (s.position || s.count)) {
    if (s.grid && s.bubble) {
      r.text=t('Précisez si vous cherchez un axe ou une bulle technique.',
        'Specify a grid line or a technical callout.', 'Indique si busca un eje o una burbuja técnica.');
      r.reliability='ambiguous';
    } else if (s.missingCode || s.count) {
      r.text=s.grid
        ? t('Je ne retrouve pas tous les repères d’axes demandés sur cette page.',
          'I cannot verify all requested grid markers on this page.', 'No puedo verificar todas las referencias de ejes solicitadas en esta página.')
        : t('Je ne retrouve pas toutes les bulles techniques demandées sur cette page. Les axes sont exclus.',
          'I cannot verify all requested callouts on this page. Grid lines are excluded.',
          'No puedo verificar todas las burbujas solicitadas en esta página. Se excluyen los ejes.');
    }
  }
  if(!issues && s.targets.length){
    r.evidence=s.targets.slice(0,50).map(labelPoint);
    if(s.count&&s.isBubble){
      const tally=Object.entries(s.tally).map(([label,n])=>label+' × '+n).join(', ');
      // A generative breakdown can contradict a verified count. A single
      // counting request needs only the actual tally and mapped evidence.
      const compound=/\b(et|and|y|qui|who|quien|where|localise|ou|donde|explique|explain|explica|which|quelle|quel|what|que|cual)\b/.test(fold((input.question||'').replace(frenchInversion,' ')));
      const paragraphs=r.text.split(/\n\s*\n/);
      if(compound&&paragraphs.length>1&&/\b(bulles?|callouts?|burbujas?)\b/.test(fold(paragraphs[0]))&&
          /\b(notes?|notas?|legend|legende|leyenda)\b/.test(fold(paragraphs[1])))paragraphs.shift();
      r.text=s.grid ? [
        t('Repères d’axes','Grid markers','Referencias de ejes')+' · '+s.targets.length,
        t('Libellés distincts','Distinct labels','Etiquetas distintas')+' · '+Object.keys(s.tally).length,
        t('Entrées après regroupement','Grouped entries','Entradas agrupadas')+' · '+s.gridGroups,
        tally,
      ].join('\n') : t('Bulles repérées','Detected callouts','Burbujas localizadas')+' · '+tally+
        (compound?'\n\n'+paragraphs.join('\n\n'):'');
      if(!s.partial)r.reliability='anchored';
    }else if(s.position && !s.count){
      if(s.targets.length===1){
        const f=s.targets[0];
        r.marker=xy(f);
        r.reliability=f.reference?'review':'anchored';
        if(f.reference){
          // A projected label is evidence from the detail, not text on this
          // sheet. Attribute a direct location query to the actual source.
          const label=[roomTranslation(f,lang),f.label].filter(Boolean).join(' · ');
          const location=t(
            label+' figure sur la fiche '+f.reference+'. Le repère indique sa position estimée sur cette page, par alignement des axes.',
            label+' is on detail '+f.reference+'. The marker shows its estimated location on this sheet using the grid lines.',
            label+' aparece en la ficha '+f.reference+'. El marcador indica su posición estimada en esta hoja mediante los ejes.');
          const compound=/\b(explique|comment|pourquoi|surface|mesure|longueur|largeur|hauteur|explain|how|why|area|measure|explica|como|altura|ancho|medida)\b/.test(fold(input.question||''));
          r.text=compound?location+'\n\n'+r.text:location;
        }
      }
      else r.reliability='ambiguous';
    }
  }
  if(!issues&&s.position&&!s.targets.length){
    warnings.push(t('Aucun repère unique vérifiable.','No verifiable unique location.','No hay una ubicación única verificable.'));
  }
  return {...r,warning:warnings.filter(Boolean).join(' ')||undefined};
}
