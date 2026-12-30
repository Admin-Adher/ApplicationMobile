// Synthetic, multilingual room-use training. No floor plans or identifiers
// are embedded in the model. Rebuild with Node 24, or pass --check in CI.
import { readFileSync,writeFileSync } from 'node:fs';
import { train } from './room-classifier.mjs';
import { spaceWords } from '../vercel-app/lib/copilot-space-words.ts';

const examples={
  bedroom:[
    'chambre|chambre parentale|chambre à coucher|chambre individuelle|chambre double|chambre accessible|chambre des enfants|chambre hôtes|chambre simple|chambre familiale|chambre communicante|chambre avec lits jumeaux|chambre adaptée|chambre supérieure|dortoir|dortoir collectif|dortoir du personnel',
    'bedroom|guest bedroom|master bedroom|guest room|sleeping room|bed room|double bedroom|bedroom suite|family bedroom|twin room|single room|king room|double room|guestroom|dormitory|staff dormitory|shared dormitory',
    'habitación|dormitorio|recámara|dormitorio principal|habitación doble|alcoba|dormitorio individual|recámara familiar|recámara infantil|recámara de invitados|recámara matrimonial|habitación adaptada|dormitorio colectivo|dormitorio compartido|dormitorio doble|habitación con dos camas',
  ],
  wet:[
    'WC|toilettes|sanitaires|sanitaire|douche|douches|salle de bain|salle de bains|salle d eau|salle de douche|SDB|SDE|cabinet de toilette|lave mains|toilette|sanitaires hommes|sanitaires femmes|douche accessible|sanitaire adapté',
    'bathroom|shower|toilet|toilets|washroom|restroom|shower room|bath|powder room|lavatory|water closet|wash room|wet room|ensuite bathroom|family washroom|accessible washroom|family restroom|staff toilets|staff restroom|staff shower|staff bathroom|shower cubicle|private washroom',
    'servicio sanitario|sanitario|sanitarios|aseo|aseos|ducha|duchas|inodoro|baño|baños|cuarto de baño|lavabo|regadera|servicios higiénicos|retrete|baño accesible|ducha accesible|ducha interior|ducha individual|sanitario accesible|servicio higiénico|aseo adaptado|lavamanos|baño privado',
  ],
  living:[
    'séjour|cuisine|salon|salle de séjour|salle à manger|salle de réunion|bureau|bureaux|espace de travail|coin repas|cuisinette|bibliothèque|salle commune|salle de repos|réfectoire|atelier|salle polyvalente|salle de conférence|accueil|espace de restauration|espace de détente|salle du petit déjeuner|bureau ouvert|plateau de bureaux|direction|salle informatique',
    'kitchen|living room|lounge|dining room|office|kitchenette|living area|dining area|meeting room|conference room|study|family room|break room|work room|reception|workshop|conference area|staff dining|cafe|cafeteria|multi purpose room|multipurpose room|recreation room|manager office|kitchen area|breakfast room|breakfast lounge|breakfast area|open plan kitchen|open-plan office|open plan living',
    'cocina|sala de estar|comedor|oficina|oficinas|despacho|salón|sala principal|sala de reuniones|cocineta|estar|estudio|sala comedor|biblioteca|sala|comedor general|taller|consultorio|salón de actos|recepción|multiuso|sala multiusos|comedor común|sala de juntas|administración|cafetería|sala de trabajo|cuarto recreativo|sala de desayuno|desayunador|oficina abierta|oficina diáfana',
  ],
  technical:[
    'local technique|local électrique|machinerie|chambre froide|chaufferie|local informatique|local de ventilation|local climatisation|local de traitement d air|local machinerie ascenseur|local moteurs|local de contrôle|salle des machines|gaine technique|armoire électrique|local CVC|local serveur|local transformateur|salle des pompes|local TGBT|local de pompage|pompes|chambre frigorifique|local de froid|salle des serveurs|local des pompes|machinerie ascenseur|poste de transformation|salle des chaudières|ventilation mécanique|buanderie|lingerie technique|salle technique|local groupe électrogène',
    'mechanical room|machine room|plant room|server room|electrical room|HVAC|cold room|equipment room|boiler room|pump room|utility room|generator room|telecom room|IT room|MEP|technical room|transformer room|switchgear room|walk in freezer|refrigeration room|freezer room|cold storage|cold store|machine space|pump house|elevator machine room|sprinkler room|mechanical plant|transformer|power room|laundry|laundry room|utility plant|data room|mechanical plant room|IT closet|switchroom|switch room|electrical switchroom|electrical closet|motor room|lift motor room|lift machinery|elevator motor room|elevator equipment room|lift machine room|air conditioning room|air handling unit room|control room',
    'cuarto técnico|cuarto eléctrico|cuarto de máquinas|sala de máquinas|sala técnica|cámara frigorífica|cámara fría|cuarto de bombas|sala de calderas|cuarto mecánico|generador|cuarto de servidores|cuarto de equipos|transformador|cuarto de telecomunicaciones|local de instalaciones|instalaciones eléctricas|cuarto electromecánico|eléctrico mecánico|elec mec|sala de bombas|sala de bombeo|sala de servidores|lavandería|sala de instalaciones|sala de equipos|cuarto de servicio|sala de transformadores|cuarto de refrigeración|cuarto de bombas|cámara de frío|cuarto de climatización|local de climatización|sala de motores|sala de máquinas ascensor|cuarto de aire acondicionado|sala de control',
  ],
  circulation:[
    'couloir|circulation|circulations|entrée|entrée principale|hall|vestibule|dégagement|dégagements|palier|escalier|escaliers|cage d escalier|ascenseur|sas|accès|coursive|sas d entrée|escalier de service|hall intérieur|dégagement intérieur|accès principal|escalier intérieur',
    'corridor|circulation|lobby|entrance|hall|stair|stairs|staircase|stairwell|elevator|lift|hallway|passage|passenger lift|passenger elevator|service lift|lift lobby|passenger lift lobby|landing|access|vestibule|entry|service stair|service corridor|inner hallway|internal corridor|entry hall|main entrance|internal stairs|upper landing',
    'pasillo|corredor|circulación|vestíbulo|acceso|escalera|escaleras|ascensor|elevador|entrada|descanso|distribuidor|recibidor|escalinata|vestíbulo interno|vestíbulo de acceso|vestíbulo de entrada|circulación interna|pasillo interior|pasillo interno|acceso principal|escalera de servicio|escalera interna|escaleras de servicio|escalera secundaria|pasillo de servicio',
  ],
  exterior:[
    'terrasse|balcon|jardin|patio|cour|extérieur|extérieure|loggia|toiture|perron|terrasse couverte|terrasse extérieure|solarium|cour intérieure|douche extérieure|balcon extérieur|escalier extérieur|entrée extérieure|terrasse jardin|toiture terrasse|jardin extérieur',
    'terrace|balcony|garden|patio|exterior|outdoor|yard|veranda|deck|pool deck|courtyard|rooftop|roof terrace|porch|outdoor shower|exterior stair|outdoor kitchen|outside terrace|exterior access|external access|outside shower|pool terrace|open air courtyard|open air patio|garden court|roof deck|open air terrace',
    'terraza|balcón|jardín|patio|exterior|azotea|porche|terraza cubierta|terraza abierta|patio interior|jardín privado|ducha externa|ducha exterior|vestíbulo exterior|vestíbulo externo|acceso exterior|escalera exterior|jardín exterior|terraza exterior|azotea transitable|azotea no transitable|azotea privada|terraza transitable|terraza con piscina|balcón exterior|patio descubierto',
  ],
  unknown:[
    'axe|réserve|cote|porte|plan|mur|fenêtre|cloison|pièce|local|échelle|meuble|équipement|repère|placard|lit|poutre|gaine|canalisation|lavage|prise|tableau|détecteur|luminaire|prise électrique|pompe à chaleur|prise de courant|escalier détail|reprise électrique|lit simple|porte de chambre|porte de douche|porte du local technique|baie de chambre|porte balcon|fenêtre de chambre|cloison de chambre|meuble de cuisine|lit double',
    'grid|issue|pin|furniture|door|window|bed|single bed|shower head|beam|wall|room|closet|drawing|duct|pipe|axis|alarm|cabinet|dimension|scale|outlet|detail|smoke detector|bathroom sink|bedroom door|fire alarm|pump equipment|kitchen sink|electrical outlet|switch|window detail|bedroom window|guest room door|bedroom cabinet|bedroom wall|bedroom furniture|bathroom door|office door|kitchen equipment|electrical panel|bedroom light|twin bed',
    'eje|reserva|cota|puerta|ventana|plano|cuarto|armario|cama|pared|muro|pilar|viga|anotación|escala|tubería|ducto|mueble|toma|detalle|rejilla|puerta de baño|toma eléctrica|equipo|planta|eje de referencia|piscina|armario|muro exterior|puerta de habitación|ventana de habitación|puerta de dormitorio|puerta de ducha|mueble de cocina|equipo de climatización|lámpara de dormitorio',
  ],
};
// Include both true rooms and misleading uses of sleeping-room names.
// A fragment from a drawing title, fitted furniture or an equipment tag
// is not evidence that the feature itself represents a numbered space.
const contrasts={
  bedroom:[
    'chambre des parents|chambre enfant|chambre d’amis|chambre pour enfants|chambre avec deux lits|chambre de service|chambre avec lits|chambre d’enfant|chambre sous combles',
    'children bedroom|staff bedroom|bedroom for guests|bedroom with twin beds|accessible guest bedroom|upstairs bedroom|family bedroom suite|master bedroom suite',
    'habitación de invitados|habitación de huéspedes|dormitorio infantil|habitación individual|dormitorio de servicio|alcoba infantil|alcoba matrimonial|alcoba familiar|alcoba doble|recámara individual|recámara para huéspedes|dormitorio de visitantes|habitación con cama doble',
  ],
  technical:[
    'chambre technique|chambre froide négative|chambre froide positive|chambre de congélation|chambre de réfrigération|chambre de climatisation|local réfrigération|local de congélation|local CTA|local surpresseur|local des surpresseurs|local de distribution électrique|local de climatisation|salle de ventilation|salle de traitement de l’air',
    'AHU room|AHU plant room|AHU equipment space|AHU|AHU service area|air handling room|fan room|elevator controls room|chiller room|cooling plant|fire pump room|chilled water plant|electrical equipment room|refrigerated room|refrigerated storage|freezer plant|fire control room|generator service area|generator plant room',
    'habitación de máquinas|habitación técnica|cuarto frío|cuarto de tableros|sala de electricidad|sala de tableros|cuarto de transformadores|cuarto de congelación|cámara de congelación|sala de refrigeración|cuarto de control|cuarto de bombeo',
  ],
  living:['salle de lecture','reading room','sala privada|sala principal privada|sala de lectura infantil|biblioteca de lectura'],
  unknown:[
    'chambre de tirage|chambre de visite|chambre de vannes|chambre de comptage|chambre de raccordement|regard de visite|trappe de visite|grille de ventilation|trappe de chambre froide|porte de chambre froide|éclairage chambre|tableau de chambre|prise de chambre|gaine de chambre',
    'bedroom duct|bedroom grill|bedroom supply grille|bedroom switch|bedroom thermostat|bedroom ceiling|bedroom outlet|bedroom headboard|bedroom wall panel|bedroom fire detector|bedroom electrical panel|door to the bedroom|light in bedroom|ceiling fan in bedroom',
    'ventana de dormitorio|puerta de recámara|toma de dormitorio|interruptor de habitación|alarma de habitación|rejilla de habitación|luz de habitación|techo de dormitorio|tablero de habitación|puerta de alcoba|mueble de alcoba|instalación dormitorio',
  ],
};
const accessories=[
  ['placard|penderie|dressing|rangement|armoire|étagère', 'plan|vue|détail|coupe|élévation|façade', 'chambre|salle de bains|cuisine'],
  ['wardrobe|closet|storage|dresser|cupboard|shelving', 'plan|section|elevation|detail|schedule|drawing', 'bedroom|bathroom|kitchen'],
  ['armario|vestidor|clóset|ropero|mueble|almacenamiento', 'plano|alzado|corte|sección|detalle|planta', 'habitación|dormitorio|recámara'],
];
for(const [use,languages] of Object.entries(contrasts)){
  if(use==='unknown')continue;
  for(const [i,group] of languages.entries())examples[use][i]+='|'+group;
}
// Reinforce the isolated room nouns shared by the contrastive examples.
// These qualifiers are neutral at inference and keep repeated furniture and
// title samples from overwhelming the unqualified room name.
const anchors=new Set(accessories.flatMap(([,,spaces])=>spaces.split('|')));
for(const noun of ['cocina','access','lavabo','baño','ducha','elevator','porche'])anchors.add(noun);
const qualifiers=[
  ['accessible','PMR','accessible PMR','principale','privée','principale accessible','secondaire accessible','standard'],
  ['accessible','ADA','ADA accessible','primary','main accessible','secondary accessible','private accessible','standard'],
  ['ADA','PMR','privada','principal privada','principal ADA','privada ADA','principal PMR','privada PMR','privado ADA','privado PMR'],
];
const samples=new Map();
function add(text,use){
  if(samples.has(text)&&samples.get(text)!==use)throw new Error('conflicting use');
  samples.set(text,use);
}
for(const [use,languages] of Object.entries(examples)){
  for(const [i,group] of languages.entries())for(const label of group.split('|')){
    const variants=[['principal','privé','secondaire'],['main','private','secondary'],['principal','privado','secundario']][i];
    if(anchors.has(label))variants.push(...qualifiers[i]);
    for(const text of [label,...variants.map(v=>label+' '+v)])add(text,use);
  }
}
for(const group of contrasts.unknown)for(const text of group.split('|'))add(text,'unknown');
for(const [i,[storage,titles,spaces]] of accessories.entries()){
  const [bedroom,...others]=spaces.split('|');
  for(const word of storage.split('|')){
    add(word,'unknown');
    add(i===1?bedroom+' '+word:word+' de '+bedroom,'unknown');
    // Vary the order and separate furniture and space names with modifiers.
    const extra=[
      [word+' de chambre familiale','chambre double '+word],
      [word+' in family bedroom','master bedroom '+word],
      [word+' de dormitorio principal',word+' de recámara',word+' de habitación doble'],
    ];
    for(const text of extra[i])add(text,'unknown');
  }
  for(const word of titles.split('|')){
    for(const space of [bedroom,...others])add(i===1?space+' '+word:word+' de '+space,'unknown');
  }
}
for(const text of [
  'goulotte électrique','goulotte de chambre','détecteur de chambre','grille de chambre froide',
  'réglette de chambre','plafond chambre','luminaire de chambre','coffret électrique de chambre',
  'coupe escalier','agrandissement cuisine','agrandissement de chambre','plan de circulation',
  'bedroom fixture','headboard for bedroom','bedroom air vent','master bedroom light',
  'heating duct at bedroom','bedroom detector','floor plan of kitchen','bedroom elevation view',
  'alarma de dormitorio','luminaria de habitación','interruptor de dormitorio','interruptor de alcoba',
  'armario de alcoba','estante de habitación','estante de alcoba','rejilla de recámara',
  'vista de habitación','corte de pasillo','sección de escalera','alzado de cocina',
  'interruptor de recámara','interruptor en la habitación','interruptor de la cocina','interruptor del baño',
  'estante de dormitorio','estante de recámara','vestidor en dormitorio','closet en el dormitorio',
  'grille de soufflage','grille d’air froid','grille de ventilation cuisine','grille de fenêtre',
  'goulotte de cuisine','goulotte de distribution','goulotte en chambre','goulotte de bureau',
  'agrandissement du palier','agrandissement salle de bains','agrandissement du couloir',
  'grille de ventilation haute','grille de ventilation basse','grille de ventilation de local technique',
  'agrandissement escalier intérieur','coupe de cage d’escalier','coupe du hall de service',
  'grifo','grifo de cocina','grifo de lavabo','grifo de ducha','grifo de baño',
  'grifo en recámara','grifo en dormitorio','grifo de habitación','grifería de lavabo',
  'tomacorriente de recámara','lámpara en dormitorio','luminaria de recámara','espejo de dormitorio',
  'vista de recámara','vista de dormitorio','vista de alcoba','vista de habitación doble',
  'vista de cocina','vista general de dormitorio','vista de dormitorio doble','vista frontal de dormitorio',
  'corte de escalera de servicio','corte de escalera interior','corte de escalera principal',
  'thermostat','AC thermostat','wall thermostat','thermostat in master bedroom','guestroom wall thermostat',
  'fan coil in bedroom','air conditioning grille','bedroom air diffuser','bedroom ventilation register',
  'grille de soufflage de chambre','bouche de soufflage','soufflage chambre','grille de chambre',
  'bouche de ventilation chambre','diffuseur de chambre','thermostat de chambre','caisson de ventilation',
  'caisson de rangement','caisson de chambre','caisson mural','élévation du dortoir',
  'élévation du salon','élévation de chambre avec lits','élévation du couloir','vue de chambre double',
  'étagère en cuisine','étagère en chambre','penderie en chambre','dressing en chambre',
  'dressing chambre enfant','étagère du bureau','placard de chambre enfant','dressing attenant',
])add(text,'unknown');
const params=train(samples,Object.keys(examples),spaceWords,3200);
const target=new URL('../vercel-app/lib/copilot-space-weights.json',import.meta.url);
const values=Object.entries(params.weights).map(([k,v])=>'    '+JSON.stringify(k)+': '+JSON.stringify(v.map(weight=>Number(weight.toFixed(5)))));
const body='{\n  "labels": '+JSON.stringify(params.labels)+',\n  "samples": '+params.samples+',\n  "weights": {\n'+values.join(',\n')+'\n  }\n}\n';
if(process.argv.includes('--check')){
  // Load evaluation data only after training. The vocabulary intentionally
  // ignores some qualifiers, so disjoint strings alone do not prevent leakage.
  const {spaceUseValidation}=await import('../tests/fixtures/spaceUseValidation.ts');
  const vector=label=>spaceWords(label).sort().join(',');
  const seen=new Set([...samples.keys()].map(vector));
  for(const {groups} of spaceUseValidation){
    for(const group of groups)for(const label of group.split('|')){
      const key=vector(label);
      if(seen.has(key))throw new Error('Overlapping validation feature vector: '+label);
      seen.add(key);
    }
  }
  if(readFileSync(target,'utf8')!==body)throw new Error('Retrain room use weights');
}else writeFileSync(target,body);
