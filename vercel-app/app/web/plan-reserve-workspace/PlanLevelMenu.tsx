'use client';

import {useEffect,useRef,type ReactNode} from 'react';
import {groupSheetLevels} from './sheet-catalog';
import ui from './PlanLevelMenu.module.css';

function Branch({title,count,selected,search,children,nested=false}:{
  title:string;count:number;selected:boolean;search:boolean;children:ReactNode;nested?:boolean;
}){
  const element=useRef<HTMLDetailsElement>(null);
  useEffect(()=>{
    if(element.current&&(selected||search))element.current.open=true;
  },[selected,search]);
  return <details ref={element} className={nested?ui.nested:ui.branch} data-current={selected}>
    <summary><span>{title}</span><small>{count}</small></summary>
    <div className={ui.rows}>{children}</div>
  </details>;
}

export function PlanLevelMenu({plans,lang,selectedId,search,render}:{
  plans:any[];lang:string;selectedId?:string;search:boolean;render:(plan:any,nested:boolean)=>ReactNode;
}){
  const levels=groupSheetLevels(plans);
  const labels=lang==='en'?['General drawings','Room details','Other details','No level']:
    lang==='es'?['Planos generales','Detalles por habitación','Otros detalles','Sin nivel']:
      ['Plans d’ensemble','Détails par chambre','Autres détails','Sans niveau'];
  const contains=(s:any[])=>s.some(p=>String(p.id)===String(selectedId));
  if(levels.length<2&&!levels.some(g=>g.rooms.length||g.details.length))
    return <>{plans.map(p=>render(p,false))}</>;
  return <div className={ui.tree} data-bt-i18n-skip="true">
    {levels.map(g=><Branch key={g.key} title={g.label||labels[3]} count={g.all.length}
        selected={contains(g.all)} search={search}>
      {g.general.length>0&&<div className={ui.rows}>
        {(g.rooms.length>0||g.details.length>0)&&<strong className={ui.caption}>{labels[0]}</strong>}
        {g.general.map(p=>render(p,true))}
      </div>}
      {[g.rooms,g.details].map((s,i)=>s.length>0?<Branch key={i} title={labels[i+1]} count={s.length}
        nested selected={contains(s)} search={search}>
        {s.map(p=>render(p,true))}
      </Branch>:null)}
    </Branch>)}
  </div>;
}
