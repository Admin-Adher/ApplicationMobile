// Run with Node 24. No network, private examples, drawing names or answers.
// This learns the tool to use, not the contents of a building.
import { readFileSync, writeFileSync } from 'node:fs';
import { roomFeatures, surveyText } from '../vercel-app/lib/copilot-room-features.ts';

const corpus=[
  {
    asks:['combien de chambres','nombre de pieces','compte les chambres','total de chambres','recense les pieces','combien de chambres numerotees','quel est le nombre de chambres','combien de chambres en tout'],
    site:['sur le chantier','de tout le projet','pour le complexe','dans l hotel','sur sitealias','dans tous les batiments','tours confondues','sur tous les plans','sur l ensemble des plans du chantier','dans chaque bloc du site ensemble','tous immeubles inclus','tous etages du projet confondus','chaque etage de chaque batiment','tous les niveaux du chantier','tous les niveaux de tous les blocs','sur le site entier'],
    building:['pour cet immeuble','de ce batiment','dans cette tour','pour le bloc entier','tous niveaux confondus','sur tous les plans de buildingalias','de buildingalias','dans ce batiment du chantier','pour le batiment sur tous les etages','de buildingalias sur sitealias','du rdc au dernier etage de cet immeuble','pour chaque niveau de buildingalias'],
    local:['sur ce plan','dans ce dessin','sur cette feuille','a cet etage','au niveau du batiment','au rdc du chantier','au premier etage de buildingalias','sur la page du plan','dans le plan de ce bloc','au rez de chaussee de tous les blocs','du rdc au deuxieme etage de cet immeuble','sur un niveau de tout le projet'],
    filters:['avec balcon','terminees','froides','avec des reserves','par logement','de grande surface','sans fenetre','accessibles','equipees','doubles','portes','occupees','sans defaut','pmr','avec vue','prix','a livrer','pour chaque appartement','en retard','avec terrasse','a climatiser','prises','inspection electrique','equipement'],
  },{
    asks:['number of bedrooms','how many rooms','count bedrooms','total bedrooms','how many bedrooms in total','bedroom count','tally rooms','how many numbered bedrooms'],
    site:['on site','for the project','in the hotel','at the resort','in sitealias','for all towers','across all blocks','across the drawings','in all the buildings','in every building','on all project sheets','across all floors of the development','every floor in every building','all floors on this site','each level across all blocks','across this whole project'],
    building:['in this building','in this tower','in this block','in the entire building','across all floors','on all drawings of buildingalias','in buildingalias','in the current tower on site','in this block across all levels','in buildingalias at sitealias','from ground floor to top floor in this tower','on each floor of buildingalias'],
    local:['on this plan','in the drawing','on this sheet','on this floor','on the ground floor of the tower','on the first floor of the hotel','on the current level of buildingalias','on the page','on this plan of the building','on the same floor across all buildings','from ground floor to second floor of this tower','on one level of the entire project'],
    filters:['with a balcony','completed','double','with issues','per apartment','by area','without windows','accessible','ready','twin','beds','occupied','without defects','ada','with a view','cost','available','per bedroom','pending','with a shower','waiting for inspection','outlets','electrical sockets','requiring ventilation'],
  },{
    asks:['cuantas habitaciones','cantidad de dormitorios','cuenta las habitaciones','total de dormitorios','cuantos dormitorios en total','numero de habitaciones','recuento de dormitorios','cuantas habitaciones numeradas'],
    site:['en la obra','del proyecto','del complejo','del hotel','en sitealias','en todas las torres','de todos los bloques','en todos los planos','en todos los edificios','en cada edificio del proyecto','en todo el establecimiento','en todas las plantas del complejo','cada planta de cada edificio','todos los pisos de la obra','todos los niveles de todos los bloques','en todo este proyecto'],
    building:['en el edificio','en esta torre','en este bloque','en el edificio entero','en todas las plantas','en todos los planos de buildingalias','en buildingalias','en este bloque del hotel','en el edificio en todos los pisos','en buildingalias en sitealias','desde la planta baja hasta la ultima de este edificio','en cada piso de buildingalias'],
    local:['en este plano','en la lamina','en esta pagina','en este piso','en la planta baja del edificio','en el primer piso del hotel','en este nivel de buildingalias','en la pagina del plano','en el plano de esta torre','en la misma planta de todos los edificios','desde la planta baja al segundo piso de este edificio','en un nivel de todo el proyecto'],
    filters:['con balcon','entregadas','dobles','con incidencias','por apartamento','por superficie','sin ventanas','accesibles','equipadas','sencillas','camas','ocupadas','sin defectos','adaptadas','con vistas','precio','pendientes','por dormitorio','disponibles','con terraza','falta instalar','enchufes','equipos','aire acondicionado'],
  },
];
const labels=['site','building','local','filtered'];
const samples=new Map();
function add(text,label){
  if(samples.has(text)&&samples.get(text)!==label)throw new Error('conflicting labels');
  samples.set(text,label);
}
for(const {asks,site,building,local,filters} of corpus){
  for(const [i,ask] of asks.entries()){
    for(const [label,examples] of Object.entries({site,building,local})){
      for(const context of examples)add(ask+' '+context,label);
    }
    for(const [j,filter] of filters.entries()){
      const scope=[site,building,local][(i+j)%3];
      const context=scope[(i+3*j)%scope.length];
      add(ask+' '+filter+' '+context,'filtered');
      add(ask+' '+context+' '+filter,'filtered');
    }
  }
}

// Multinomial logistic regression on sparse binary features. Deduplicate
// identical vectors for full-batch descent, preserving sample frequencies.
const vectors=new Map(), weights={};
for(const [text,label] of samples){
  const x=roomFeatures(surveyText(text)), key=x.join(',');
  for(const feature of x)weights[feature]??=labels.map(()=>0);
  const counts=vectors.get(key)??{x,y:labels.map(()=>0),n:0};
  counts.y[labels.indexOf(label)]++;
  counts.n++;
  vectors.set(key,counts);
}
for(let epoch=0;epoch<1400;epoch++){
  const delta=Object.fromEntries(Object.keys(weights).map(k=>[k,labels.map(()=>0)]));
  for(const {x,y,n} of vectors.values()){
    const scores=labels.map((_,k)=>Math.exp(x.reduce((s,t)=>s+weights[t][k],0)));
    const denom=scores.reduce((a,b)=>a+b);
    for(const t of x)for(let k=0;k<labels.length;k++)delta[t][k]+=y[k]-n*scores[k]/denom;
  }
  for(const [t,w] of Object.entries(weights))for(let k=0;k<labels.length;k++){
    w[k]+=1.5*(delta[t][k]/samples.size-0.00015*w[k]);
  }
}
const target=new URL('../vercel-app/lib/copilot-room-weights.json',import.meta.url);
const rounded=JSON.stringify({labels,samples:samples.size,weights},(_k,v)=>typeof v==='number'?Number(v.toFixed(5)):v,2)+'\n';
if(process.argv.includes('--check')){
  if(readFileSync(target,'utf8')!==rounded)throw new Error('Retrain room routing weights');
}else writeFileSync(target,rounded);
console.log(samples.size+' synthetic queries, '+vectors.size+' feature patterns, '+Object.keys(weights).length+' weights per label.');
