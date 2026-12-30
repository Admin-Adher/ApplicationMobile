// Grammatical cues for the action requested, independent of the selected
// site or drawing. Inputs contain folded text, never stored user queries.
const features={
  quantity:/\b(combien|cuant[oa]s|how many|how much|cb|cmb|nb|nbr)\b/,
  aggregate:/\b(somme|sommer|cumul\w*|addition\w*|total\w*|decompte|tally|sum|suma\w*|recuento|conteo|count\w*|compt\w*|cuent\w*|contar|contando|contamos|denombr\w*|recuent\w*|recens\w*|add up)\b/,
  quantityNoun:/\b(nombre|effectif|quantite|chiffres?|numero|cifras?|numbers?|figures?|headcount|cantidad|how many)\b/,
  implicit:/^(?:chambres|pieces|rooms|bedrooms|guest rooms|habitaciones|dormitorios)\b/,
  complete:/\b(integralit\w*|entier\w*|tout\w*|tous|ensemble|global\w*|confondus|all|whole|entire|each|every|combined|overall|tod[oa]s?|entero|complet[oa]s?|conjunto)\b/,
  request:/\b(donne\w*|besoin|faut|indiquer|dis|need|give|tell|want|necesito|dame|dime|indica\w*)\b/,
  group:/\b(chambres|pieces|rooms|bedrooms|habitaciones|dormitorios|recamaras|cuartos|espacios|estancias)\b/,
  property:/\b(gaines?|reseaux?|cloison\w*|enduit\w*|finitions?|profondeur|cotes?|hauteur|metric\w*|lumier\w*|plafonds?|prises?|plinthes?|carrelage|cables?|tuyaux|robinets?|canalisations?|eviers?|ducts?|pipes?|basins?|fittings?|faucets?|ceilings?|sensors?|valves?|furniture|tiles?|walls?|screens?|circuits?|wiring|hvac|plumbing|technical|puertas?|tomas?|tuberias?|grifos?|techos?|rodapies?|valvulas?|sanitarios?|enchufes?|luces|lavabos?|tabiques?)\b/,
  locations:/\b(list\w*|situe\w*|indique ou|lesquelles|quelles|localise\w*|where|which|locate|show|display|highlight|enumera\w*|cuales|donde|localiza\w*|ubica\w*|muestra\w*)\b/,
  questionWord:/\b(quel\w*|what|que|cual\w*)\b/,
  alternative:/\b(ou bien|versus|vs|difference\w*|ecarts?|plus que|more than|moins que|fewer|mas que|menos que|moyenne|average|promedio|ratio|pourcentage|percentage|porcentaje)\b/,
  distribution:/\b(par type|by type|por tipo|par categorie|by category|por categoria|typologies?|classification|categorie\w*|categories|types?|tipos?|tipologia\w*)\b/,
  constraint:/\b(seulement|hors|avec|sans|reserve\w*|pmr|defaut\w*|issue\w*|sin|con|with|without|only|except\w*|defect\w*|excepto|salvo|accesibles|incidencias|necesitan|requiring|exclu\w*|doivent|a faire|a terminer|faltan|unfinished)\b/,
  measure:/\b(largeur|taille|longueur|m2|longitud|ancho|medidas?|mesur\w*|surface\w*|dimension\w*|superficie|area|size|width|wide|tall|length|perimetr\w*|volume|height|cout\w*|prix|cost\w*|presupuesto|precio\w*|time|tiempo|duree|budget)\b/,
};
export function questionFeatures(text:string){
  const found=['bias'];
  for(const [key,re] of Object.entries(features))if(re.test(text))found.push(key);
  if(found.includes('complete')&&found.includes('implicit'))found.push('implicitTotal');
  if(found.includes('quantityNoun')&&found.includes('questionWord'))found.push('askedNumber');
  if(found.includes('aggregate')&&found.includes('locations'))found.push('listAndCount');
  return found;
}
