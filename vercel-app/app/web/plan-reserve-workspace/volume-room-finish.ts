export type Finish='bath'|'bedroom'|'kitchen'|'living'|'laundry'|'closet'|'terrace';

// Match the whole use, including only recognised qualifiers. A reference to
// a neighbouring kitchen, or "sala" in a meeting room, is not a floor use.
const uses:[Finish,RegExp][]=[
  ['bath',/^(?:S S|SS HH|SSHH|BANOS?|CUARTO DE BANO|DUCHAS?|INODOROS?|TOCADOR|SERVICIOS? SANITARIOS?|SANITARIOS?)(?: (?:DE )?(?:PRINCIPAL|HOMBRES|MUJERES|NINOS|NINAS|EMPLEADOS|VISITAS|HUESPEDES|EXTERNA|EXTERIOR|EXPERIENCIA|DISCAPACITADOS|ACCESIBLE|PRIVAD[AO]|ADA))*$/],
  ['bath',/^(?:W ?C|S ?D ?[BE]|SALLE (?:DE BAINS?|D EAU|DE DOUCHE)|DOUCHES?|TOILETTES?|SANITAIRES?)(?: (?:PMR|ACCESSIBLE|PRINCIPALE|HOMMES|FEMMES|INVITES|PRIVEE?|EXTERIEURE|W ?C|DOUCHE))*$/],
  ['bath',/^(?:(?:MASTER|MAIN|GUEST|PRIVATE|PUBLIC|ACCESSIBLE|ADA|OUTDOOR|MEN S|WOMEN S) )?(?:BATH(?: ?ROOM)?S?|WASH ?ROOMS?|REST ?ROOMS?|SHOWER(?: ROOM)?S?|TOILETS?|WATER CLOSET|POWDER ROOM)(?: ADA| ACCESSIBLE)?$/],
  ['bedroom',/^(?:DORMITORIO|HABITACION|RECAMARA|ALCOBA|CUARTO DE DORMIR)(?: (?:PRINCIPAL|DOBLE|SENCILLA|DE HUESPEDES|DE INVITADOS|DE NINOS|SUITE|UNA H(?:AB)?|STANDARD|ESTANDAR|KING|QUEEN|TWIN|DELUXE|F F|CON CONEXION|ADA))*$/],
  ['bedroom',/^CHAMBRE(?: A COUCHER| PRINCIPALE| PARENTALE| DOUBLE| SIMPLE| D AMIS| D ENFANTS?| ENFANTS?| DES PARENTS)?$/],
  ['bedroom',/^(?:(?:MASTER|MAIN|PRIMARY|GUEST|KIDS|CHILDREN S|KING|QUEEN|DOUBLE|TWIN) )?BED ?ROOMS?(?: KING| QUEEN| ADA)?$/],
  ['kitchen',/^(?:COCINA|COCINETA)(?: PRINCIPAL| ABIERTA| DE EMPLEADOS| DE SERVICIO| EXTERIOR)?$/],
  ['kitchen',/^(?:CUISINE(?: PRINCIPALE| OUVERTE| D ETE| EXTERIEURE)?|(?:(?:MAIN|OPEN|STAFF|SERVICE|OUTDOOR) )?KITCHEN(?:ETTE)?)$/],
  ['living',/^(?:SALA|SALON|SEJOUR|SALLE DE SEJOUR|SALLE DE VIE)(?: PRINCIPAL| DE ESTAR| FAMILIAR| SEJOUR| SALON)?$/],
  ['living',/^(?:MAIN )?(?:LIVING(?: ROOM)?|SITTING ROOM|FAMILY ROOM)$/],
  ['laundry',/^(?:(?:MEP Y |AREA DE |CUARTO DE )?LAVANDERIA|CUARTO DE LAVADO|LAVERIE|BUANDERIE|BLANCHISSERIE|SALLE DE LAVAGE|LAUNDRY(?: ROOM)?|LAUNDROMAT)$/],
  ['closet',/^(?:CLOSET|GUARDARR?OPA|ARMARIO|PLACARD|DRESSING|WARDROBE)(?: PRINCIPAL| PARENTAL| PRIVADO)?$/],
  ['closet',/^(?:WALK IN (?:CLOSET|WARDROBE)|MASTER CLOSET|DRESSING ROOM)$/],
  ['terrace',/^(?:TERRAZA|BALCON|PATIO)(?: PRINCIPAL| FRONTAL| TRASERA| CUBIERTA| EXTERIOR| DE EMPLEADOS(?: PPL)?)?$/],
  ['terrace',/^(?:TERRASSE(?: PRINCIPALE| COUVERTE)?|(?:(?:MAIN|COVERED|PRIVATE|ROOF) )?(?:TERRACE|BALCONY))$/],
];

/** Classify a label only. The caller must restrict the finish to a verified room. */
export function roomFinish(name:string):Finish|undefined{
  if(typeof name!=='string'||name.length>256||!name.trim())return;
  // Remove plan identifiers without swallowing other uses or unknown words.
  const text=name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase()
    .replace(/\bN[°º]\s*/g,' ').replace(/[^A-Z0-9]+/g,' ')
    .replace(/\b[A-Z]{0,2}\d{1,5}[A-Z]?\b/g,' ').replace(/ +/g,' ').trim();
  return uses.find(([,pattern])=>pattern.test(text))?.[0];
}
