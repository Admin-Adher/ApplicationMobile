import type {Lang} from '../../../../lib/copilot/contracts';
import type {FittingKind} from './volume-fittings';
import type {Inspection,ProjectedFloor,VolumeLevel} from './volume-geometry';
import {inventory,wetRoomChecks} from './volume-room-inventory';
import css from './VolumeViewer.module.css';

const label:Record<FittingKind,[string,string,string]>={
  conveyor:['Convoyeur à vêtements','Garment conveyor','Transportador de uniformes'],
  cart:['Bac à linge probable','Likely laundry bin','Carro de ropa probable'],
  stand:['Portant mobile','Rolling garment rack','Perchero móvil'],
  desk:['Bureau équipé','Computer desk','Escritorio con equipo'],
  closetBay:['Module de dressing probable','Likely wardrobe module','Módulo de armario probable'],
  bathTub:['Baignoire','Bathtub','Bañera'],
  vanityDouble:['Meuble avec 2 vasques','Double vanity with 2 basins','Mueble con 2 lavabos'],
  vanitySingle:['Meuble avec vasque','Vanity with basin','Mueble con lavabo'],
  vanityRight:['Meuble avec vasque décentrée','Offset vanity with basin','Mueble con lavabo lateral'],
  shower:['Douche','Shower','Ducha'],
  bidetBowl:['Bidet','Bidet','Bidé'],
  wcBowl:['WC','Toilet','Inodoro'],
  washBasin:['Vasque','Basin','Lavabo'],
  shirtPress:['Presse à chemises probable','Likely shirt press','Probable prensa de camisas'],
  collarPress:['Presse à cols et poignets probable','Likely collar and cuff press','Probable prensa de cuellos y puños'],
  formFinisher:['Mannequin de finition probable','Likely form finisher','Probable maniquí de acabado'],
  trouserFinisher:['Tendeur de pantalons probable','Likely trouser finisher','Probable tensor de pantalones'],
  washer:['Lave-linge','Washing machine','Lavadora'],
  frontUnit:['Machine à porte frontale · cycle à confirmer','Front-opening machine · cycle unknown','Máquina de puerta frontal · ciclo por confirmar'],
  diningRect:['Table rectangulaire','Rectangular table','Mesa rectangular'],
  paddedSeat:['Fauteuil rembourré probable','Likely upholstered seat','Probable sillón tapizado'],
  diningRound:['Table ronde','Round table','Mesa redonda'],
  diningSquare:['Table carrée','Square table','Mesa cuadrada'],
  diningChair:['Chaise de restaurant','Dining chair','Silla de comedor'],
  deckSeat:['Banquette de terrasse','Terrace seat','Asiento de terraza'],
  deckChair:['Chaise longue probable','Likely sun lounger','Probable tumbona'],
  roundStand:['Guéridon probable','Likely side table','Probable mesa auxiliar'],
  bedStand:['Chevet probable','Likely bedside unit','Probable mesita de noche'],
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
type Props={lang:Lang;floor:ProjectedFloor;sheet?:VolumeLevel;
  names:Record<Inspection['kind'],string>;show:(kind:Inspection['kind'],index:number)=>void};

export function VolumeFittings({lang,floor,sheet,names,show}:Props){
  const t=(fr:string,en:string,es:string)=>lang==='fr'?fr:lang==='es'?es:en;
  const {items,unmatched}=inventory(floor,sheet),pending=sheet?.pendingFittings??[];
  const rooms=Array.from(new Set([...items,...pending].map(f=>f.room)));
  if(!rooms.length&&!unmatched.length)return null;
  const title=(i:typeof items[number])=>i.kind==='fittings'?fittingLabel(i.symbol,lang):names[i.kind]+
    (i.annex?t(' · rattachement probable',' · likely associated',' · asociación probable'):'');
  const rank=(name:string)=>!name?3:items.some(f=>f.room===name&&f.kind==='fittings'&&f.symbol==='conveyor')?0:
    items.some(f=>f.room===name&&f.kind==='fittings'&&f.symbol!=='rack')?1:2;
  const check=unmatched.filter(n=>!pending.some(f=>f.room===n));
  const missing=wetRoomChecks(items,check).filter(n=>!pending.some(f=>f.room===n));
  return <section className={css.examine}>
    <strong>{t('Équipements par pièce','Equipment by room','Equipos por espacio')}</strong>
    <span>{t('Interprétation du tracé et du nom de la pièce. Fonctions et hauteurs à confirmer.',
      'Based on symbols and room names. Verify functions and heights.',
      'Interpretación del trazado y del nombre del espacio. Comprueba las funciones y alturas.')}</span>
    {!!missing.length&&<details className={css.measure} style={{width:'100%'}}>
      <summary>{t('Sanitaires à vérifier','Check bathroom fixtures','Revisar sanitarios')} · {missing.length}</summary>
      <p>{t('Le nom de la pièce suggère un équipement que la 3D n’a pas identifié. Vérifie le symbole sur le PDF.',
        'The room name suggests a fixture that was not identified in 3D. Check the symbol on the PDF.',
        'El nombre sugiere un sanitario que no se identificó en 3D. Comprueba el símbolo en el PDF.')}</p>
      {missing.join(' · ')}
    </details>}
    {rooms.sort((a,b)=>rank(a)-rank(b)).map(room=>{
      const list=items.filter(f=>f.room===room),blocked=pending.filter(f=>f.room===room);
      return <details className={css.measure} key={room} style={{width:'100%'}}>
        <summary>{room||t('Pièce à préciser','Room unknown','Espacio por confirmar')} · {list.length}{blocked.length?' + '+blocked.length+' ?':''}</summary>
        <div className={css.examine}>{Array.from(new Set(list.map(title))).map(name=>{
          const set=list.filter(item=>title(item)===name);
          return <div key={name} style={{display:'flex',gap:4,width:'100%'}}>
            <button type="button" style={{flex:1,minWidth:0,whiteSpace:'normal'}} onClick={()=>show(set[0].kind,set[0].index)}>
              {name} ({set.length})
            </button>
            {set.length>1&&<select aria-label={name+' · '+room} value="" style={{maxWidth:'30%'}}
              onChange={e=>{const hit=set[Number(e.currentTarget.value)];if(e.currentTarget.value&&hit)show(hit.kind,hit.index);}}>
              <option value="" disabled>№</option>
              {set.map((item,i)=><option key={item.kind+item.index} value={i}>{i+1}</option>)}
            </select>}
          </div>;
        })}</div>
        {!!blocked.length&&<p>{t('Tracé en conflit avec le modèle, à vérifier sur le PDF.',
          'Conflicting geometry. Check these symbols on the PDF.',
          'Geometría en conflicto. Comprueba estos símbolos en el PDF.')} {Array.from(new Set(blocked.map(f=>f.kind)))
            .map(k=>fittingLabel(k,lang)+' ('+blocked.filter(f=>f.kind===k).length+')').join(', ')}</p>}
      </details>;
    })}
    {!!check.length&&<details className={css.measure} style={{width:'100%'}}>
      <summary>{t('Sans équipement identifié','No equipment identified','Sin equipos identificados')} · {check.length}</summary>
      <p>{t('À vérifier sur le PDF. Ces espaces peuvent être meublés.',
        'Check the PDF. These spaces may have furniture.',
        'Comprueba el PDF. Estos espacios pueden tener mobiliario.')}</p>
      {check.join(' · ')}
    </details>}
  </section>;
}
