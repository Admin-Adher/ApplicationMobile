import type {Lang, PlanPin} from '../../../../lib/copilot/contracts';
import type {Device} from './volume-navigation';

// The web plan list and its buttons use the same terminology for a punch item.
export function volumePins(lang:Lang){
  const t=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  const single=t('Réserve','Punch item','Incidencia');
  const plural=t('Réserves','Punch items','Incidencias');
  return {
    button:(n:number)=>(n===1?single:plural)+' ('+n+')',
    count:(n:number)=>n+' '+(n===1?single:plural).toLowerCase(),
    label:(pin:PlanPin)=>single+' '+pin.number+' · '+pin.title,
    show:t('Afficher les réserves','Show punch items','Mostrar incidencias'),
    hide:t('Masquer les réserves','Hide punch items','Ocultar incidencias'),
  };
}

export function volumeGuide(lang:Lang,device:Device,rotating:boolean){
  const t=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  const help=rotating
    ? t('Glissez pour pivoter. Maintenez Maj et glissez pour déplacer la vue.',
        'Drag to orbit. Hold Shift and drag to pan.',
        'Arrastra para girar. Mantén pulsada Mayús y arrastra para mover la vista.')
    : t('Glissez pour déplacer la vue. Pour pivoter, glissez avec le bouton droit ou maintenez Alt.',
        'Drag to pan. Right-drag or hold Alt and drag to orbit.',
        'Arrastra para mover la vista. Para girar, arrastra con el botón derecho o mantén pulsada Alt al arrastrar.');
  const gesture=device==='trackpad'
    ? t('Glissez avec deux doigts pour déplacer la vue. Pincez ou écartez les doigts pour zoomer autour du pointeur.',
        'Swipe with two fingers to pan. Pinch or spread to zoom at the pointer.',
        'Desliza dos dedos para mover la vista. Júntalos o sepáralos para cambiar el zoom en el puntero.')
    : device==='mouse'
    ? t('La molette zoome autour du pointeur. Maj + molette déplace la vue horizontalement.',
        'Scroll to zoom at the pointer. Shift + scroll pans horizontally.',
        'Usa la rueda para cambiar el zoom en el puntero. Mayús + rueda mueve la vista en horizontal.')
    : t('Défilez verticalement ou pincez pour zoomer autour du pointeur. Glissez en diagonale ou horizontalement pour déplacer la vue.',
        'Scroll vertically or pinch to zoom at the pointer. Swipe diagonally or horizontally to pan.',
        'Desplázate en vertical o pellizca para cambiar el zoom en el puntero. Desliza en diagonal o en horizontal para mover la vista.');
  const detail=t('Double-cliquez sur un détail pour zoomer. Maj + double-clic pour dézoomer.',
    'Double-click a detail to zoom in. Shift + double-click to zoom out.',
    'Haz doble clic en un detalle para acercarlo. Mayús + doble clic para alejarlo.');
  const keys=t('Flèches pour pivoter, Maj + flèches pour déplacer, + et − pour zoomer, 0 pour recentrer.',
    'Arrow keys to orbit, Shift + arrows to pan, + and − to zoom, 0 to recenter.',
    'Flechas para girar, Mayús + flechas para mover, + y − para cambiar el zoom, 0 para centrar.');
  return {help,gesture,detail,keys};
}

// Do not display raw exception messages from a file, transport or server.
export function volumeReadError(lang:Lang,code:string){
  const t=(fr:string,en:string,es:string)=>lang==='en'?en:lang==='es'?es:fr;
  switch(code){
    case 'EMPTY':return t('Aucun contour de pièce exploitable. Consultez le plan.',
      'No usable room outlines. Open the plan.','No hay contornos de habitaciones utilizables. Consulta el plano.');
    case 'SESSION':
    case 'FORBIDDEN':return t('Rouvrez la feuille pour vérifier votre accès au plan.',
      'Reopen the sheet to check your access to the plan.','Vuelve a abrir la hoja para comprobar tu acceso al plano.');
    case 'TIMEOUT':return t('La lecture du plan a pris trop de temps. Réessayez.',
      'The plan took too long to load. Try again.','El plano ha tardado demasiado en cargarse. Inténtalo de nuevo.');
    case 'INPUT':return t('Impossible de lire ce PDF. Vérifiez le fichier.',
      'Could not read this PDF. Check the file.','No se ha podido leer el PDF. Comprueba el archivo.');
    default:return t('La vue 3D est indisponible. Réessayez.',
      '3D view unavailable. Try again.','La vista 3D no está disponible. Inténtalo de nuevo.');
  }
}
