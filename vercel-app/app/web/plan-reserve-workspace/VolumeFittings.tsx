import type {Lang} from '../../../../lib/copilot/contracts';
import type {Fitting,FittingKind} from './volume-fittings';
import css from './VolumeViewer.module.css';

const label:Record<FittingKind,[string,string,string]>={
  conveyor:['Convoyeur à vêtements','Garment conveyor','Transportador de uniformes'],
  cart:['Bac à linge probable','Likely laundry bin','Carro de ropa probable'],
  stand:['Portant mobile','Rolling garment rack','Perchero móvil'],
  desk:['Bureau équipé','Computer desk','Escritorio con equipo'],
  press:['Presse possible','Possible press','Posible prensa'],
  machine:['Appareil à identifier','Unidentified unit','Equipo por identificar'],
  drain:['Évacuation probable','Likely drain','Posible desagüe'],
  sink:['Cuve','Basin','Pileta'],
  worktop:['Plan de travail','Worktop','Encimera'],
  chair:['Siège','Seat','Asiento'],
  monitor:['Écran','Monitor','Monitor'],
  rack:['Rayonnage probable','Likely shelving','Estantería probable'],
};
export function fittingLabel(k:FittingKind,lang:Lang){
  return label[k][lang==='fr'?0:lang==='es'?2:1];
}
type Props={lang:Lang;items:Fitting[];pending?:Pick<Fitting,'kind'|'room'>[];show:(index:number)=>void};

export function VolumeFittings({lang,items,pending=[],show}:Props){
  const t=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  if(!items.length&&!pending.length)return null;
  const rooms=Array.from(new Set([...items,...pending].map(f=>f.room)));
  // Put the rooms with a distinctive symbol first. A room with only
  // withheld objects remains available for checking against the PDF.
  const rank=(name:string)=>items.some(f=>f.room===name&&f.kind==='conveyor')?0:
    items.some(f=>f.room===name&&f.kind!=='rack')?1:2;
  return <section className={css.examine}>
    <strong>{t('Équipements par pièce','Equipment by room','Equipos por espacio')}</strong>
    <span>{t('Interprétation du tracé et du nom de la pièce. Fonctions et hauteurs à confirmer.',
      'Based on symbols and room names. Verify functions and heights.',
      'Interpretación del trazado y del nombre del espacio. Comprueba las funciones y alturas.')}</span>
    {rooms.sort((a,b)=>rank(a)-rank(b)).map(room=>{
      const list=items.filter(f=>f.room===room),blocked=pending.filter(f=>f.room===room);
      return <details className={css.measure} key={room} style={{width:'100%'}}>
        <summary>{room} · {list.length}{blocked.length?' + '+blocked.length+' ?':''}</summary>
        <div className={css.examine}>{Array.from(new Set(list.map(f=>f.kind))).map(kind=>
          <button key={kind} type="button" onClick={()=>show(items.findIndex(f=>f.kind===kind&&f.room===room))}>
            {fittingLabel(kind,lang)} ({list.filter(f=>f.kind===kind).length})
          </button>)}</div>
        {!!blocked.length&&<p>{t('Tracé en conflit avec le modèle, à vérifier sur le PDF.',
          'Conflicting geometry. Check these symbols on the PDF.',
          'Geometría en conflicto. Comprueba estos símbolos en el PDF.')} {Array.from(new Set(blocked.map(f=>f.kind)))
            .map(k=>fittingLabel(k,lang)+' ('+blocked.filter(f=>f.kind===k).length+')').join(', ')}</p>}
      </details>;
    })}
  </section>;
}
