import {describe,expect,it,vi} from 'vitest';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {volumeGuide,volumePins,volumeReadError} from '../vercel-app/app/web/plan-reserve-workspace/volume-text';
import {createWebT} from '../vercel-app/lib/i18n';

// Render the actual web components without importing browser types or CSS
// into the native TypeScript build. No reader, network or canvas is needed.
const load=(file:string)=>import(/* @vite-ignore */ pathToFileURL(resolve(import.meta.dirname,
  '../vercel-app/app/web/plan-reserve-workspace',file+'.tsx')).href);
// Next and Expo can each have a different React installation. Resolve the
// renderer from the same package as the components, with a hoisted fallback.
const webRequire=createRequire(resolve(import.meta.dirname,'../vercel-app/package.json'));
const {createElement}=webRequire('react');
const {renderToStaticMarkup}=webRequire('react-dom/server');
const html=async(name:string,props:object)=>{
  const component=(await load(name))[name];
  return renderToStaticMarkup(createElement(component,props)) as string;
};
vi.mock('../vercel-app/app/web/plan-reserve-workspace/useVolumeSource',()=>({
  useVolumeSource:()=>({levels:[],loading:true}),
}));
vi.mock('../vercel-app/app/web/plan-reserve-workspace/volume-geometry',async original=>{
  const geometry=await original<typeof import('../vercel-app/app/web/plan-reserve-workspace/volume-geometry')>();
  // The server renderer has no ResizeObserver. Give the projector a viewport.
  return {...geometry,projectVolumes:(...args:Parameters<typeof geometry.projectVolumes>)=>{
    args[2]=940;args[3]=620;
    return geometry.projectVolumes(...args);
  }};
});

const labels={
  fr:['Côte à côte','Ajouter un niveau','Réserves','Lecture des contours…','Tracé PDF','Modèle estimatif',
    'Déplacer','Pivoter','Maj','deux doigts','molette','trop de temps','Hauteur sous plafond','3,05','Recharger les cotes','Escaliers','Épingle déplacée'],
  en:['Side by side','Add a level','Punch items','Reading outlines…','PDF overlay','Estimated model',
    'Pan','Orbit','Shift','two fingers','Scroll','too long','Ceiling height','3.05','Reload heights','Stairs','Pin moved'],
  es:['En paralelo','Añadir planta','Incidencias','Leyendo contornos…','Trazado PDF','Modelo estimado',
    'Mover','Girar','Mayús','dos dedos','rueda','demasiado','Altura libre','3,05','Recargar alturas','Escaleras','Pin movido'],
};
const pin={number:7,title:'A  B',status:'open',id:'pin',x:30,y:30};
const polygon=[{x:10,y:10},{x:60,y:10},{x:60,y:60},{x:10,y:60}];
const level={id:'a',label:'L1',width:600,height:400,rooms:[{id:'one',label:'Test',kind:'room',x:30,y:30,polygon}],
  footprints:[polygon],texture:'data:image/jpeg;base64,/9j/AAAA/9k=',pins:[pin]};

describe.each(['fr','en','es'] as const)('3D workspace (%s)',lang=>{
  const [split,add,plural,pending,overlay,estimated,pan,orbit,shift,two,scroll,timeout,ceiling,height,reload,stairs,moved]=labels[lang];
  it('localises the view switch and pins while leaving the PDF reader and plan names alone',async()=>{
    const bar=await html('PlanStudio',{projectId:'p',planId:'a',url:'test',page:1,lang,children:()=>createElement('i',null,'PDF'),
      selection:{mode:'volume',pins:[pin,{...pin,id:'other'}],choices:[{id:'b',level:'L2',name:'A  B'}]}});
    for(const text of [split,add,plural+' (2)',pending,'L2 · A  B','<i>PDF</i>'])expect(bar).toContain(text);
    expect(bar.match(/data-bt-i18n-skip="true"/g)).toHaveLength(2);
    const pins=volumePins(lang),t=createWebT(lang);
    expect(pins.button(2)).toBe(t('plans.reservesPanel')+' (2)');
    expect(pins.button(1)).not.toBe(plural+' (1)');
    expect(pins.label(pin)).toContain('7 · A  B');
    expect(t('plans.movedPin')).toBe(moved);
    expect(t('plans.selectPin',{number:7})).toContain('7');
    expect(t('plans.cachedPreview',{name:'A  B'})).toContain('A  B');
  });
  it('renders the PDF overlay and 3D commands, including accessible labels',async()=>{
    const view=await html('VolumeViewer',{lang,levels:[level],activeId:'a'});
    for(const text of [overlay,estimated,'aria-label="'+pan+'"','aria-label="'+orbit+'"']){
      expect(view).toContain(text);
    }
  });
  it('describes the selected device and orbit mode, not the default drag mode',()=>{
    const mouse=volumeGuide(lang,'mouse',false),pad=volumeGuide(lang,'trackpad',true);
    expect(mouse.gesture).toContain(scroll);
    expect(pad.gesture).toContain(two);
    expect(pad.gesture).not.toContain(scroll);
    expect(pad.help).toContain(shift);
    expect(mouse.help).toContain('Alt');
    expect(pad.keys).toContain('0');
    expect(pad.detail).toContain(shift);
    expect(volumeGuide(lang,'auto',false).gesture).not.toBe(pad.gesture);
  });
  it('keeps transport failures actionable and does not expose raw exception text',()=>{
    expect(volumeReadError(lang,'TIMEOUT')).toContain(timeout);
    expect(volumeReadError(lang,'SESSION')).toBe(volumeReadError(lang,'FORBIDDEN'));
    const messages=['INPUT','TIMEOUT','EMPTY','FORBIDDEN','internal_failure'].map(code=>volumeReadError(lang,code));
    expect(new Set(messages).size).toBe(5);
    expect(messages.join(' ')).not.toContain('internal_failure');
  });
  it('renders heights with local decimals, a translated conflict action and check categories',async()=>{
    const elevation={ceiling:3.05,opening:2.2,wardrobe:2.1,nightstand:.5,headboard:1.2,headboardBase:.1,
      tubRim:.55,counter:.7,basinRim:.8};
    const panel=await html('VolumeElevation',{lang,label:'L1',scaled:true,manual:true,
      session:{state:'conflict',canEdit:true,elevation}});
    for(const text of [ceiling,height+' m',reload,'role="status"'])expect(panel).toContain(text);
    const review=await html('VolumeReview',{lang,label:'L1',quality:{report:{checked:2,repaired:0,remaining:2,
      issues:[{kind:'stairs',status:'review',count:2}]}}});
    expect(review).toContain(stairs);
  });
});
