// Synthetic, identifier-free labels grouped by category, then French, English and Spanish.
// The first two rounds informed tuning. The final round was authored independently.
// Keep these labels out of the training corpus, including equivalent feature vectors.
export const spaceUseValidation = [
  {round:"first",category:"fixtures",expected:"unknown",groups:[
    "trappe de la chambre de visite|cadre de porte chambre double|grille ventilation chambre froide|chambre de tirage enterrée|prise murale de la chambre|goulotte de chambre parentale",
    "guestroom supply duct|double bedroom light switch|heat detector in bedroom|guest room window sill|bedroom thermostat panel|headboard in master bedroom",
    "puerta cortafuego de habitación|rejilla de retorno del dormitorio|alarma de recámara|interruptor doble de la habitación|luminaria de dormitorio juvenil|marco de ventana en alcoba",
  ]},
  {round:"first",category:"storage",expected:"unknown",groups:[
    "rangement haut de chambre|penderie chambre enfants|placard mural de chambre|dressing de la chambre des parents|armoire encastrée chambre double|étagère du dortoir",
    "built-in guestroom wardrobe|bedroom linen cupboard|walk-in closet off the master bedroom|fitted storage for double bedroom|guest room baggage cabinet|bedroom shelving unit",
    "armario empotrado en dormitorio|vestidor de recámara doble|clóset en habitación familiar|ropero de alcoba|mueble alto de la habitación|estante del dormitorio matrimonial",
  ]},
  {round:"first",category:"fragments",expected:"unknown",groups:[
    "coupe transversale chambre|détail faux plafond chambre|plan partiel de la chambre|élévation intérieure de chambre|plan de repérage des sanitaires|agrandissement escalier de service",
    "reflected ceiling plan guest room|interior elevation of bedroom|enlarged section through guest bedroom|room finishes schedule bedroom|floor plan bathroom|staircase construction detail",
    "corte longitudinal del dormitorio|detalle de recámara tipo|plano parcial de habitación|alzado interior de dormitorio|sección transversal de pasillo|planta de cocina ampliada",
  ]},
  {round:"first",category:"technical",expected:"technical",groups:[
    "chambre froide fruits|local surpresseur incendie|chambre de congélation rapide|local de ventilation des cuisines|salle de traitement de l’air neuf|local transformateur sec",
    "chilled storage plant room|fire pump control room|electrical switchgear enclosure|generator service room|HVAC equipment bay|main boiler house",
    "cámara de congelación rápida|habitación de máquinas elevador|cuarto de tableros eléctricos|sala de bombas contra incendios|central de climatización|cuarto de generador auxiliar",
  ]},
  {round:"first",category:"bedroom",expected:"bedroom",groups:[
    "chambre pour invités|chambre bébé|dortoir des élèves|chambre avec deux couchages",
    "bedroom for visitors|connecting queen room|junior dormitory|servants sleeping room",
    "habitación para huéspedes|recámara para niños|dormitorio juvenil|alcoba de visitas",
  ]},
  {round:"first",category:"circulation",expected:"circulation",groups:[
    "entrée de service|palier intermédiaire",
    "employee entrance|corridor junction",
    "escalera central|pasillo común",
  ]},
  {round:"first",category:"wet",expected:"wet",groups:[
    "douche du personnel|sanitaires visiteurs",
    "visitor restroom|wheelchair shower room",
    "baño de cortesía|ducha de personal",
  ]},
  {round:"first",category:"exterior",expected:"exterior",groups:[
    "terrasse panoramique|balcon couvert",
    "covered terrace|private garden deck",
    "terraza de verano|patio de servicio",
  ]},
  {round:"first",category:"living",expected:"living",groups:[
    "cuisine collective|bureau partagé",
    "shared lounge|team meeting room",
    "sala de lectura|oficina comercial",
  ]},
  {round:"second",category:"fixtures",expected:"unknown",groups:[
    "bloc-porte acoustique chambre|détecteur mural chambre double|tirage de câbles en chambre de visite|grille de soufflage chambre enfant",
    "lighting outlet for guest bedroom|guest suite bedroom smoke detector|dormitory pipe riser|bedroom AC thermostat",
    "grifo de lavabo de habitación|interruptor mural de recámara|toma de red dormitorio|lámpara de alcoba principal",
  ]},
  {round:"second",category:"storage",expected:"unknown",groups:[
    "placard chambre des invités|penderie de la chambre à coucher|étagère en chambre enfant|caisson bas chambre double|dressing attenant chambre parentale",
    "master bedroom wardrobe unit|walk in closet for the guestroom|guest bedroom storage compartment|storage cabinet next to the bedroom|main bedroom fitted cupboard",
    "vestidor de habitación adaptada|ropero bajo del dormitorio|armario juvenil de recámara|clóset del dormitorio para niños|mueble lateral de alcoba",
  ]},
  {round:"second",category:"fragments",expected:"unknown",groups:[
    "coupe horizontale de cuisine|élévation de chambre avec deux lits|plan agrandi de la salle de bains|façade nord de chambre",
    "enlarged section of the bathroom|bedroom door schedule|kitchen joinery detail|elevation of guestroom entrance",
    "detalle de alcoba juvenil|corte radial de escalera|vista de dormitorio individual|planta de habitación accesible",
  ]},
  {round:"second",category:"technical",expected:"technical",groups:[
    "chambre de réfrigération des produits|local des pompes de relevage|local des machines de ventilation|salle de congélation du restaurant",
    "AHU service room|fire sprinkler pump room|chiller equipment room|mechanical power room",
    "sala de tableros de control|cuarto de bombas sumergibles|sala de refrigeración industrial|habitación técnica para servidores",
  ]},
  {round:"second",category:"bedroom",expected:"bedroom",groups:[
    "chambre des adolescents|chambre triple adaptée|dortoir des accompagnateurs",
    "family guest bedroom upstairs|staff accommodation bedroom|shared sleeping room",
    "recámara para visitantes|dormitorio de padres|habitación matrimonial",
  ]},
  {round:"second",category:"circulation",expected:"circulation",groups:[
    "palier de desserte",
    "entrance vestibule",
    "escalera común",
  ]},
  {round:"second",category:"wet",expected:"wet",groups:[
    "sanitaire individuel",
    "staff shower room",
    "baño compartido",
  ]},
  {round:"second",category:"exterior",expected:"exterior",groups:[
    "terrasse privative",
    "courtyard terrace",
    "jardín tropical",
  ]},
  {round:"second",category:"living",expected:"living",groups:[
    "salon des résidents",
    "school library office",
    "comedor de empleados",
  ]},
  {round:"blind",category:"fixtures",expected:"unknown",groups:[
    "Bouche de soufflage côté chambre|Prise commandée de la chambre|Radiateur mural du dortoir|Sonde de température en chambre",
    "Bedroom return air grille|Bedroom bedside light switch|Smoke detector in sleeping room|Guest bedroom fan coil unit",
    "Rejilla de impulsión del dormitorio|Enchufe junto a cama de habitación|Termostato de la habitación doble|Detector de humo del dormitorio",
  ]},
  {round:"blind",category:"storage",expected:"unknown",groups:[
    "Placard intégré de la chambre|Penderie murale du dortoir|Armoire encastrée en chambre double avec tiroirs bas|Tiroirs sous lit de chambre",
    "Bedroom fitted wardrobe with sliding doors|Guest bedroom linen cabinet|Built in bedroom closet|Bedroom storage drawers under bed",
    "Armario empotrado del dormitorio con estantes regulables|Cajonera de la habitación principal|Estantes del armario de dormitorio|Mueble ropero de habitación doble",
  ]},
  {round:"blind",category:"fragments",expected:"unknown",groups:[
    "Coupe transversale sur chambre type|Détail du seuil de chambre|Élévation intérieure du dortoir|Extrait du plan de chambre témoin",
    "Typical bedroom transverse section|Bedroom door jamb detail|Guest bedroom interior elevation|Enlarged bedroom floor plan excerpt",
    "Sección longitudinal de habitación tipo|Detalle del umbral del dormitorio|Alzado interior de habitación doble|Fragmento de planta del dormitorio piloto",
  ]},
  {round:"blind",category:"technical",expected:"technical",groups:[
    "Local technique de ventilation|Salle des pompes de relevage|Local des tableaux électriques|Chambre de transformation électrique",
    "Mechanical plant equipment room|Main electrical switchgear room|Fire pump service room|Ventilation equipment plant room",
    "Sala de máquinas de climatización|Cuarto de cuadros eléctricos|Sala de bombas de incendio|Cuarto técnico de ventilación",
  ]},
  {round:"blind",category:"bedroom",expected:"bedroom",groups:[
    "Chambre double accessible aux fauteuils roulants|Chambre principale avec balcon privatif|Chambre des enfants à lits superposés|Chambre individuelle du personnel",
    "Accessible double guest bedroom with adjustable beds|Primary bedroom with private balcony|Twin bedroom for children|Single staff sleeping room",
    "Habitación doble con acceso adaptado|Dormitorio principal con balcón privado|Dormitorio infantil con literas|Habitación individual del personal",
  ]},
  {round:"blind",category:"living",expected:"living",groups:[
    "Salon avec coin repas|Cuisine ouverte sur séjour",
    "Family living room|Kitchen with breakfast nook",
    "Sala de estar familiar|Cocina con zona de comedor",
  ]},
  {round:"blind",category:"wet",expected:"wet",groups:[
    "Salle de bains privative|Toilettes accessibles aux visiteurs",
    "Bathroom with walk in shower|Accessible guest toilet with grab rails",
    "Baño con ducha accesible|Aseo para visitantes",
  ]},
  {round:"blind",category:"circulation",expected:"circulation",groups:[
    "Couloir de distribution des chambres|Palier de la cage d’escalier",
    "Corridor serving guest bedrooms|Main staircase landing",
    "Pasillo de acceso a habitaciones|Descansillo de escalera principal",
  ]},
  {round:"blind",category:"exterior",expected:"exterior",groups:[
    "Terrasse privative à ciel ouvert|Balcon extérieur de la chambre",
    "Open air guest terrace with panoramic views|Private outdoor bedroom balcony",
    "Terraza privada al aire libre|Balcón exterior del dormitorio",
  ]},
] as const;
