// Inputs are accent-folded text. Training and inference share this extractor.
// Keep names, identifiers and numeric values out of the learned vocabulary.
const groups={
  site:/\b(chantier|projet|site|complexe|programme immobilier|promocion|hotel|hotel(iere?|eria)|domaine|operation|resort|project|campus|development|premises|complex|estate|property|obra|urbanizacion|proyecto|complejo|establecimiento|recinto|conjunto residencial|sitealias)\b/,
  buildings:/\b(batiments|blocs|immeubles|tours|edifices|buildings|blocks|towers|edificios|bloques|torres)\b/,
  building:/\b(batiment|immeuble|tour|bloc|edifice|building|tower|block|edificio|inmueble|torre|bloque|buildingalias)\b/,
  current:/\b(ce|cet|cette|ici|actuel|actuelle|this|current|here|este|esta|actual|aqui)\b/,
  total:/\b(total|totale|totaux|en tout|global|globalement|overall|combined|suman|somme|additionne)\b/,
  whole:/\b(entier\w*|integralit\w*|totalite|ensemble|confondus|cumules|combined|both|two|deux|dos|ambos|ambas|tout|tous|toute\w*|chaque|whole|entire|all|every|across|together|todo\w*|toda\w*|entero\w*|complet\w*|conjunto)\b/,
  drawings:/\b(plans|pdfs|drawings|sheets|planos|laminas)\b/,
  drawing:/\b(plan|feuille|drawing|sheet|plano|lamina|pdf|page|pagina)\b/,
  storeys:/\b(niveaux|etages|floors|levels|storeys|stories|plantas|pisos|niveles)\b/,
  floor:/\b(etage|rdc|niveau|rez|sous sol|soussol|r \d+|floor|level|storey|planta|piso|nivel|sotano)\b/,
  subset:/\b(avec|sans|seulement|uniquement|qui|dont|hors|sauf|with|without|only|except|which|that|con|sin|solo|excepto|unicamente)\b/,
  type:/\b(simple\w*|doubl\w*|tripl\w*|twin\w*|single\w*|doble\w*|sencill\w*|communicant\w*|communicating|connect\w*|famil\w*|suites?|king|queen|pmr|ada|accessibl\w*|accesibl\w*|adapt\w*|mobilite|discapacidad|froid\w*|cold|fri[oa]s?|techni\w*|tecnic\w*)\b/,
  progress:/\b(acheve\w*|fini\w*|termine\w*|livre\w*|equipe\w*|occupe\w*|disponibl\w*|libres?|valide\w*|reste\w*|renov\w*|ferme\w*|ouvert\w*|ready|occupied|vacant|available|awaiting|still|waiting|remaining|finished|completed|delivered|equipped|open|closed|pending|entregad\w*|ocupad\w*|list[ao]s?|pendient\w*|faltan?|terminad\w*|equipad\w*)\b/,
  objects:/\b(bains?|portes?|lits?|salles?|placards?|dressings?|closets?|wardrobes?|armarios?|fenetres?|terrasses?|balcons?|vue mer|vue sur|douches?|sanitaires?|beds?|bathrooms?|windows?|doors?|balcon\w*|sea views?|showers?|banos?|puertas?|ventanas?|camas?|vistas al|terrazas?)\b/,
  equipment:/\b(prises?|detecteurs?|eclairages?|luminaires?|interrupteurs?|plafonds?|climatis\w*|ventilation|cloisons?|reseaux?|cvc|electric\w*|plomber\w*|install\w*|equipements?|sockets?|outlets?|detectors?|lighting|switches|hvac|plumbing|ceiling\w*|air conditioning|inspection\w*|inspecci\w*|enchufes?|detector\w*|climatiz\w*|instal\w*|aire acondicionado|equipos?|iluminacion|tabiques?)\b/,
  issues:/\b(reserv\w*|observations?|retards?|fuites?|anomal\w*|malfacons?|defaut\w*|defect\w*|issues?|snags?|leaks?|incidenc\w*|fugas?|fall[ao]s?)\b/,
  metric:/\b(cout\w*|prix|surfac\w*|superfici\w*|metres?|m2|dimension\w*|largeur\w*|longueur\w*|hauteur\w*|metr\w*|mesur\w*|conform\w*|cost\w*|area\w*|size\w*|width|wide|length|height|measure\w*|price\w*|medid\w*|ancho|altura|largo|preci\w*)\b/,
  ratio:/\b(par|per|por|chaque|each|cada) (?:un |une |one )?(chambre|piece|room|bedroom|habitacion|dormitorio|appartement|apartment|apartamento|logement|vivienda|type|tipo)\b/,
};
// Normalize full vertical spans, keeping any other floor or restriction in
// the query. A range ending at an intermediate floor is still a selection.
const spans=[
  /\b(?:du|depuis le|depuis son) (?:rdc|rez de chaussee|(?:niveau|etage) le plus bas) (?:jusqu )?(?:au|a l) dernier(?: (?:etage|niveau))?\b/g,
  /\b(?:from )?(?:the )?(?:ground|lowest|bottom) (?:floor|level|storey) (?:up )?(?:to|through) (?:the )?(?:top|last|highest)(?: (?:floor|level|storey))?\b/g,
  /\b(?:desde |de )?la planta baja (?:hasta |a )(?:la (?:ultima|mas alta)(?: planta)?|el ultimo (?:piso|nivel))\b/g,
  /\b(?:chaque (?:niveau|etage)|(?:every|each) (?:floor|story|storey|level)|cada (?:nivel|planta|piso))\b/g,
  /\b(?:tous|ensemble des) (?:les |ses )?(?:etages|niveaux) (?:rdc|rez de chaussee) (?:compris|inclus)\b/g,
];
export function surveyText(q:string){
  let text=q
    .replace(/\b(project|site|campus) ?wide\b/g,'entire $1')
    .replace(/\b(?:that up|that for me)\b/g,'')
    .replace(/\b(?:that number|un seul chiffre|a single figure)\b/g,'total')
    .replace(/\b(?:the )?ground floor and all (?:the )?upper (?:floors|levels)\b/g,'all floors')
    .replace(/\b(?:sans exclure aucun|sans oublier (?:aucun|un seul)) (?:etage|niveau)\b/g,'all floors')
    .replace(/\b(?:donde estoy trabajando|i m looking at|the selected building)\b/g,'this building')
    .replace(/\b(?:me falta (?:completar |rellenar )?(?:la casilla|el numero|la cifra)|me estan pidiendo el numero)\b/g,'numero')
    .replace(/\b(?:reunion con la propiedad|reunion con el cliente)\b/g,'reunion')
    .replace(/\b(?:on (?:my|the) screen|a l ecran|en pantalla)\b/g,'current')
    .replace(/\b(?:para (?:preparar|calcular) el presupuesto|pour (?:faire|preparer) le budget|for (?:the|our) budget)\b/g,'')
    .replace(/\b(?:qui s appelle|nomme|appele|called|named|llamad[ao])\b/g,'')
    .replace(/\b(?:that s open|that is open|open on my screen|activo|actif|activa)\b/g,'current')
    .replace(/\b(?:that )?second (?:tower|building|block)\b/g,'building')
    .replace(/\bthat (?=second|first|other)\b/g,'')
    .replace(/\b(?:me falta|il me manque) (?:el dato|un chiffre|le nombre)\b/g,'')
    .replace(/\b(?:de ese plano|de este plano) (?=si se tienen en cuenta (?:todos|todas))\b/g,'current ')
    .replace(/\b(?:incluida la planta baja|con planta baja incluida)\b/g,'all floors')
    .replace(/\bthat (?=(?:(?:entire|whole) )?(?:tower|building|block)\b)/g,'this ')
    .replace(/\b(?:a (?:elle|lui) seul[e]?|(?:un|une) seul[e]? (?:valeur|nombre|chiffre) qui (?:regroupe|couvre|inclut)|con el total|me falta un dato)\b/g,'total')
    .replace(/\bcover sheet\b/g,'cover')
    .replace(/\bcon (?:la otra torre|el otro edificio|el otro bloque) incluid[ao]\b/g,'todos los edificios')
    .replace(/\b(?:batiment|bloc|immeuble) (?:actuellement )?ouvert\b/g,'ce batiment')
    .replace(/\b(?:torre|edificio|bloque) (?:abierto|abierta)\b/g,'este edificio')
    .replace(/\b(?:(?:that )?this (?:plan|drawing) belongs to|al que (?:pertenece|corresponde) este plano|auquel appartient ce plan)\b/g,'current')
    .replace(/\b(?:from the ground floor (?:right )?up to the top(?: floor)?|from the ground floor (?:all the way )?up|(?:de|du) bas en haut)\b(?! to)/g,'all floors')
    .replace(/\b(?:que representa|correspondant a) (?:ce plan|este plano)\b/g,'current')
    .replace(/\b(?:that comes? to|that gives us)\b/g,'combined')
    .replace(/\b(?:tous|toutes) (?:les )?pdf\b/g,'tous les plans')
    .replace(/\b(?:whole|entire) (?:set of )?(?:drawings|plans)\b/g,'all drawings')
    .replace(/\b(?:all|both) (?:the )?pdfs?\b/g,'all drawings');
  for(const span of spans)text=text.replace(span,'all floors');
  if(/\b(?:all floors|(?:ensemble des|tous les|tous) (?:etages|niveaux))\b/.test(text)){
    text=text.replace(/\b(?:rdc|rez de chaussee) (?:compris|inclus)\b/g,'');
  }
  return text.replace(/\b(?:every|each) (?:building|tower|block) and (?:floor|storey|level)\b/g,'all buildings all floors')
    .replace(/\b(?:numerotees?|numerados?|numeradas?|numbered (?:bedrooms?|rooms?)) (?:seulement|uniquement|only|solo)\b/g,'')
    .replace(/\b(sans (?:les |aucun )?(?:doublons?|double comptage|(?:les )?compter (?:deux|2) fois)|without (?:duplicates|double counting|counting twice)|sin (?:duplicados|duplicar|contar dos veces))\b/g,' ')
    .replace(/\b(?:uniquement|seulement|only|solo) (?:les |the |las )?(?=(?:chambres? numerote|numbered bedrooms?|habitaciones numerad))/g,'')
    .replace(/\b(?:sur toute (?:sa|leur) hauteur|de haut en bas|from top to bottom|de arriba abajo)\b/g,'all floors')
    .replace(/\bsans (?:omettre|oublier) (?:un seul|aucun) batiment(?: ni aucun etage)?\b/g,'tous les batiments')
    .replace(/\b(?:avec|with|con) (?=(?:tous|toutes|all|both|todos|todas|ambas|ambos) (?:(?:les|ses|los|las|sus|the|its) )?(?:etages|niveaux|batiments|tours|blocs|floors|levels|buildings|towers|blocks|pisos|plantas|niveles|edificios|torres|bloques)\b)/g,'')
    .replace(/\b(?:single|one) (?=(?:site wide |entire site |entire project |overall )?(?:bedroom |room )?(?:total|count|number))/g,' ')
    .replace(/\b(?:que j ai ouvert|que tengo abierto|i have open|shown in (?:the |this )?(?:current )?(?:drawing|plan)|je reste sur)\b/g,'current')
    .replace(/\b(?:seule?|mismo|misma) (?=(?:tour|bloc|batiment|edificio|torre|bloque)\b)/g,'')
    .replace(/\bthat (?:includes|covers)\b/g,'including');
}
export function roomFeatures(q:string){
  const features=['bias'];
  for(const [key,re] of Object.entries(groups))if(re.test(q))features.push(key);
  return features;
}
