import type { InspectionContext, InspectionItem, InspectionLanguage } from './inspection-types';

type MatchInput = Pick<InspectionItem, 'title' | 'description' | 'x' | 'y' | 'lotId' | 'zone'>;
type Suggestion = Pick<InspectionItem, 'companyId' | 'responsible' | 'duplicateIds' | 'warnings'>;
type Rule = InspectionContext['rules'][number];

const messages = {
  fr: {
    lot: 'Lot à préciser.',
    assignee: 'Entreprise à confirmer pour cette zone.',
    conflict: 'Plusieurs affectations possibles. Vérifiez la matrice.',
    contact: 'Responsable à préciser.',
    mep: 'Comparer au suivi MEP de ',
  },
  en: {
    lot: 'Select the trade package.',
    assignee: 'Confirm the contractor for this area.',
    conflict: 'Several possible assignments. Check responsibilities.',
    contact: 'Confirm the person in charge.',
    mep: 'Check the MEP record for ',
  },
  es: {
    lot: 'Indique el lote.',
    assignee: 'Confirme la empresa de esta zona.',
    conflict: 'Varias asignaciones posibles. Revise las responsabilidades.',
    contact: 'Confirme el responsable.',
    mep: 'Consultar el seguimiento MEP de ',
  },
};

// Keep evidence-related warnings while recomputing the ones tied to editable fields.
export function inspectionSourceWarnings(warnings: string[]) {
  return warnings.filter(text => !Object.values(messages).some(m =>
    text === m.lot || text === m.assignee || text === m.conflict || text === m.contact || text.startsWith(m.mep),
  ));
}

const scope = (s?: string) => (s ?? '').normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
const dimensions = ['building', 'level', 'zone'] as const;

function assignment(item: MatchInput, context: InspectionContext, language: InspectionLanguage) {
  const m = messages[language];
  const empty = (warning: string) => ({ companyId: '', responsible: '', warnings: [warning] });
  const lot = context.lots.find(row => row.id === item.lotId);
  if (!lot) return empty(m.lot);

  const location = { building: context.plan.building, level: context.plan.level, zone: item.zone };
  const matrix = context.rules.filter(row => row.lotId === lot.id);
  const candidates = matrix.filter(row => dimensions.every(key =>
    !scope(row[key]) || !scope(location[key]) || scope(row[key]) === scope(location[key]),
  ));
  // A missing location might conceal a more specific exception. Do not silently use the default.
  if (candidates.some(row => dimensions.some(key => scope(row[key]) && !scope(location[key])))) {
    return empty(m.assignee);
  }
  // An override must cover every condition of the broader rule and add at least one.
  // Independent building and zone rules remain ambiguous when they disagree.
  const mask = (rule: Rule) => dimensions.reduce((bits, key, i) => scope(rule[key]) ? bits | (1 << i) : bits, 0);
  const masks = Array.from(new Set(candidates.map(mask)));
  const strongest = candidates.filter(row => !masks.some(other => other !== mask(row) && (other & mask(row)) === mask(row)));
  if (!matrix.length && lot.companyId) strongest.push({ lotId: lot.id, companyId: lot.companyId });

  const companies = new Set(strongest.map(row => row.companyId));
  if (companies.size > 1) return empty(m.conflict);
  const companyId = strongest[0]?.companyId;
  if (!companyId || !context.companies.some(row => row.id === companyId)) return empty(m.assignee);
  const contacts = new Set(strongest.map(row => row.responsible?.trim() || ''));
  const responsible = contacts.size === 1 ? (strongest[0].responsible?.trim() || '') : '';
  return { companyId, responsible: responsible.slice(0, 120), warnings: contacts.size > 1 ? [m.contact] : [] };
}

const words = (value: string) => scope(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const equipmentAliases: Record<string, string> = {
  gaine: 'duct', conducto: 'duct', tuyau: 'pipe', tuberia: 'pipe', luminaire: 'light', luminaria: 'light',
  boitier: 'box', boite: 'box', caja: 'box', altavoz: 'speaker', parleur: 'speaker', detector: 'detecteur',
  ventana: 'window', fenetre: 'window', puerta: 'door', porte: 'door', prise: 'socket', enchufe: 'socket',
};
const ignored = new Set('les des une pas non sans sur pour dans avec the and not from con los las una falta missing absent poste travail'.split(' '));
function identifiers(text: string) {
  return new Set(words(text).split(' ').filter(token => token.length >= 3 && !ignored.has(token))
    .map(token => Object.prototype.hasOwnProperty.call(equipmentAliases, token) ? equipmentAliases[token] : token));
}

// Only duplicate hints use translated terms. MEP lookup still requires the
// actual label, and assignment rules still require the actual zone.
const equipment = new Set([...Object.values(equipmentAliases), 'sprinkler', 'ventilation', 'cable',
  'grille', 'extracteur', 'switch', 'panel', 'skirting', 'seal', 'tile']);
const defects = {
  disconnected: 'debranche debranchee deconnecte deconnectee desconectado desconectada unconnected',
  loose: 'suelto suelta desserre desserree decroche decrochee fixer suspendu suspendue dangling hanging',
  missing: 'absent absente manque manquant manquante falta faltante ausente',
  broken: 'casse cassee brise brisee roto rota',
  damaged: 'endommage endommagee abime abimee danado danada',
  exposed: 'apparent apparente denude denudee expose exposee expuesto expuesta pelado pelada',
  open: 'ouvert ouverte fermer abierto abierta cerrar',
  crack: 'fissure fissuree cracked grieta fisura',
  leak: 'fuite leaking fuga',
  misaligned: 'decale decalee desalineado desalineada reglage regler ajustar',
};
const aliases = new Map(Object.entries(equipmentAliases));
for (const [term, forms] of Object.entries({
  ...defects, cable: 'cablage cableado wiring wire', switch: 'interrupteur interruptor',
  bms: 'gtb', machine: 'maquina', panel: 'tableau cuadro', socket: 'outlet toma', grille: 'rejilla', extracteur: 'extractor',
  seal: 'joint junta', tile: 'carreau carrelage baldosa', skirting: 'plinthe rodapie',
  ceiling: 'plafond techo', wall: 'mur pared', floor: 'sol suelo', room: 'chambre habitacion',
  zone: 'area zona', level: 'etage planta', kitchen: 'cuisine cocina', corridor: 'couloir pasillo',
  left: 'gauche izquierdo izquierda', right: 'droite derecho derecha',
  north: 'nord norte', south: 'sud', west: 'ouest oeste', east: 'este',
})) for (const form of forms.split(' ')) aliases.set(form, term);
const generic = new Set(('les des une pas non sans sur pour dans avec the and not from con los las una sin ' +
  'verifier verification controler controle revoir reprendre reprise reserve anomalie probleme defaut constater ' +
  'check verify inspect issue problem defect review revisar verificar comprobar problema defecto').split(' '));

function terms(value: string) {
  return words(value)
    .replace(/\b(?:boites? de (?:jonction|derivation)|boites? electriques?|cajas? de (?:derivacion|conexiones)|junction box(?:es)?)\b/g, 'box')
    .replace(/\b(?:non fermees?|non fermes?|sin cerrar|not closed)\b/g, 'open')
    .replace(/\b(?:non raccordee?s?|a raccorder|sin conexion|sin conectar|not connected)\b/g, 'disconnected')
    .replace(/\b(?:non fixees?|non fixes?|sin fijacion|not secured)\b/g, 'loose')
    .replace(/([a-z])(\d)/g, '$1 $2').replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/\b0+(?=\d)/g, '').split(' ').map(word => {
      const singular = word.replace(/s$/, '');
      return aliases.get(word) ?? aliases.get(singular) ??
        (equipment.has(singular) || Object.hasOwn(defects, singular) ? singular : word);
    });
}

type Candidate = InspectionContext['existing'][number];
const onPlan = (n: number) => Number.isFinite(n) && n >= 0 && n <= 100;
const locations = [['left', 'right'], ['north', 'south'], ['west', 'east'],
  ['corridor', 'kitchen'], ['wall', 'ceiling', 'floor'], ['bms', 'machine']];
const locationTag = /\b(?:room|suite|level|zone|local) (?:\d+[a-z]?|[a-z])\b/g;

function signature(row: Pick<Candidate, 'title' | 'zone'>) {
  const title = terms(row.title);
  const zone = row.zone ? terms(row.zone).join(' ') : '';
  const tokens = new Set(title.filter(t => t.length >= 3 && !generic.has(t) && !/^\d+$/.test(t)));
  const numbers = title.filter(t => /^\d+$/.test(t)).join(' ');
  // Compare references in titles, never plan_number (the reserve's display number).
  const text = title.join(' ');
  const tags = text.match(/\b(?:[a-z]|cta|vmc|ahu|tgbt) \d+\b/g) ?? [];
  const places = (text + ' ' + zone).match(locationTag) ?? [];
  return { tokens, zone, numbers, tags, places,
    objects: [...tokens].filter(t => equipment.has(t)),
    issues: [...tokens].filter(t => Object.hasOwn(defects, t)) };
}

function similarity(a: ReturnType<typeof signature>, b: ReturnType<typeof signature>) {
  if (a.zone && b.zone && a.zone !== b.zone) return 0;
  if (a.numbers && b.numbers && a.numbers !== b.numbers) return 0;
  if (a.tags.length && b.tags.length && a.tags.join() !== b.tags.join()) return 0;
  for (const place of a.places) {
    if (b.places.some(other => other !== place && other.split(' ')[0] === place.split(' ')[0])) return 0;
  }
  for (const group of locations) {
    const here = group.filter(t => a.tokens.has(t));
    if (here.length && group.some(t => b.tokens.has(t)) && !here.some(t => b.tokens.has(t))) return 0;
  }
  if (a.objects.length && b.objects.length && !a.objects.some(t => b.tokens.has(t))) return 0;
  if (a.issues.length && b.issues.length && !a.issues.some(t => b.tokens.has(t))) return 0;

  // Two findings can mention the same equipment in the same room. Require
  // a second clue in the titles, not an incidental mention in a description.
  const shared = [...a.tokens].filter(t => b.tokens.has(t));
  if (!shared.length || (shared.length < 2 && !(a.numbers && b.numbers))) return 0;
  const overlap = 2 * shared.length / (a.tokens.size + b.tokens.size);
  return overlap >= 0.6 ? overlap : 0;
}

// Saved reserves are already scoped to this plan. Draft peers also have a
// zone. Rank hints for human review, never change the items or merge them.
function nearbyMatches(item: MatchInput & { id?: string }, existing: Candidate[]) {
  if (!existing.length || !onPlan(item.x) || !onPlan(item.y)) return [];
  const query = signature(item);
  if (!query.tokens.size) return [];
  const matches: { id: string; score: number; distance: number; sameLot: boolean }[] = [];
  for (const row of existing) {
    if (!row.id || row.id === item.id || !onPlan(row.x) || !onPlan(row.y)) continue;
    if (item.lotId && row.lotId && row.lotId !== item.lotId) continue;
    const distance = Math.hypot(row.x - item.x, row.y - item.y);
    if (distance > 2.5) continue;
    const score = similarity(query, signature(row));
    if (score) matches.push({ id: row.id, score, distance, sameLot: !!item.lotId && row.lotId === item.lotId });
  }
  matches.sort((a, b) => b.score - a.score || Number(b.sameLot) - Number(a.sameLot) || a.distance - b.distance);
  return [...new Set(matches.map(row => row.id))].slice(0, 5);
}

export function matchInspection(
  item: MatchInput, context: InspectionContext, language: InspectionLanguage,
): Suggestion {
  const result = assignment(item, context, language);
  const observation = ' ' + words(item.title + ' ' + item.description) + ' ';
  // Require an explicit asset tag or full multi-word label. A trade alone is not evidence.
  const mep = context.mep.filter(row => {
    const label = words(row.label);
    return /[a-z]/.test(label) && (/\d/.test(label) || identifiers(label).size >= 2)
      && observation.includes(' ' + label + ' ');
  });
  if (mep.length === 1) {
    const asset = mep[0];
    const state = asset.status ? ' (' + asset.status.slice(0, 36) + ')' : '';
    result.warnings.push(messages[language].mep + asset.label.slice(0, 72) + state);
  }
  return { ...result, duplicateIds: nearbyMatches(item, context.existing) };
}
