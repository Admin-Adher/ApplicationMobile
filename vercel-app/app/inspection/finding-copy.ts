import type { InspectionLanguage } from '../../lib/inspection-types';

const labels = {
  place: ['Lieu', 'Lugar', 'Place'],
  locate: ['Localiser le constat', 'Ubicar el hallazgo', 'Locate the finding'],
  finding: ['Constat', 'Hallazgo', 'Finding'],
  follow: ['Suivi', 'Gestión', 'Follow-up'],
  check: ['Vérifier', 'Revisar', 'Review'],
  open: ['Modifier la fiche', 'Editar ficha', 'Edit finding'],
  back: ['Retour', 'Volver', 'Back'],
  next: ['Continuer', 'Continuar', 'Continue'],
  finish: ['Enregistrer et revenir', 'Guardar y volver', 'Save & return'],
  revert: ['Annuler mes changements', 'Deshacer mis cambios', 'Undo my changes'],
  newZone: ['Lieu à préciser', 'Lugar sin indicar', 'Location missing'],
  stage: ['Étapes de la fiche', 'Pasos de la ficha', 'Finding steps'],
  sheet: ['Fiche du constat', 'Ficha del hallazgo', 'Finding details'],
  editText: ['Décrire le défaut', 'Describir el defecto', 'Describe the issue'],
  assign: ['Qui doit intervenir ?', '¿Quién debe intervenir?', 'Who should take action?'],
  verify: ['Vérifier le constat', 'Revisar el hallazgo', 'Review finding'],
  emptyTitle: ['Ajoutez un titre.', 'Añada un título.', 'Add a title.'],
  emptyDescription: ['Décrivez le défaut observé.', 'Describa el defecto.', 'Describe the issue.'],
  emptyCompany: ['Choisissez une entreprise.', 'Elija una empresa.', 'Choose a company.'],
  expiredLot: ['Ce lot est indisponible. Modifiez le lot.', 'Partida no disponible. Cambie la partida.', 'This package is not available. Change the package.'],
  homonym: ['Cette entreprise a un homonyme. Faites vérifier les noms avant de créer la réserve.', 'Nombre de empresa duplicado. Revise las empresas antes de crear.', 'Company name duplicated. Review the companies before creating the issue.'],
  missing: ['À renseigner', 'Por completar', 'Not set'],
  noLot: ['Aucun lot configuré', 'Sin partidas configuradas', 'No packages configured'],
  checked: ['Repère vérifié', 'Marcador verificado', 'Pin checked'],
  unchecked: ['Repère à vérifier', 'Marcador por verificar', 'Check the pin'],
  verifyPins: ['J’ai vérifié les emplacements sur le plan, y compris les points partagés.', 'He revisado las ubicaciones en el plano, incluidos los puntos compartidos.', 'I checked the locations on the plan, including shared pins.'],
  share: ['Ce point est partagé par plusieurs constats.', 'Varios hallazgos comparten este punto.', 'Multiple findings share this pin.'],
  plan: ['Voir le plan', 'Ver el plano', 'View plan'],
  more: ['Autres actions', 'Otras acciones', 'More actions'],
  remove: ['Supprimer du brouillon', 'Eliminar del borrador', 'Delete from draft'],
  merge: ['La seconde fiche sera retirée. Sa photo, son repère et son suivi ne seront pas repris.', 'Se eliminará la segunda ficha sin conservar su foto, ubicación ni gestión.', 'The second finding will be removed. Its photo, pin and follow-up will not be kept.'],
  editing: ['Non enregistré', 'Sin guardar', 'Unsaved'],
  keep: ['Revenir sans enregistrer', 'Volver sin guardar', 'Return without saving'],
  saved: ['Enregistré', 'Guardado', 'Saved'],
  optional: ['Les champs marqués * sont nécessaires à la création. Vous pouvez enregistrer un brouillon incomplet.', 'Los campos con * son necesarios para crear. Puede guardar un borrador incompleto.', 'Fields marked * are required to create an issue. You can save an incomplete draft.'],
  returnTip: ['Retour à la relecture avec les modifications en cours', 'Volver a la revisión con los cambios actuales', 'Return to review with current changes'],
  zoom: ['Agrandir la photo', 'Ampliar foto', 'Enlarge photo'],
  manual: ['Retour à la vidéo', 'Volver al vídeo', 'Back to video'],
  expired: ['Date passée', 'Fecha pasada', 'Past date'],
  emptyDraft: ['Brouillon incomplet', 'Borrador incompleto', 'Incomplete draft'],
} as const;

export function findingCopy(language: InspectionLanguage) {
  const index = language === 'fr' ? 0 : language === 'es' ? 1 : 2;
  return Object.fromEntries(Object.entries(labels).map(([k, v]) => [k, v[index]])) as Record<keyof typeof labels, string>;
}
