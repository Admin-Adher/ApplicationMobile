import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

const mocks=vi.hoisted(()=>({
  clips:vi.fn(),list:vi.fn(),wait:vi.fn(),portal:vi.fn(),state:[] as unknown[],index:0,
  effects:[] as (()=>void|(()=>void))[],
}));
vi.mock('../vercel-app/app/inspection/client',()=>({webInspection:()=>mocks.list}));
vi.mock('../vercel-app/app/inspection/web-queue',()=>({listClips:mocks.clips}));
vi.mock('../vercel-app/app/inspection/session.module.css',()=>({default:{}}));
vi.mock('../vercel-app/lib/plan-read-priority',()=>({waitForInspectionCatalog:mocks.wait}));
// The Expo and web packages may have separate React installations.
const webRequire=createRequire(resolve(import.meta.dirname,'../vercel-app/package.json'));
const React=webRequire('react');
vi.doMock(webRequire.resolve('react-dom'),()=>({createPortal:mocks.portal}));
// The native test workspace has no browser. Exercise the real component's
// mount effect and button with stable state slots, without mounting a camera.
vi.doMock(webRequire.resolve('react'),()=>({
  ...React,
  useState(initial:unknown){
    const index=mocks.index++;
    if(index>=mocks.state.length)mocks.state[index]=initial;
    return [mocks.state[index],(value:unknown)=>{mocks.state[index]=value;}];
  },
  useRef(initial:unknown){
    const index=mocks.index++;
    return mocks.state[index]??={current:initial};
  },
  useMemo:(fn:()=>unknown)=>fn(),useCallback:(fn:unknown)=>fn,
  useEffect:(fn:()=>void|(()=>void))=>mocks.effects.push(fn),
}));
const web=resolve(import.meta.dirname,'../vercel-app/app');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
let unmount:(()=>void)|void;
async function mount(language='fr',catalogOnDemand?:boolean){
  const {default:entry}=await import(/* @vite-ignore */ pathToFileURL(resolve(web,'inspection/InspectionEntry.tsx')).href);
  const render=()=>{
    mocks.index=0;
    mocks.effects.length=0;
    const view=entry({owner:'owner',planId:'sheet',language,catalogOnDemand});
    return view?.props.children[0]?.props??view?.props;
  };
  render();
  unmount=mocks.effects[0]();
  await tick();
  return render;
}

describe('inspection access from a plan',()=>{
  beforeEach(()=>{
    vi.stubGlobal('React',React);
    vi.stubGlobal('document',{body:{}});
    mocks.clips.mockResolvedValue([]);
    mocks.list.mockResolvedValue({enabled:true,aiAvailable:true,inspections:[]});
  });
  afterEach(()=>{
    unmount?.();unmount=undefined;
    mocks.state.length=0;
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });
  it('only opts the web plan toolbar into deferred access',()=>{
    expect(readFileSync(resolve(web,'web/page.tsx'),'utf8')).toMatch(/<InspectionEntry\s[^>]*\bcatalogOnDemand\b/);
  });
  it.each([['fr','Inspection vidéo','Inspection IA'],['en','Video inspection','AI inspection'],
    ['es','Inspección de vídeo','Inspección IA']])('waits for the first click and verifies AI before labelling it in %s',async(lang,label,ai)=>{
    const render=await mount(lang,true);
    expect(mocks.clips).toHaveBeenCalledWith('owner','sheet');
    expect(mocks.wait).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    const button=render();
    expect(button['aria-label']).toBe(label);
    button.onClick();button.onClick();
    expect(render()['aria-busy']).toBe(true);
    expect(mocks.portal).not.toHaveBeenCalled();
    await tick();
    expect(mocks.list).toHaveBeenCalledOnce();
    expect(mocks.list).toHaveBeenCalledWith({action:'list',planId:'sheet'},expect.any(AbortSignal));
    expect(render()['aria-label']).toBe(ai);
    expect(mocks.portal).toHaveBeenCalledOnce();
  });
  it.each(['standalone','pending','unknown'])('keeps the automatic lookup for %s',async reason=>{
    if(reason==='pending')mocks.clips.mockResolvedValue([{start:{id:'local'}}]);
    if(reason==='unknown')mocks.clips.mockRejectedValue(Error('storage'));
    await mount('fr',reason==='standalone'?undefined:true);
    expect(mocks.wait).toHaveBeenCalledWith(expect.any(AbortSignal),reason==='pending');
    expect(mocks.list).toHaveBeenCalledOnce();
  });
  it.each(['SESSION','FORBIDDEN','disabled'])('does not open a dialog after %s',async reason=>{
    if(reason==='disabled')mocks.list.mockResolvedValue({enabled:false,inspections:[]});
    else mocks.list.mockRejectedValue(Error(reason));
    const render=await mount('fr',true);
    render().onClick();
    await tick();
    expect(render().role).toBe('status');
    expect(mocks.portal).not.toHaveBeenCalled();
  });
});
