'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {BuildTrackBrand} from '../_components/BuildTrackBrand';
import {VolumeViewer} from '../web/plan-reserve-workspace/VolumeViewer';
import {unlockPair} from '../../lib/private-volume-reader';
import {publishedAt,watchPrivateView,type PrivateView} from './private-view-refresh';
import css from './PrivateViewer.module.css';

const copy={
  fr:{name:'Lecteur 3D privé',back:'Retour à BuildTrack',title:'Ouvrir les maquettes',intro:'Utilise ta clé personnelle pour consulter les deux modèles en lecture seule.',key:'Clé personnelle',choose:'Choisir le fichier de clé',open:'Ouvrir en 3D',busy:'Vérification…',denied:'Clé invalide ou accès révoqué.',failed:'Ouverture impossible. Vérifie la connexion et réessaie.',locked:'Le lecteur est verrouillé.',privacy:'La clé reste dans cet onglet. Ferme le lecteur après utilisation.',close:'Verrouiller',snapshot:'Dernière publication',auto:'Actualisation automatique',updated:'Mise à jour reçue',note:'Lecture seule · Hauteurs estimées',switch:'Choix de la maquette'},
  en:{name:'Private 3D viewer',back:'Back to BuildTrack',title:'Open models',intro:'Use your personal key to view the two read-only models.',key:'Personal key',choose:'Select key file',open:'Open in 3D',busy:'Checking…',denied:'Invalid or revoked key.',failed:'Unable to open. Check your connection and try again.',locked:'Viewer locked.',privacy:'The key stays in this tab. Close the viewer when you finish.',close:'Lock',snapshot:'Last published',auto:'Automatic updates',updated:'Update received',note:'Read only · Estimated heights',switch:'Select a model'},
  es:{name:'Visor 3D privado',back:'Volver a BuildTrack',title:'Abrir maquetas',intro:'Usa tu clave personal para consultar los dos modelos en modo de solo lectura.',key:'Clave personal',choose:'Elegir archivo de clave',open:'Abrir en 3D',busy:'Verificando…',denied:'Clave no válida o acceso revocado.',failed:'No se pudo abrir. Comprueba la conexión e inténtalo de nuevo.',locked:'Visor bloqueado.',privacy:'La clave permanece en esta pestaña. Cierra el visor al terminar.',close:'Bloquear',snapshot:'Última publicación',auto:'Actualización automática',updated:'Actualización recibida',note:'Solo lectura · Alturas estimadas',switch:'Seleccionar modelo'}
};

export default function PrivateViewer({origin}:{origin:string}){
  const [lang,setLang]=useState<keyof typeof copy>('fr');
  const [view,setView]=useState<PrivateView>();
  const select=useRef<ReturnType<typeof watchPrivateView>|null>(null);
  const index=view?.index??0;
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState<'locked'|'failed'|'denied'>();
  const request=useRef<AbortController|null>(null);
  const file=useRef<HTMLInputElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const t=copy[lang];

  const lock=useCallback((why:'locked'|'failed'|'denied')=>{
    request.current?.abort();
    request.current=null;
    if(input.current)input.current.value='';
    select.current=null;
    setView(undefined);setBusy(false);setMessage(why);
  },[]);

  const failed=useCallback((err:unknown,active:AbortController)=>{
    if(request.current===active)lock(err instanceof Error&&err.message==='DENIED'?'denied':'failed');
  },[lock]);

  useEffect(()=>{
    const code=document.documentElement.lang.slice(0,2);
    if(code==='en'||code==='es')setLang(code);
    const hide=()=>lock('locked');
    window.addEventListener('pagehide',hide);
    return ()=>{window.removeEventListener('pagehide',hide);request.current?.abort();request.current=null;select.current=null;};
  },[lock]);

  async function open(source:string|File){
    if(request.current)return;
    const active=new AbortController();
    request.current=active;
    setMessage(undefined);setBusy(true);
    if(input.current)input.current.value='';
    try{
      if(typeof source!=='string'&&source.size>160)throw Error('DENIED');
      const key=(typeof source==='string'?source:await source.text()).trim();
      if(request.current!==active)return;
      const session=await unlockPair(key,origin,active.signal);
      if(request.current!==active)return;
      select.current=watchPrivateView(session,active.signal,next=>{
        if(request.current===active){setView(next);setBusy(false);}
      },error=>failed(error,active));
    }catch(error){failed(error,active);}
  }

  function switchTo(next:0|1){
    if(!select.current||next===index||busy)return;
    setBusy(true);
    select.current(next);
  }
  return <main className={css.page} lang={lang}>
    <header className={css.bar}>
      <a href="/web" aria-label={t.back} className={css.home}><BuildTrackBrand size="sm"/></a>
      <span className={css.name}>{t.name}</span>
      <select aria-label="Langue / Language / Idioma" value={lang} onChange={e=>setLang(e.target.value as keyof typeof copy)}>
        <option value="fr">FR</option><option value="en">EN</option><option value="es">ES</option>
      </select>
      {view&&<button type="button" onClick={()=>lock('locked')}>{t.close}</button>}
    </header>
    {!view?<div className={css.lock}>
      <section>
        <svg width="48" height="48" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
          <path d="M24 3 44 14v21L24 45 4 35V14L24 3Zm0 42V24L4 14m20 10 20-10M14 9l21 10v10"/>
        </svg>
        <h1>{t.title}</h1>
        <p>{t.intro}</p>
        <form autoComplete="off" onSubmit={e=>{e.preventDefault();void open(input.current?.value||'');}}>
          <label htmlFor="private-volume-key">{t.key}</label>
          <input ref={input} id="private-volume-key" type="password" autoComplete="off" spellCheck={false}
            disabled={busy} maxLength={70} placeholder="BT3-••••••••••••••••" required/>
          <button type="submit" className={css.primary} disabled={busy}>{busy?t.busy:t.open}</button>
          <input hidden ref={file} type="file" accept=".txt,text/plain" onChange={e=>{
            const selected=e.target.files?.[0];e.target.value='';if(selected)void open(selected);
          }}/>
          <button type="button" disabled={busy} onClick={()=>file.current?.click()}>{t.choose}</button>
        </form>
        {message&&<p role="status" className={css.message}>{t[message]}</p>}
        <small>{t.privacy}</small>
      </section>
    </div>:<>
      <nav className={css.switcher} aria-label={t.switch} aria-busy={busy}>
        {view.pair.levels.map((model,i)=><button type="button" key={model.id} aria-pressed={i===index}
          disabled={busy} onClick={()=>switchTo(i===0?0:1)}>{model.label}</button>)}
      </nav>
      <div className={css.stage}>
        <VolumeViewer key={view.pair.levels[index].id} levels={[view.pair.levels[index]]} activeId={view.pair.levels[index].id}
          onSelectPin={()=>{}} showPins={false} lang={lang} entryView={index===0?
            {yaw:-43,elevation:50,portraitYaw:-18,portraitElevation:62,cutaway:true}:
            {yaw:-20,elevation:48,portraitYaw:-65,portraitElevation:56,cutaway:false}}/>
      </div>
      <footer>
        <span>{t.note}</span>
        <span className={css.edition} role="status" aria-atomic="true">
          <span className={css.sync}>{view.updated?t.updated:t.auto}</span>
          <span>{t.snapshot} · {publishedAt(view.pair.edition,lang)}</span>
        </span>
      </footer>
    </>}
  </main>;
}
