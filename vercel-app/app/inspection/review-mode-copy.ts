import type { InspectionLanguage } from '../../lib/inspection-types';

// Keep the FR, ES, EN ordering of review-copy.
const labels = {
  mode: ['Mode de travail', 'Modo de trabajo', 'Review mode'],
  manualMode: ['Sélection manuelle', 'Selección manual', 'Manual selection'],
  aiMode: ['Analyse IA', 'Análisis con IA', 'AI analysis'],
  manual: ['Manuel', 'Manual', 'Manual'],
  ai: ['IA', 'IA', 'AI'],
  legacy: ['Existant', 'Anterior', 'Existing'],
  dailyBudget: ['Budget IA du jour', 'Presupuesto diario de IA', 'Daily AI budget'],
  neurons: ['neurones', 'neuronas', 'neurons'],
  estimated: ['Estimation', 'Estimación', 'Estimated'],
  measured: ['Mesuré', 'Medido', 'Measured'],
  quota: [
    'Budget IA du jour épuisé. Vous pouvez continuer en mode manuel.',
    'Se agotó el presupuesto diario de IA. Puede continuar en modo manual.',
    'Daily AI budget reached. You can continue manually.',
  ],
  insufficient: [
    'Le budget disponible ne suffit pas pour cette vidéo. Vous pouvez continuer en mode manuel.',
    'El presupuesto disponible no alcanza para este vídeo. Puede continuar en modo manual.',
    'The remaining budget does not cover this video. You can continue manually.',
  ],
  unmeasured: [
    'Consommation IA indisponible. Continuez en mode manuel ou rouvrez l’inspection plus tard.',
    'Consumo de IA no disponible. Continúe en modo manual o vuelva a abrir la inspección más tarde.',
    'AI usage is unavailable. Continue manually or reopen the inspection later.',
  ],
  attempts: ['Limite d’analyses atteinte pour cette vidéo.', 'Se alcanzó el límite de análisis para este vídeo.', 'Analysis limit reached for this video.'],
  limit: ['20 constats sur 20. Fusionnez des fiches avant de relancer l’analyse.', '20 de 20 hallazgos. Combine fichas antes de repetir el análisis.', '20 of 20 findings. Merge findings before analyzing again.'],
  video: ['Analyse indisponible pour cette vidéo.', 'Análisis no disponible para este vídeo.', 'Analysis unavailable for this video.'],
  analyze: ['Lancer l’analyse', 'Iniciar análisis', 'Start analysis'],
  retry: ['Réessayer', 'Reintentar', 'Retry'],
  again: ['Relancer l’analyse', 'Repetir análisis', 'Analyze again'],
  analyzing: ['Analyse en cours…', 'Análisis en curso…', 'Analyzing…'],
  pending: ['Brouillon enregistré. Vous pouvez fermer cet écran pendant l’analyse.', 'Borrador guardado. Puede cerrar esta pantalla durante el análisis.', 'Draft saved. You can close this screen during analysis.'],
  waiting: [
    'Brouillon enregistré. Dès que la connexion revient, actualisez l’inspection pour vérifier l’état de l’analyse.',
    'Borrador guardado. Cuando vuelva la conexión, actualice la inspección para comprobar el estado del análisis.',
    'Draft saved. Once you’re back online, refresh the inspection to check the analysis status.',
  ],
  resume: ['Actualiser l’inspection', 'Actualizar inspección', 'Refresh inspection'],
  inDraft: ['Doublon possible dans le brouillon', 'Posible duplicado en el borrador', 'Possible duplicate in this draft'],
  proposals: ['Voir les propositions', 'Ver propuestas', 'View suggestions'],
  nextProposal: ['Proposition suivante', 'Siguiente propuesta', 'Next suggestion'],
  proposed: ['Nouvelles propositions', 'Nuevas propuestas', 'New suggestions'],
  empty: ['Aucune nouvelle proposition.', 'Sin propuestas nuevas.', 'No new suggestions.'],
  consentTitle: ['Autoriser l’analyse IA ?', '¿Autorizar el análisis con IA?', 'Allow AI analysis?'],
  consent: [
    'BuildTrack enverra les images de cette vidéo et le son à Cloudflare Workers AI pour détecter les défauts.',
    'BuildTrack enviará las imágenes y el audio de este vídeo a Cloudflare Workers AI para detectar defectos.',
    'BuildTrack will send video frames and audio to Cloudflare Workers AI to identify defects.',
  ],
  keep: [
    'Votre brouillon sera conservé. Les propositions s’ajouteront à vos constats. Vous choisirez les réserves à créer.',
    'Se conservará su borrador. Las propuestas se añadirán a sus hallazgos. Usted elegirá las observaciones que se crearán.',
    'Your draft will be kept. Suggestions will be added to your findings. You decide which issues to create.',
  ],
  saveFirst: ['Les modifications seront enregistrées avant l’envoi.', 'Los cambios se guardarán antes del envío.', 'Your changes will be saved before sending.'],
  authorize: ['Autoriser et analyser', 'Autorizar y analizar', 'Allow and analyze'],
  analysisError: [
    'Analyse indisponible. Vos constats restent à l’écran. Vous pouvez réessayer ou continuer manuellement.',
    'Análisis no disponible. Sus hallazgos siguen en pantalla. Puede reintentar o continuar manualmente.',
    'Analysis unavailable. Your findings are still here. Retry or continue manually.',
  ],
  timeout: ['Résultat non reçu. Vos constats restent à l’écran.', 'No se recibió el resultado. Sus hallazgos siguen en pantalla.', 'No result received. Your findings are still here.'],
  conflict: [
    'Cette inspection a changé. Vos modifications restent à l’écran. Vérifiez la version avant de quitter.',
    'Esta inspección cambió. Sus cambios siguen en pantalla. Compruebe la versión antes de salir.',
    'This inspection changed. Your edits are still on screen. Check the version before leaving.',
  ],
  network: ['Connexion interrompue. Réessayez une fois le réseau rétabli.', 'Conexión interrumpida. Reintente cuando vuelva la red.', 'Connection lost. Retry when you’re back online.'],
  session: ['Session expirée. Reconnectez-vous avec le même compte.', 'La sesión caducó. Vuelva a entrar con la misma cuenta.', 'Session expired. Sign in with the same account.'],
  forbidden: ['Votre compte n’a plus accès à cette inspection.', 'Su cuenta ya no tiene acceso a esta inspección.', 'Your account no longer has access to this inspection.'],
  leave: ['Enregistrer le brouillon avant de quitter ?', '¿Guardar el borrador antes de salir?', 'Save your draft before leaving?'],
  saveLeave: ['Enregistrer et quitter', 'Guardar y salir', 'Save and exit'],
  stay: ['Continuer la saisie', 'Seguir editando', 'Keep editing'],
} as const;

export function reviewModeCopy(language: InspectionLanguage) {
  const index = language === 'fr' ? 0 : language === 'es' ? 1 : 2;
  return Object.fromEntries(Object.entries(labels).map(([k, values]) => [k, values[index]])) as Record<keyof typeof labels, string>;
}
