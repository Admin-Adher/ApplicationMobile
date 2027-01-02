import {describe,expect,it} from 'vitest';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const web=createRequire(resolve(import.meta.dirname,'../vercel-app/package.json'));
const {createElement}=web('react');
const {renderToStaticMarkup}=web('react-dom/server');
const viewer=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/plan-reserve-workspace/VolumeViewer.tsx')).href;

const p=(x:number,y:number)=>({x,y});
const slab=[p(20,20),p(80,20),p(80,85),p(20,85)];
const voidRing=[p(50,40),p(50,50),p(60,50),p(60,40)];
const steps=[p(20,35),p(20,55),p(13,55),p(13,35)];
const sheet:VolumeLevel={id:'a',label:'A',width:600,height:600,pins:[],rooms:[],
  texture:'data:image/jpeg;base64,/9j/2Q==',footprints:[slab,voidRing],
  structuralWalls:[{a:slab[0],b:slab[1]}],suiteAccess:[{a:steps[0],b:steps[1]}],entrySteps:[steps]};
async function trace(levels:VolumeLevel[],yaw=0,assembled=false){
  const {VolumeTrace}=await import(/* @vite-ignore */ viewer);
  const scene=projectVolumes(prepareVolumes(levels,'a'),{...initialCamera,yaw,zoom:1.75,dx:13,dy:-19},760,490,'a',false,assembled);
  const html:string=renderToStaticMarkup(createElement('svg',null,
    createElement(VolumeTrace,{scene,assembled,uid:'test',choose:()=>{}})));
  return {html,scene};
}

describe('PDF trace beyond slab edges',()=>{
  it('keeps the complete sheet registered without extending the slab into exterior ink or voids',async()=>{
    for(const yaw of [-28,87,152]){
      const {html,scene:[floor]}=await trace([sheet],yaw);
      expect(html.match(/<image /g)).toHaveLength(1);
      expect(html).toContain('data-volume-sheet="full"');
      expect(html).not.toContain('clip-path=');
      expect(html).toContain('matrix('+floor.texture!.matrix.join(' ')+')');
      expect(html).toContain('fill-rule="evenodd"');
      expect(floor.footprints).toHaveLength(2);
      expect(html.match(/data-entry-face="tread"/g)).toHaveLength(2);
      const [a,b,c,d,e,f]=floor.texture!.matrix;
      for(const {x,y} of steps.slice(0,2)){
        expect(html).toContain((a*x+c*y+e).toFixed(2)+','+(b*x+d*y+f).toFixed(2));
      }
    }
  });
  it('shows only one full background beneath separated and assembled floors',async()=>{
    const other={...sheet,id:'b',texture:'data:image/jpeg;base64,/9j/AAAA/9k=',entrySteps:[]};
    for(const assembled of [false,true]){
      const {html}=await trace([other,sheet],26,assembled);
      expect(html.match(/data-volume-sheet="full"/g)).toHaveLength(1);
      expect(html.indexOf('data-volume-sheet')).toBeLessThan(html.indexOf('data-volume-slab'));
      expect(html.split('data-volume-slab')[0]).toContain(sheet.texture);
      expect(html).toContain('clip-rule="evenodd"');
      expect(html.match(/data-entry-face="tread"/g)).toHaveLength(2);
    }
  });
  it('rejects remote sources and does not add relief without a supported opening',async()=>{
    const {html}=await trace([{...sheet,texture:'https://example.invalid/sheet.jpg',suiteAccess:[]}]);
    expect(html).not.toContain('<image');
    expect(html).not.toContain('data-entry-face');
    expect(html).toContain('data-volume-slab');
  });
});
