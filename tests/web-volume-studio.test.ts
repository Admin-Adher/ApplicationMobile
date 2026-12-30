import { describe, expect, it } from 'vitest';
import { clampMode, companionSheets, splitPercent } from '../vercel-app/app/web/plan-reserve-workspace/studio-model';
import { volumeRoomAt } from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';

describe('Drawing, volume and synchronized split', () => {
  const active = {id:'a', project:'project', name:'Sheet', type:'pdf', source:'btmedia://a',
    buildingId:'block', building:'East', levelId:'1', level:'R+1', revision:'A', count:1};
  const next = {...active, id:'b', source:'btmedia://b', level:'R+2',levelId:'2',version:'two'};

  it('only offers independently identifiable adjacent floors on the same building', () => {
    const sheets = [active, next, {...next,source:active.source}, {...next,source:'unbound'},
      {...next,level:'R+4'}, {...next,buildingId:'other'}, {...next,buildingId:''},
      {...next,project:'other'}, {...next,type:'image'}, {...next,levelId:active.levelId},
      {...next,level:'Technical'}, {...next,source:''}];
    expect(companionSheets(active,sheets)).toEqual([next]);
    expect(companionSheets({...active,buildingId:''},sheets)).toEqual([]);
    expect(companionSheets({...active,source:''},sheets)).toEqual([]);
    expect(companionSheets(undefined,sheets)).toEqual([]);
  });

  it('keeps unsaved drawings on their original page and limits split to sufficiently wide screens', () => {
    for (const mode of ['plan','volume','split'] as const) {
      expect(clampMode(mode,true,true,false)).toBe('plan');
      expect(clampMode(mode,false,false,false)).toBe('plan');
      expect(clampMode(mode,false,true,false)).toBe(mode);
    }
    expect(clampMode('split',false,true,true)).toBe('volume');
    expect(clampMode('plan',false,true,true)).toBe('plan');
  });

  it('keeps both drawings reachable while resizing', () => {
    expect([-100,33,45.6,50,67,140,NaN].map(splitPercent)).toEqual([33,33,46,50,67,67,50]);
  });

  it('highlights only one certain containership, never the closest label or a boundary', () => {
    const room:PlanFeature = {kind:'room',label:'Room',id:'r',x:10,y:10,
      polygon:[{x:0,y:0},{x:20,y:0},{x:20,y:20},{x:0,y:20}]};
    expect(volumeRoomAt([room],{x:7,y:8})).toBe(room);
    expect(volumeRoomAt([room],{x:0,y:8})).toBeUndefined();
    expect(volumeRoomAt([room],{x:21,y:11})).toBeUndefined();
    expect(volumeRoomAt([room,{...room,id:'r2'}],{x:7,y:8})).toBeUndefined();
    expect(volumeRoomAt([{...room,axis:true}],{x:7,y:8})).toBeUndefined();
    expect(volumeRoomAt([{...room,kind:'network'}],{x:7,y:8})).toBeUndefined();
  });
});

it('restores legacy companion selection only on the same building and adjacent floor',()=>{
  const first={id:'a',project:'p',name:'A',buildingId:'main',building:'Block',levelId:'g',level:'RDC',
    revision:'D',source:'https://buildtrack-files.example.workers.dev/one',type:'pdf',count:0};
  const next={...first,id:'b',source:'https://buildtrack-files.example.workers.dev/two',levelId:'f',level:'R+1'};
  expect(companionSheets(first,[first,next,{...next,buildingId:'alt'},{...next,source:'https://invalid.example/f'}])).toEqual([next]);
});
