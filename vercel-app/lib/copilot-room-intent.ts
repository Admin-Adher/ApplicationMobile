import { fold } from '../../lib/copilot/retrieval';
import { roomFeatures,surveyText } from './copilot-room-features';
import { questionFeatures } from './copilot-room-question';
import parameters from './copilot-room-weights.json';

type Classifier={weights:Record<string,number[]>;labels:string[]};
function predict({weights,labels}:Classifier,features:string[]){
  const scores=labels.map((_,i)=>features.reduce((sum,key)=>sum+(weights[key]?.[i]??0),0));
  const top=Math.max(...scores);
  const confidence=1/scores.reduce((sum,value)=>sum+Math.exp(value-top),0);
  return {label:labels[scores.indexOf(top)],confidence};
}

export const scopePrediction=(features:string[])=>predict(parameters,features);
export function quantityRequest(q:string){
  const features=questionFeatures(surveyText(q));
  const result=predict(parameters.action,features);
  const explicit=features.some(f=>['quantity','aggregate','quantityNoun'].includes(f));
  // Elliptical questions need both a room noun and a whole-scope cue.
  const elliptical=features.includes('implicitTotal')&&q.split(' ').length<=10;
  return (explicit||elliptical)&&result.label==='inventory'&&result.confidence>=(explicit?0.65:0.93);
}

export const numberedOnly=/\b(numerote\w*|numbered|numerad\w*)\b/;
const modifiers=/\b(jointes?|avec|sans|seulement|uniquement|par type|compare\w*|conform\w*|with|without|only|con|sin|solo|unicamente|except\w*|excluding|seules?|juste|just|sauf|hors|dont|qui|which|that|plus de|moins de|more than|less than|mas de|menos de)\b/;
const specific=/\b(?:chambre|piece|room|bedroom|habitacion|dormitorio|recamara) (?:n |no )?(?:[a-z]{1,3} ?)?\d/;
const hardFilters=new Set(['equipment','metric','ratio','objects','issues','type','progress']);
export function restrictedCount(q:string){
  const text=surveyText(q);
  // The counted noun must be a room. An unknown component mentioned
  // before 'in the rooms' must not become a general room count.
  const quantity=text.match(/\b(?:combien (?:de |d )|how many |cuant[oa]s )([a-z]+)\b/);
  const quantityOfOther=quantity&&!/^(?:chambres?|pieces?|rooms?|bedrooms?|habitacion(?:es)?|dormitorios?|cuartos?|espacios?|estancias?|recamaras?|guest|numbered|distinct\w*|unique\w*|different\w*|total|hotel|the|of|en|sur|pour|au|il|y|cela|ca)$/.test(quantity[1]);
  const restatement=/\b(?:bedrooms?|rooms?|dormitorios?|habitacion(?:es)?)\b.*\b(?:how many (?:are|does|do)|cuant[ao]s (?:hay|tiene|son|suman))\b/.test(text);
  const otherAction=quantityOfOther&&!restatement;
  const action=predict(parameters.action,questionFeatures(text));
  // Unseen amenities also qualify the subject, even when the equipment
  // has no dictionary entry. Do not match 'does the building have' here.
  const subset=/\b(?:chambres|pieces|rooms|bedrooms|habitaciones|dormitorios)\b.*\b(?:have (?:an?|their|no)|ont (?:un|une|des|leur)|tienen (?:un|una|su|dos))\b/.test(text);
  return subset||!!otherAction||action.label==='other'&&action.confidence>0.85||modifiers.test(text)||specific.test(text)||roomFeatures(text).some(feature=>hardFilters.has(feature));
}

// An authorization-filtered catalogue resolves names, never the classifier.
// Do not expand an unscoped, filtered, or single-level question to the site.
export function inventoryScope(q:string,named:boolean,siteName:string){
  let text=surveyText(q);
  if(siteName.length>=3)text=(' '+text+' ').replace(' '+siteName+' ',' sitealias ').trim();
  if(named)text+=' buildingalias';
  const features=roomFeatures(text);
  const {label,confidence}=scopePrediction(features);
  const has=(key:string)=>features.includes(key);
  const local=has('floor')||has('drawing')||/\b(?:au|on|en) (?:le |the |la )?\d+(?:e|er|eme|st|nd|rd|th)? (?:niveau|etage|floor|piso)\b/.test(text);
  const every=/\b(every|each|chaque|cada) (?:building|block|tower|batiment|bloc|tour|immeuble|edificio|torre|bloque)\b/.test(text);
  const global=has('site')||has('buildings')||has('drawings')&&has('whole')||every;
  const block=has('building')||has('storeys')&&has('whole');
  if(local||label==='filtered')return 'local';
  if(named)return 'building';
  if(every||has('buildings')&&has('whole'))return 'site';
  if(label==='site'&&global&&confidence>=0.6&&(!has('building')||has('buildings')))return 'site';
  if(label==='building'&&block&&confidence>=0.6)return 'building';
  return 'unsure';
}

// A viewer location is context, not necessarily the requested scope. Only
// discard a viewing preamble if the following clause contains a complete
// new inventory request. A progress constraint must survive punctuation.
export function requestedScope(raw:string,identifiesBuilding:(text:string)=>boolean){
  const text=raw.replace(/^(?:Page|Página) \d+ · /i,'');
  const parts=text.split(/[.!?]|\b(?:mais|but|pero)\b|,\s*(?=¿|could you|can you|how many|lo que necesito|the figure i need)/i);
  const viewing=/\b(?:je suis|j ai|sous les yeux|plan (?:affiche|ouvert)|je regarde|je consulte|i m looking|i have|i ve (?:still )?got|i m (?:only )?seeing|the drawing|i am on|tengo abierto|solo veo|estoy|en pantalla|este mirando|(?:este|estoy) viendo)\b/;
  // Ancillary context such as a furniture order may mention beds even
  // when the next sentence explicitly counts bedrooms. Keep its location.
  const background=/\b(?:chiffrage des lits|commande de lits|furniture order|bed order|entrega de camas|pedido de camas)\b/;
  if(parts.length>1&&background.test(fold(parts[0]))&&
    /\b(?:combien de|compter (?:toutes les |les )?|how many |cuant[oa]s ) *(?:chambres|rooms|bedrooms|habitaciones|dormitorios)\b/.test(fold(parts.slice(1).join(' ')))){
    parts[0]=fold(parts[0]).replace(background,' ');
    return fold(parts.join(' '));
  }
  let q=fold(text);
  if(parts.length>1&&viewing.test(fold(parts[0]))&&
    /\b(plan|dessin|drawing|plano|ouvert|opened|open|mirando|estoy en|niveau|etage|floor|level|piso|planta|rdc|rez)\b/.test(fold(parts[0]))){
    const rest=fold(parts.slice(1).join(' '));
    if(/\b(combien|nombre|total|how many|number|count|cuant[ao]s|recuento|numero)\b/.test(rest)&&
        /\b(chambres?|pieces?|rooms?|bedrooms?|habitacion(?:es)?|dormitorios?)\b/.test(rest)&&
        (roomFeatures(rest).some(k=>['site','building','buildings','storeys'].includes(k))||identifiesBuilding(rest))&&
        !/\b(chambres?|rooms?|bedrooms?|habitacion(?:es)?|dormitorios?|reserves?|issues?|incidencias?)\b/.test(fold(parts[0])))q=rest;
  }
  return q;
}
