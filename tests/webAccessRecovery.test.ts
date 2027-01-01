import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {describe,expect,it,vi} from 'vitest';
import {createWebT} from '../vercel-app/lib/i18n';

vi.mock('../vercel-app/app/_components/BuildTrackBrand',()=>({BuildTrackBrand:()=>null}));
vi.mock('@/lib/supabase-browser',()=>({supabaseBrowser:{}}));
vi.mock('@/lib/i18n',()=>import('../vercel-app/lib/i18n'));
vi.mock('@/lib/web-auth-feedback',()=>import('../vercel-app/lib/web-auth-feedback'));

const web=createRequire(resolve(import.meta.dirname,'../vercel-app/package.json'));
const {createElement}=web('react');
const {renderToStaticMarkup}=web('react-dom/server');
const path=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/BuildTrackAccess.tsx')).href;

describe.each([
  ['fr','Lecteur 3D privé','clé de lecture 3D'],
  ['en','Private 3D viewer','3D access key'],
  ['es','Visor 3D privado','clave de acceso 3D'],
] as const)('Private viewer access in %s',(language,label,hint)=>{
  it.each(['signin','session','profile'])('keeps a plain independent link during %s',async step=>{
    const {BuildTrackAccess}=await import(/* @vite-ignore */ path);
    const recovery=step==='signin'?undefined:{step,retry:vi.fn()};
    const html:string=renderToStaticMarkup(createElement(BuildTrackAccess,{language,onLanguageChange:vi.fn(),recovery}));
    expect(html.match(/href="\/lecture-3d"/g)).toHaveLength(1);
    expect(html).toContain(label);
    expect(html).toMatch(/href="\/lecture-3d" referrerPolicy="no-referrer"/i);
    if(recovery){
      expect(html).not.toContain('type="password"');
      expect(html).toContain(hint);
      expect(html).toContain(createWebT(language)('plans.retry'));
    }else expect(html).toContain('type="password"');
  });
});
