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
const equipment = new Set([...Object.values(equipmentAliases), 'sprinkler', 'ventilation', 'cable', 'grille', 'extracteur']);
const ignored = new Set('les des une pas non sans sur pour dans avec the and not from con los las una falta missing absent poste travail'.split(' '));
function identifiers(text: string) {
  return new Set(words(text).split(' ').filter(token => token.length >= 3 && !ignored.has(token))
    .map(token => Object.prototype.hasOwnProperty.call(equipmentAliases, token) ? equipmentAliases[token] : token));
}

// Existing reserves are already restricted to the same plan by the server.
// A possible duplicate is only a prompt to compare, never an automatic merge.
function nearbyMatches(item: MatchInput, existing: InspectionContext['existing']) {
  const tokens = identifiers(item.title + ' ' + item.description);
  const title = words(item.title);
  if (!tokens.size || !title) return [];
  return existing.filter(row => {
    if (!Number.isFinite(row.x) || !Number.isFinite(row.y) || Math.hypot(row.x - item.x, row.y - item.y) > 2.5) return false;
    if (item.lotId && row.lotId && row.lotId !== item.lotId) return false;
    if (words(row.title) === title) return true;
    const common = Array.from(identifiers(row.title)).filter(token => tokens.has(token));
    return common.length >= 2 || common.some(token => equipment.has(token) || /[a-z]\d/.test(token));
  }).slice(0, 5).map(row => row.id);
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
