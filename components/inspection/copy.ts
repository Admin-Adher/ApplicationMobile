import type { InspectionLanguage } from '@/lib/videoInspection';

const fr = {
  inspect: 'Inspection IA', video: 'Inspection vidéo', leave: 'Quitter sans enregistrer les dernières modifications ?', title: 'Inspections vidéo', reserve: 'Créer une réserve', progress: 'Avancement MEP',
  actions: 'À cet endroit', start: 'Nouvelle inspection', close: 'Fermer', cancel: 'Annuler', back: 'Retour',
  locate: 'Touchez le plan pour placer le repère.', move: 'Touchez un autre endroit pour ajuster le repère.',
  zone: 'Zone', label: 'Local ou zone (facultatif)', camera: 'Ouvrir la caméra', use: 'Confirmer la zone',
  record: 'Filmer', stop: 'Terminer', permission: 'Autorisez la caméra et le micro pour commenter la visite.',
  settings: 'Réglages', saving: 'Sauvegarde sur cet appareil…', failedCapture: 'La vidéo n’a pas pu être enregistrée. Vérifiez l’espace disponible.',
  recording: 'Enregistrement en cours', next: 'Changer de zone', speaking: 'Filmez chaque défaut et décrivez-le à voix haute.',
  limit: '90 s ou 40 Mo maximum', finish: 'Terminer la vidéo et la conserver sur cet appareil ?',
  local: 'Sur cet appareil', pending: 'En attente de connexion ou de renvoi', uploading: 'Envoi en cours…',
  ai: 'Analyser avec l’IA', manual: 'Envoyer sans IA', send: 'Envoyer', offline: 'Hors ligne. Les envois confirmés reprendront à la reconnexion.',
  aiNotice: 'L’envoi transmettra la vidéo et le son à Cloudflare Workers AI pour analyse. Seules les réserves que vous confirmerez seront créées.',
  noAI: 'Analyse IA indisponible. Vous pouvez préparer les réserves manuellement à partir de la vidéo.',
  notice: 'Aucune réserve n’est créée avant votre validation.', error: 'Impossible de poursuivre. La vidéo reste sur cet appareil.',
  unavailable: 'Impossible de charger les inspections.', retry: 'Réessayer', delete: 'Supprimer', deleteLocal: 'Supprimer la copie locale ?',
  deleteNotice: 'Cette action ne supprime pas une éventuelle copie déjà envoyée.', remote: 'Dans BuildTrack',
  empty: 'Après la capture, retrouvez ici les vidéos de ce plan.', count: 'propositions', review: 'À vérifier',
  ready: 'Vidéo reçue', analyzing: 'Analyse en cours', failed: 'Analyse à reprendre', committed: 'Validée',
  connect: 'Connectez-vous pour vérifier les propositions.', language: 'Langue des propositions', retryCamera: 'Caméra indisponible',
  pause: 'Enregistrement arrêté', denied: 'Accès indisponible', saved: 'Vidéo conservée sur cet appareil',
};
type Copy = typeof fr;
const en: Copy = {
  inspect: 'AI inspection', video: 'Video inspection', leave: 'Leave without saving your latest changes?', title: 'Video inspections', reserve: 'Create issue', progress: 'MEP progress',
  actions: 'At this point', start: 'New inspection', close: 'Close', cancel: 'Cancel', back: 'Back',
  locate: 'Tap the plan to place a pin.', move: 'Tap another point to adjust the pin.',
  zone: 'Zone', label: 'Room or zone (optional)', camera: 'Open camera', use: 'Confirm zone',
  record: 'Record', stop: 'Finish', permission: 'Allow camera and microphone access to record your comments.',
  settings: 'Settings', saving: 'Saving to this device…', failedCapture: 'Could not save your video. Check your available storage.',
  recording: 'Recording', next: 'Change zone', speaking: 'Film each issue and describe it aloud.',
  limit: 'Up to 90 seconds or 40 MB', finish: 'Stop recording and keep this video on your device?',
  local: 'On this device', pending: 'Waiting to connect or retry', uploading: 'Uploading…',
  ai: 'Analyze with AI', manual: 'Send without AI', send: 'Send', offline: 'Offline. Confirmed uploads will resume when you reconnect.',
  aiNotice: 'The video and audio will be sent to Cloudflare Workers AI for analysis. Only issues you confirm will be created.',
  noAI: 'AI is unavailable. You can prepare issues manually from your video.',
  notice: 'No issue will be created before your confirmation.', error: 'Could not continue. Your video remains on this device.',
  unavailable: 'Cannot load inspections.', retry: 'Retry', delete: 'Delete', deleteLocal: 'Delete the local copy?',
  deleteNotice: 'This will not delete a copy that has already been uploaded.', remote: 'In BuildTrack',
  empty: 'Videos captured for this plan will be listed here.', count: 'suggestions', review: 'Review',
  ready: 'Video received', analyzing: 'Analyzing', failed: 'Analysis needs attention', committed: 'Confirmed',
  connect: 'Connect to review the suggestions.', language: 'Language of suggestions', retryCamera: 'Camera unavailable',
  pause: 'Recording stopped', denied: 'Access unavailable', saved: 'Saved to your device',
};
const es: Copy = {
  inspect: 'Inspección IA', video: 'Inspección en vídeo', leave: '¿Salir sin guardar los últimos cambios?', title: 'Inspecciones en vídeo', reserve: 'Crear incidencia', progress: 'Avance MEP',
  actions: 'En esta ubicación', start: 'Nueva inspección', close: 'Cerrar', cancel: 'Cancelar', back: 'Volver',
  locate: 'Toca el plano para colocar el marcador.', move: 'Toca otro punto para ajustar el marcador.',
  zone: 'Zona', label: 'Local o zona (opcional)', camera: 'Abrir cámara', use: 'Confirmar zona',
  record: 'Grabar', stop: 'Finalizar', permission: 'Autoriza la cámara y el micrófono para grabar tus comentarios.',
  settings: 'Ajustes', saving: 'Guardando en este dispositivo…', failedCapture: 'No se pudo guardar el vídeo. Comprueba el espacio disponible.',
  recording: 'Grabando', next: 'Cambiar de zona', speaking: 'Graba cada defecto y descríbelo en voz alta.',
  limit: 'Máximo 90 segundos o 40 MB', finish: '¿Finalizar el vídeo y guardarlo en este dispositivo?',
  local: 'En este dispositivo', pending: 'Pendiente de conexión o reintento', uploading: 'Enviando…',
  ai: 'Analizar con IA', manual: 'Enviar sin IA', send: 'Enviar', offline: 'Sin conexión. Los envíos confirmados se reanudarán al recuperar la conexión.',
  aiNotice: 'El vídeo y el audio se enviarán a Cloudflare Workers AI para su análisis. Solo se crearán las incidencias que confirmes.',
  noAI: 'Análisis IA no disponible. Puedes preparar las incidencias manualmente a partir del vídeo.',
  notice: 'No se creará ninguna incidencia hasta que la confirmes.', error: 'No se pudo continuar. El vídeo sigue en este dispositivo.',
  unavailable: 'No se pueden cargar las inspecciones.', retry: 'Reintentar', delete: 'Eliminar', deleteLocal: '¿Eliminar la copia local?',
  deleteNotice: 'Esta acción no elimina las copias ya enviadas.', remote: 'En BuildTrack',
  empty: 'Aquí aparecerán los vídeos grabados en este plano.', count: 'propuestas', review: 'Por revisar',
  ready: 'Vídeo recibido', analyzing: 'Analizando', failed: 'Revisar el análisis', committed: 'Validada',
  connect: 'Conéctate para verificar las propuestas.', language: 'Idioma de las propuestas', retryCamera: 'Cámara no disponible',
  pause: 'Grabación finalizada', denied: 'Acceso no disponible', saved: 'Vídeo guardado en este dispositivo',
};

export function copyFor(lang: InspectionLanguage) {
  return { fr, es, en }[lang];
}
export function languageFor(tag: string): InspectionLanguage {
  return tag?.startsWith('es') ? 'es' : tag?.startsWith('en') ? 'en' : 'fr';
}
