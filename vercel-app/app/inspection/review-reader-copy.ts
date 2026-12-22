import type { InspectionItem, InspectionLanguage } from '../../lib/inspection-types';
import { decisionOf } from './review-evidence';

const labels = {
  proposal: ['Proposition', 'Propuesta', 'Suggestion'],
  of: ['sur', 'de', 'of'],
  options: ['Options de l’analyse', 'Opciones del análisis', 'Analysis options'],
  back: ['Retour au constat', 'Volver al hallazgo', 'Back to finding'],
  edit: ['Modifier', 'Editar', 'Edit'],
  keep: ['Retenir', 'Incluir', 'Keep'],
  exclude: ['Écarter', 'Descartar', 'Dismiss'],
  reopen: ['Rouvrir', 'Reabrir', 'Reopen'],
  undo: ['Retirer', 'Quitar', 'Unselect'],
  accepted: ['Retenue', 'Incluida', 'Selected'],
  rejected: ['Écartée', 'Descartada', 'Dismissed'],
  pending: ['À examiner', 'Por revisar', 'To review'],
  details: ['Détails du constat', 'Detalles del hallazgo', 'Finding details'],
  missingCompany: ['Entreprise à renseigner', 'Falta la empresa', 'Company required'],
  enlarge: ['Agrandir la photo', 'Ampliar la foto', 'Enlarge photo'],
  picked: ['Photo du constat', 'Foto del hallazgo', 'Finding photo'],
  confirm: ['Vérifier le constat', 'Revisar el hallazgo', 'Review finding'],
  reviewed: ['J’ai vérifié ces points. Ce constat est distinct.', 'He verificado estos puntos. Es un hallazgo distinto.', 'I checked these points. This is a separate finding.'],
  keepInfo: ['Seuls les constats retenus seront proposés à la création.', 'Solo se propondrá crear los hallazgos seleccionados.', 'Only selected findings will be proposed for creation.'],
  none: ['Aucun constat retenu.', 'Ningún hallazgo seleccionado.', 'No findings selected.'],
  toList: ['Tous les constats', 'Todos los hallazgos', 'All findings'],
  selection: ['Ma sélection', 'Mi selección', 'My selection'],
} as const;

export function readerCopy(language: InspectionLanguage) {
  const pos = language === 'fr' ? 0 : language === 'es' ? 1 : 2;
  return Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, v[pos]])) as Record<keyof typeof labels, string>;
}

// Editing a title does not decide whether a finding belongs in the report.
export function selectionOf(item: InspectionItem) {
  if (decisionOf(item) === 'rejected') return 'rejected';
  return item.selected ? 'accepted' : 'pending';
}
