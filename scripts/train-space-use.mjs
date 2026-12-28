// Synthetic, multilingual room-use training. No floor plans or identifiers
// are embedded in the model. Rebuild with Node 24, or pass --check in CI.
import { readFileSync,writeFileSync } from 'node:fs';
import { train } from './room-classifier.mjs';
import { spaceWords } from '../vercel-app/lib/copilot-space-words.ts';

const examples={
  bedroom:[
    'chambre|chambre parentale|chambre à coucher|chambre individuelle|chambre double|chambre accessible|chambre des enfants|chambre hôtes|chambre simple|chambre familiale',
    'bedroom|guest bedroom|master bedroom|guest room|sleeping room|bed room|double bedroom|bedroom suite|family bedroom',
    'habitación|dormitorio|recámara|dormitorio principal|habitación doble|alcoba|dormitorio individual|recámara familiar|recámara infantil|recámara de invitados|recámara matrimonial',
  ],
  wet:[
    'WC|toilettes|sanitaires|sanitaire|douche|douches|salle de bain|salle de bains|salle d eau|salle de douche|SDB|SDE|cabinet de toilette|lave mains|toilette|sanitaires hommes|sanitaires femmes|douche accessible|sanitaire adapté',
    'bathroom|shower|toilet|toilets|washroom|restroom|shower room|bath|powder room|lavatory|water closet|wash room|wet room|ensuite bathroom|family washroom|accessible washroom|family restroom|shower cubicle|private washroom',
    'servicio sanitario|sanitario|sanitarios|aseo|aseos|ducha|duchas|inodoro|baño|baños|cuarto de baño|lavabo|regadera|servicios higiénicos|retrete|baño accesible|ducha accesible|ducha interior|ducha individual|sanitario accesible|servicio higiénico|aseo adaptado|lavamanos|baño privado',
  ],
  living:[
    'séjour|cuisine|salon|salle de séjour|salle à manger|salle de réunion|bureau|bureaux|espace de travail|coin repas|cuisinette|bibliothèque|salle commune|salle de repos|réfectoire|atelier|salle polyvalente|salle de conférence|accueil|espace de restauration|espace de détente|direction|salle informatique',
    'kitchen|living room|lounge|dining room|office|kitchenette|living area|dining area|meeting room|conference room|study|family room|break room|work room|reception|workshop|conference area|staff dining|cafe|cafeteria|multi purpose room|multipurpose room|recreation room|manager office|kitchen area',
    'cocina|sala de estar|comedor|oficina|oficinas|despacho|salón|sala principal|sala de reuniones|cocineta|estar|estudio|sala comedor|biblioteca|sala|comedor general|taller|consultorio|salón de actos|recepción|multiuso|sala multiusos|comedor común|sala de juntas|administración|cafetería|sala de trabajo|cuarto recreativo',
  ],
  technical:[
    'local technique|local électrique|machinerie|chambre froide|chaufferie|local informatique|local de ventilation|salle des machines|gaine technique|armoire électrique|local CVC|local serveur|local transformateur|salle des pompes|local TGBT|local de pompage|pompes|chambre frigorifique|local de froid|salle des serveurs|local des pompes|machinerie ascenseur|poste de transformation|salle des chaudières|ventilation mécanique|buanderie|lingerie technique|salle technique|local groupe électrogène',
    'mechanical room|machine room|plant room|server room|electrical room|HVAC|cold room|equipment room|boiler room|pump room|utility room|generator room|telecom room|IT room|MEP|technical room|transformer room|switchgear room|walk in freezer|refrigeration room|freezer room|cold storage|cold store|machine space|pump house|elevator machine room|sprinkler room|mechanical plant|transformer|power room|laundry|laundry room|utility plant|data room|mechanical plant room|IT closet|electrical closet',
    'cuarto técnico|cuarto eléctrico|cuarto de máquinas|sala de máquinas|sala técnica|cámara frigorífica|cámara fría|cuarto de bombas|sala de calderas|cuarto mecánico|generador|cuarto de servidores|cuarto de equipos|transformador|cuarto de telecomunicaciones|local de instalaciones|instalaciones eléctricas|cuarto electromecánico|eléctrico mecánico|elec mec|sala de bombas|sala de bombeo|sala de servidores|lavandería|sala de instalaciones|sala de equipos|cuarto de servicio|sala de transformadores|cuarto de refrigeración|cuarto de bombas|cámara de frío',
  ],
  circulation:[
    'couloir|circulation|circulations|entrée|entrée principale|hall|vestibule|dégagement|dégagements|palier|escalier|escaliers|cage d escalier|ascenseur|sas|accès|coursive|sas d entrée|escalier de service|hall intérieur|dégagement intérieur|accès principal|escalier intérieur',
    'corridor|circulation|lobby|entrance|hall|stair|stairs|staircase|stairwell|elevator|lift|hallway|passage|landing|access|vestibule|entry|service stair|service corridor|inner hallway|internal corridor|entry hall|main entrance|internal stairs|upper landing',
    'pasillo|corredor|circulación|vestíbulo|acceso|escalera|escaleras|ascensor|elevador|entrada|descanso|distribuidor|recibidor|escalinata|vestíbulo interno|vestíbulo de acceso|vestíbulo de entrada|circulación interna|pasillo interior|pasillo interno|acceso principal|escalera de servicio|escalera interna|escaleras de servicio|escalera secundaria|pasillo de servicio',
  ],
  exterior:[
    'terrasse|balcon|jardin|patio|cour|extérieur|extérieure|loggia|toiture|perron|terrasse couverte|terrasse extérieure|solarium|cour intérieure|douche extérieure|balcon extérieur|escalier extérieur|entrée extérieure|terrasse jardin|toiture terrasse|jardin extérieur',
    'terrace|balcony|garden|patio|exterior|outdoor|yard|veranda|deck|pool deck|courtyard|rooftop|roof terrace|porch|outdoor shower|exterior stair|outdoor kitchen|outside terrace|exterior access|external access|outside shower|pool terrace',
    'terraza|balcón|jardín|patio|exterior|azotea|porche|terraza cubierta|terraza abierta|patio interior|jardín privado|ducha externa|ducha exterior|vestíbulo exterior|vestíbulo externo|acceso exterior|escalera exterior|jardín exterior|terraza exterior|terraza con piscina|balcón exterior|patio descubierto',
  ],
  unknown:[
    'axe|réserve|cote|porte|plan|mur|fenêtre|cloison|pièce|local|échelle|meuble|équipement|repère|placard|lit|poutre|gaine|canalisation|lavage|prise|tableau|détecteur|luminaire|prise électrique|pompe à chaleur|prise de courant|escalier détail|reprise électrique|lit simple',
    'grid|issue|pin|furniture|door|window|bed|single bed|shower head|beam|wall|room|closet|drawing|duct|pipe|axis|alarm|cabinet|dimension|scale|outlet|detail|smoke detector|bathroom sink|bedroom door|fire alarm|pump equipment|kitchen sink|electrical outlet|switch|window detail',
    'eje|reserva|cota|puerta|ventana|plano|cuarto|armario|cama|pared|muro|pilar|viga|anotación|escala|tubería|ducto|mueble|toma|detalle|rejilla|puerta de baño|toma eléctrica|equipo|planta|eje de referencia|piscina|armario|muro exterior',
  ],
};
const samples=new Map();
for(const [use,languages] of Object.entries(examples)){
  for(const [i,group] of languages.entries())for(const label of group.split('|')){
    const variants=[['principal','privé','secondaire'],['main','private','secondary'],['principal','privado','secundario']][i];
    for(const text of [label,...variants.map(v=>label+' '+v)]){
      if(samples.has(text)&&samples.get(text)!==use)throw new Error('conflicting use');
      samples.set(text,use);
    }
  }
}
const params=train(samples,Object.keys(examples),spaceWords,1800);
const target=new URL('../vercel-app/lib/copilot-space-weights.json',import.meta.url);
const values=Object.entries(params.weights).map(([k,v])=>'    '+JSON.stringify(k)+': '+JSON.stringify(v.map(weight=>Number(weight.toFixed(5)))));
const body='{\n  "labels": '+JSON.stringify(params.labels)+',\n  "samples": '+params.samples+',\n  "weights": {\n'+values.join(',\n')+'\n  }\n}\n';
if(process.argv.includes('--check')){
  if(readFileSync(target,'utf8')!==body)throw new Error('Retrain room use weights');
}else writeFileSync(target,body);
