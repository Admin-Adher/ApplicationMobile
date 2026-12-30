import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {afterEach,expect,it,vi} from 'vitest';
import * as React from 'react';

afterEach(()=>vi.unstubAllGlobals());

it('keeps the active shape inspector distinct from feedback when a review refreshes',async()=>{
  vi.stubGlobal('React',React);
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/plan-reserve-workspace/VolumeReview.tsx')).href;
  const {VolumeReview}=await import(/* @vite-ignore */ url);
  function keys(revision:string,state:string){
    const quality={review:{revision,watch:[],automatic:[]},shapes:{state},report:{checked:1,repaired:0,remaining:0,issues:[]}};
    const node=VolumeReview({quality,lang:'fr',showing:false,label:'Test'});
    // Compare the actual sibling keys before React.Children rewrites them.
    const panels=node.props.children.flat().filter((x:unknown)=>React.isValidElement(x)&&typeof x.type==='function');
    expect(panels).toHaveLength(2);
    return panels.map((x:React.ReactElement)=>x.key);
  }
  const first=keys('revisionA','ready');
  expect(first[0]).not.toBe(first[1]);
  expect(keys('revisionA','saving')).toEqual(first);
  expect(keys('revisionB','ready').every((key:string)=>!first.includes(key))).toBe(true);
});
