import {describe,expect,it,vi} from 'vitest';
import type { Input,Result } from '../lib/copilot/contracts';
import {auditBedrooms,auditGroups,roomAlignment,type FloorEvidence,type DrawingEvidence} from '../vercel-app/lib/copilot-bedroom-audit';
import type {Grid} from '../vercel-app/lib/copilot-grid';
import { ModelError,type ModelInput,type ModelResult } from '../vercel-app/lib/copilot-model';

const labels=['801','802','803','804'];
const full=[...labels,'805'];
const level='RDC';
const floors:FloorEvidence[]=[
  {building:'North',level,labels,estimated:0},
  ...['East','West'].map(building=>({building,level,labels:full,estimated:0})),
  {building:'House',level,labels:[],estimated:2}
];
const grid:Grid={vertical:[['1',14],['2',26],['3',41],['4',70],['5',107],['6',129]],
  horizontal:[['A',37],['B',49],['C',65],['D',88]]};
const drawing=(building:string,label:string,labels:string[]):DrawingEvidence=>({building,label,labels,level,grid,
  source:{kind:'plan',id:building,label}});
const drawings=[drawing('North','Slab',[]),drawing('East','Layout',full),drawing('West','Layout',full)];
const input:Input={task:'chat',lang:'fr',projectId:'demo',question:'Combien de chambres au total ?'};
const original:Result={mode:'rules',text:'16 chambres relevées',sources:[],warning:'À vérifier'};
const inventory={numbered:14,estimated:2,base:16,possible:17,extraLabel:'805'};
const response:ModelResult={text:'Calculated',citations:[1],inventory,settledNeurons:5.25};
describe('Independent verification of drawing inventory',()=>{
  it('only considers an extra room as possible on both peer grids and one missing identifier',()=>{
    const match=roomAlignment(floors,drawings)!;
    expect(match).toMatchObject({candidate:'805',vertical:6,horizontal:4,referenceBuildings:['East','West']});
    expect(roomAlignment(floors,drawings.slice(0,2))).toBeUndefined();
    expect(roomAlignment(floors,[drawings[0],drawings[1],{...drawings[2],labels:[...labels,'806']}])).toBeUndefined();
    expect(roomAlignment(floors,[{...drawings[0],label:'Unrelated sheet'},...drawings.slice(1)])).toBeUndefined();
    expect(roomAlignment(floors,[{...drawings[0],grid:undefined},...drawings.slice(1)])).toBeUndefined();
  });
  it('groups independently assigned identical layouts and does not include expected sums or candidate hints',async()=>{
    expect(auditGroups(floors).map(g=>g.copies)).toEqual([1,2,1]);
    const generate=vi.fn(async (_input:ModelInput)=>response);
    const result=await auditBedrooms(input,original,floors,roomAlignment(floors,drawings),[],generate,true);
    const request=generate.mock.calls[0][0];
    expect(request.images).toEqual([]);
    const survey=JSON.parse(request.context).bedroomSurvey;
    expect(survey.alignment).not.toHaveProperty('candidate');
    expect(survey).not.toHaveProperty('total');
    expect(result.mode).toBe('model');
    expect(result.warning).toContain('5.25');
    expect(result.warning).toContain('total possible 17');
    expect(result.text).toContain('17 chambres');
    expect(result.text).toContain('805');
    expect(result.sources.map(s=>s.id)).toEqual(['North','East','West']);
  });
  it('preserves local evidence when actual model output disagrees or settlement is absent',async()=>{
    for(const model of [{...response,inventory:{...inventory,possible:16,extraLabel:''}},
      {...response,settledNeurons:undefined}]){
      const result=await auditBedrooms(input,original,floors,roomAlignment(floors,drawings),[],async()=>model,true);
      expect(result.mode).toBe('rules');
      expect(result.warning).toContain('non validée');
      expect(result.text).toContain('17 chambres');
    }
  });
  it('does not spend on incomplete coverage and handles exhausted free quota',async()=>{
    const generate=vi.fn(async()=>{throw new ModelError('LIMIT')});
    const result=await auditBedrooms(input,original,floors,undefined,[],generate,false);
    expect(generate).not.toHaveBeenCalled();
    expect(result.mode).toBe('rules');
    const limited=await auditBedrooms(input,original,floors,undefined,[],generate,true);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(limited.mode).toBe('rules');
    expect(limited.warning).toContain('budget insuffisant');
  });
});
