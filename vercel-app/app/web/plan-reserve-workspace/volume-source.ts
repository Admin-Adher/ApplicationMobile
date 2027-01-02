import {wingAxes} from "./volume-wing-axes";
import {pavilionRooms} from './volume-pavilion';
import {guestRow} from './volume-guest-row';
import {finishWings} from './volume-finish-wings';
import {alignedJunctions} from './volume-aligned-junctions';
import {sharedBack} from './volume-shared-back';
import {doubleFront,recessedWing} from './volume-recessed-wing';
import {sittingRoom} from './volume-sitting-room';
import {withEnvelope} from './volume-envelope';
import {readingCorner} from './volume-reading-corner';
import {poolTerrace} from './volume-pool-terrace';
import {angledDeck} from './volume-angled-deck';
import {tileOpenings} from './volume-tile-openings';
import {wellAccess} from './volume-well-access';
import {facadeJoints} from './volume-facade-joints';
import {sleepingTraces} from "./volume-sleeping-traces";
import {twinBays} from './volume-twin-bays';
import {partitionMemory} from "./volume-partition-memory";
import {stairEvidence} from './volume-stair-evidence';
import {linkReturns} from './volume-link-returns';
import {turnFlight} from './volume-turn-flight';
import {poolPlans} from './volume-pool-plans';
import {terraceBasins} from './volume-terrace-basins';
import {courtyardSuite} from './volume-courtyard-suite';
import {serviceLanding} from './volume-service-landing';
import {suiteCabinets} from './volume-suite-cabinets';
import {dressingSuite} from './volume-dressing-suite';
import {fitBedroomWalls} from './volume-fit-bedroom-walls';
import {liftLobby} from './volume-lift-lobby';
import {bedAlcoves} from './volume-bed-alcoves';
import {wcReturns} from './volume-wc-returns';
import {washerSymbols} from './volume-washer-symbols';
import {wetBays} from './volume-wet-bays';
import {wallSignaturesFor} from './volume-wall-signatures';
import {recessCasework} from './volume-recess-casework';
import {curtainedBays} from './volume-curtained-bays';
import {bedroomCasework} from './volume-bedroom-casework';
import {mirroredPartitions} from './volume-mirrored-partitions';
import {printedCorners} from './volume-printed-corners';
import {offsetEntry,twinReturns} from './volume-offset-entry';
import {linkedWashrooms} from './volume-linked-washrooms';
import {longBedsides} from './volume-long-bedsides';
import {livingReturns} from './volume-living-returns';
import {poolRim} from './volume-pool-rim';
import {poolEnd} from './volume-pool-end';
import {cutReturn} from './volume-cut-return';
import {exposedElbow} from './volume-roof-elbow';
import {courtPockets} from './volume-court-pockets';
import {recessRails,recessJambs} from './volume-recess-rails';
import {cabinAccess} from './volume-cabin-access';
import {dressingLanding} from './volume-dressing-landing';
import {skewLounge} from './volume-skew-lounge';
import {loggiaSeating} from './volume-loggia-seating';
import {suiteDoors} from './volume-suite-doors';
import {residentialSanitary} from './volume-residential-sanitary';
import {paperOverlay,planCaption} from './volume-paper-overlay';
import {slabDimensions} from './volume-slab-dimensions';
import {wingReturns} from './volume-wing-returns';
import {landingEdge} from './volume-landing-edge';
import {outsideLanding} from './volume-outside-landing';
import {roofReturns} from './volume-roof-returns';
import {terraceFronts} from './volume-terrace-fronts';
import {glazingTips} from './volume-glazing-tips';
import {recoverTerraces} from './volume-recess-terrace';
import {detailFrame,detailRegistration} from './volume-detail-registration';
import {sideBoundaries} from './volume-side-boundaries';
import {traceShadedRoofs,supportedRoofs} from './volume-shaded-roofs';
import {sectionFrame,sectionRegistration} from './volume-section-registration';
import {bedroomSupport} from './volume-bedroom-support';
import {twinSets} from './volume-twin-sets';
import {wetLabels} from './volume-wet-labels';
import {singlePanSymbols} from './volume-single-pan';
import {liveWetAccess} from './volume-swing-pairs';
import {dashedBedroomSets} from './volume-bed-sets';
import {wetLinings} from './volume-wet-linings';
import {wetJunctions} from './volume-wet-junctions';
import {extraInteriors} from './volume-extra-interiors';
import {fitServiceSymbols} from './volume-fittings';
import {liveClosetSymbols,liveClosetFrames,wetLabelFrames} from './volume-closet-symbols';
import {livePanSymbols} from './volume-pan-symbols';
import {liveTubSymbols} from './volume-tub-symbols';
import {liveShowerSymbols} from './volume-shower-symbols';
import {vanitySymbols} from './volume-vanity-symbols';
import { ceilingSymbols, sheetPurpose } from './volume-sheet-purpose';
import { withoutConsoleEdges } from './volume-sofa-groups';
import { printedHeights, printedScale } from './volume-heights';
import type { WallTrace as Wall } from './volume-walls';
import type { FloorDetail } from './volume-footprint';
import type { Bay } from './volume-bays';
import { corroboratedCover, traceCover } from './volume-cover';
import type { Lang, PlanPin } from '../../../../lib/copilot/contracts';
import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis, PlanFeature, PlanMemory, Point } from '../../../../lib/copilot/plan-intelligence';
import type { Category, Review } from './volume-learning';
import { gridRegistration } from './volume-registration';
import { pairStairRuns } from './volume-stair-pairing';
import { insideRoom, type VolumeLevel } from './volume-geometry';

export type VolumeSheet = {
  projectId: string;
  planId: string;
  revision: string;
  version?: string;
  currentUrl?: string;
  label: string;
  building?: string;
  page?: number;
};

export type VolumeInput = VolumeSheet & {
  userId: string;
  lang: Lang;
  pins: PlanPin[];
  enabled: boolean;
  mountedPdf?:()=>Promise<Blob|undefined>;
  // Only an already mounted, revocable application blob is eligible.
  pilotUrl?: string;
  other?: VolumeSheet & { pins?: PlanPin[] };
};

type Axis = Point & {label: string};
export type SheetGeometry = {
  level: VolumeLevel;
  study?:()=>{sheet:SheetPixels;rooms:PlanFeature[]};
  withChecks?:(kinds:Category[])=>VolumeLevel;
  axes: Axis[];
  planRatio?: number;
  sections?: ReturnType<typeof sectionFrame>;
  detail?: ReturnType<typeof detailFrame>;
  // Keep the original measured lines independent from small corner joins.
  registrationWalls?: VolumeLevel['structuralWalls'];
  assetId?: string;
  uncertain: boolean;
};

export function volumeRoomAt(rooms: PlanFeature[], pin?: Point) {
  if (!pin) return;
  const matches = rooms.filter(r => r.kind === 'room' && !r.axis && r.polygon && r.polygon.length >= 3 &&
    insideRoom(pin, r.polygon));
  return matches.length === 1 ? matches[0] : undefined;
}

// The naming UI may legitimately have no suggestions. Use the same
// evidence requirement for reconstruction and the split/full viewers.
export function hasVolumeGeometry(level:Pick<VolumeLevel,'rooms'|'structuralWalls'|'footprints'>) {
  return !!level.rooms.length || !!(level.footprints?.length && level.structuralWalls?.length);
}

// These references are opaque registry identifiers. Never request a
// legacy URL directly, even when the file is in the same project.
export function legacyPlanRef(ref:string) {
  return /^https:\/\/buildtrack-files\.[a-z0-9-]+\.workers\.dev\/[^?#\s\\]+$/i.test(ref);
}

export function acceptsSource(sheet: VolumeSheet, file: {assetId:string;url:string;renderVersion?:unknown}) {
  if (!file.assetId || !file.url.startsWith('https://') || !sheet.revision) return false;
  if (sheet.revision.startsWith('btmedia://')) {
    return sheet.revision === 'btmedia://' + file.assetId &&
      (!sheet.version || sheet.version === file.renderVersion);
  }
  // Old rows do not carry the asset UUID. Fail closed if the independently
  // resolved current object and the fresh sheet grant no longer agree.
  if (!sheet.currentUrl || !sheet.currentUrl.startsWith('https://')) return false;
  try {
    const current = new URL(sheet.currentUrl), granted = new URL(file.url);
    return current.origin === granted.origin && current.pathname === granted.pathname &&
      !current.username && !current.password && !granted.username && !granted.password;
  } catch { return false; }
}

export function floorNumber(label: string) {
  const name = label.trim().toUpperCase().replace(/\s+/g,'');
  if (/^(RDC|REZ-DE-CHAUSSÉE|REZ-DE-CHAUSSEE|GROUND|GF|PB)$/.test(name)) return 0;
  if (/^(?:R|NIVEAU|NIV\.?|LEVEL|NIVEL|ÉTAGE|ETAGE|L)?[+-]?\d{1,2}$/.test(name)) {
    return Number(name.match(/[+-]?\d+$/)![0]);
  }
  if (/^(SS|B)\d{1,2}$/.test(name)) return -Number(name.match(/\d+$/)![0]);
}

export function adjacentSheets(a: VolumeSheet, b: VolumeSheet) {
  const x = floorNumber(a.label), y = floorNumber(b.label);
  return x !== undefined && y !== undefined && Math.abs(x-y) === 1 &&
    !!a.projectId && a.projectId === b.projectId && !!a.building?.trim() &&
    a.building === b.building && a.planId !== b.planId && a.revision !== b.revision &&
    !/^(?:sans bâtiment|unknown|all|sin edificio|no building)$/i.test(a.building.trim());
}

// Require a non-collinear structural grid with unambiguous corresponding
// bubbles. Never align levels by the view bounds, by labels of rooms, or
// by the outlines of the paper. We support translation only.
function sheetOffset(a: SheetGeometry, b: SheetGeometry): Point | undefined {
  const left = a.level, right = b.level;
  if (Math.abs((left.width / left.height) / (right.width / right.height) - 1) > .001) return;
  if (left.metersPerWidth && right.metersPerWidth &&
      Math.abs(left.metersPerWidth / right.metersPerWidth - 1) > .001) return;
  const group = (axes: Axis[]) => {
    const labels = new Map<string,Point[]>();
    for (const axis of axes) {
      const key = axis.label.trim().toUpperCase();
      if (!/^(?:[A-Z]{1,2}|\d{1,3})$/.test(key)) continue;
      const row = labels.get(key) ?? [];
      row.push(axis);
      labels.set(key,row);
    }
    return labels;
  };
  const labels = group(b.axes);
  const matches: {left:Point;right:Point}[] = [];
  let letters = 0, numbers = 0;
  for (const [label, pts] of group(a.axes)) {
    const others = labels.get(label);
    if (!others || pts.length !== others.length || pts.length > 2) continue;
    if (pts.length === 2) {
      // Match opposite ends in physical order, including sheets where
      // numbering originates from the opposite corner in the PDF stream.
      const key = Math.abs(pts[1].x - pts[0].x) > Math.abs(pts[1].y - pts[0].y) ? 'x' : 'y';
      if (Math.abs(pts[1][key] - pts[0][key]) < 8) return;
      pts.sort((x,y) => x[key] - y[key]);
      others.sort((x,y) => x[key] - y[key]);
    }
    if (/^\d/.test(label)) numbers++;
    else letters++;
    pts.forEach((point,i) => matches.push({left:point,right:others[i]}));
  }
  if (letters < 2 || numbers < 2) return sectionRegistration(a,b);
  const x = matches.reduce((n,m) => n + m.left.x - m.right.x, 0) / matches.length;
  const y = matches.reduce((n,m) => n + m.left.y - m.right.y, 0) / matches.length;
  if (!Number.isFinite(x+y) || Math.hypot(x,y) > 20 ||
      matches.some(m => Math.hypot(m.left.x - m.right.x - x, m.left.y - m.right.y - y) > .15)) return gridRegistration(a,b);
  const origin = matches[0].left;
  // Twice the area of a triangle of grid points in page percentages.
  if (!matches.some(({left:p}) => matches.some(({left:q}) =>
    Math.abs((p.x-origin.x)*(q.y-origin.y) - (p.y-origin.y)*(q.x-origin.x)) >= 60))) return;
  return {x,y};
}

export function combineLevels(base: SheetGeometry, extra?: SheetGeometry): VolumeLevel[] {
  const current = [base.level];
  if (!extra || !base.assetId || !extra.assetId || base.assetId === extra.assetId) return current;
  const a = floorNumber(base.level.label), b = floorNumber(extra.level.label);
  if (a === undefined || b === undefined || Math.abs(a-b) !== 1) return current;
  const left=base.level.metersPerWidth,right=extra.level.metersPerWidth;
  const conflict=left&&right&&Math.abs(left/right-1)>.001;
  if(conflict){
    const shift=paperOverlay(base,extra,gridRegistration(base,extra));
    if(!shift)return current;
    // Uncalibrated copies are confined to this visual comparison. Never
    // pair stairs or propagate elevations across conflicting calibrations.
    const relative=(level:VolumeLevel)=>({...level,metersPerWidth:undefined,printScale:undefined,
      elevation:undefined,ceilingMeters:undefined,floorToFloorMeters:undefined,cover:undefined});
    const first=relative(base.level),second={...relative(extra.level),offset:shift};
    const [below,above]=a<b?[first,second]:[second,first];
    return [below,supportedRoofs(below,above)];
  }
  const offset = sheetOffset(base,extra);
  if (!offset) {
    // A detail is eligible only with independent printed and structural
    // controls for both drawings. Keep the two original levels immutable.
    const [below,above]=a<b?[base,extra]:[extra,base];
    const aligned=detailRegistration(below,above);
    return aligned?linkReturns(below.level,aligned):current;
  }
  const next = {...extra.level,offset};
  const [lower,upper]=a<b ? [base.level,next] : [next,base.level];
  const matched=corroboratedCover(lower,upper);
  const aligned=roofReturns(lower,supportedRoofs(lower,upper));
  return linkReturns(lower,pairStairRuns(lower,matched||!aligned.cover?aligned:{...aligned,cover:undefined}));
}

export async function volumeCandidates(analysis:PlanAnalysis,memory:PlanMemory,lang:Lang){
  const { comparisonFeatures, suggestZones } = await import('../../../../lib/copilot/plan-intelligence');
  const features=comparisonFeatures(analysis,memory);
  function local(data:PlanMemory,features:ReturnType<typeof comparisonFeatures>){
    const explicit = features.filter(f => f.kind === 'room' && !f.axis && !f.candidate &&
      !!f.polygon && f.polygon.length >= 3);
    // Preserve the reader's rejection and overlap checks. Inferred closed
    // areas must coincide with an observed interior polygon on this sheet.
    // Never extrude a pin radius, slope, open recess, learned label, or arc.
    const observed = new Set(analysis.interiors?.filter(i => !i.fragment && !i.terrace && !i.sharedFor &&
      i.polygon && i.polygon.length >= 3).map(i => i.polygon));
    const outlines = observed.size ? suggestZones(analysis,data,features,[],lang).filter(f =>
      f.kind === 'room' && !f.reference && f.polygon && observed.has(f.polygon)) : [];
    return [...explicit,...outlines].map(({id,label,kind,x,y,polygon,confirmed,candidate,reference}) =>
      ({id,label,kind,x,y,polygon,confirmed,candidate,reference}));
  }
  const candidates=local(memory,features);
  // A registered room from another sheet can suppress several legitimate
  // suggestions in the naming UI. It is not evidence of a void or a slab.
  // Compute physical support independently, still applying every manual
  // edit and rejection on this sheet. Never attach a pin to this extra pass.
  if(!memory.references?.length)return {features,candidates,structure:candidates};
  const source:PlanMemory={version:memory.version,revisions:memory.revisions};
  const structure=local(source,comparisonFeatures(analysis,source));
  return {features,candidates,structure};
}

// Only retain straight ink runs aligned with a corrected boundary.
// Never generate a line from the outline itself, bridge a break, or
// overlap an existing return, aperture, rail or flight.
function patchWalls({width:w,height:h}:{width:number;height:number},fixes:PlanFeature[],added:Wall[],
  walls:Wall[],protectedLines:Wall[],stairs:Point[][]){
  if(added.length>128||walls.length+added.length>480||fixes.length>128)return [];
  const reach=Math.max(3,Math.max(w,h)*.004);
  if(fixes.some(f=>!f.polygon||f.polygon.length>128))return [];
  const sides=fixes.flatMap(f=>f.polygon?.map((a,i,p)=>({a,b:p[(i+1)%p.length]}))??[]);
  const guards=[...protectedLines,...stairs.flatMap(q=>q.map((a,i)=>({a,b:q[(i+1)%q.length]})))];
  if(sides.length>2048||guards.length>512)return [];
  return added.filter(({a,b})=>{
    const horizontal=Math.abs(a.y-b.y)<1e-6;
    if(!horizontal&&Math.abs(a.x-b.x)>1e-6)return false;
    const along=(p:Point)=>horizontal?(p.x-a.x)*w/100:(p.y-a.y)*h/100;
    const across=(p:Point)=>horizontal?(p.y-a.y)*h/100:(p.x-a.x)*w/100;
    const len=along(b);
    const overlap=(line:Wall)=>Math.min(len,Math.max(along(line.a),along(line.b)))-Math.max(0,Math.min(along(line.a),along(line.b)));
    const near=(l:Wall)=>Math.max(Math.abs(across(l.a)),Math.abs(across(l.b)))<reach;
    if(!(len>0)||!sides.some(l=>near(l)&&overlap(l)>.55*len))return false;
    if(walls.some(l=>near(l)&&overlap(l)>1))return false;
    return !guards.some(l=>overlap(l)>=-2&&Math.min(across(l.a),across(l.b))<reach&&Math.max(across(l.a),across(l.b))>-reach);
  });
}

export async function sheetGeometry(
  sheet: VolumeSheet, analysis: PlanAnalysis | undefined, memory: PlanMemory,
  pins: PlanPin[], lang: Lang, assetId?: string, image?: string, owner?: string,
  prepared?: {raster:SheetPixels; hints:(family:Review['family'])=>Category[]},
): Promise<SheetGeometry> {
  if (!analysis || !Number.isFinite(analysis.width + analysis.height) ||
      !(analysis.width > 0 && analysis.height > 0)) throw Error('EMPTY');
  const {features,candidates,structure}=await volumeCandidates(analysis,memory,lang);
  if (!candidates.length && ((!image && !prepared) || !structure.length)) throw Error('EMPTY');
  let rooms:PlanFeature[]=candidates;
  let accessRooms:PlanFeature[]|undefined;
  let raster:SheetPixels|undefined;
  let surfaces:Partial<VolumeLevel>={};
  let registrationWalls:VolumeLevel['structuralWalls'];
  if(image||prepared){
    const tools=await import('./volume-tools');
    const {readVolumeRaster,volumeFootprint,volumeSupportedRooms,traceVolumeWalls}=tools;
    raster=prepared?.raster??await readVolumeRaster(image);
    rooms=volumeSupportedRooms(raster,analysis,candidates);
    const bays:Bay[]=[];
    const measured=structure===candidates?rooms:volumeSupportedRooms(raster,analysis,structure);
    // Hiding the only tilted suggestions must not re-admit a background
    // polygon that failed the printed-rim check on the full drawing.
    // Apply the same veto only to that exact local polygon, never to a
    // revised contour, linked label or explicit user confirmation.
    if(measured.length!==structure.length&&structure!==candidates){
      const accepted=new Set(measured);
      const rejected=new Set(structure.filter(r=>!accepted.has(r)).map(r=>r.polygon));
      rooms=rooms.filter(r=>r.confirmed||r.reference||!rejected.has(r.polygon));
    }
    // Links may suppress every suggestion in the naming UI. Keep this
    // page's measured support for tracing and checks, never for pin
    // assignment. Require both a printed floor and walls in that case.
    if (!rooms.length && (!raster || !measured.length)) throw Error('EMPTY');
    if(structure!==candidates)accessRooms=measured;
    // comparisonFeatures checks the original contour, point and label,
    // then applies the reader's rejections and edits. Require that exact
    // polygon again, including the final raster-supported room selection.
    const fixes=new Map(memory.references?.filter(f=>f.originalPolygon&&!f.reference&&!f.candidate&&
      !f.confirmed&&!f.learned&&!f.inferred&&!f.axis)
      .map(f=>[f.id,f.polygon]));
    const accepted=fixes.size?new Set(rooms.map(r=>r.polygon)):undefined;
    const anchors=features.filter(f=>f.kind==='room'&&!f.axis&&!f.reference&&!f.polygon&&!f.candidate&&!f.confirmed);
    const detail:FloorDetail={
      corrections:accepted?features.filter(f=>f.polygon&&fixes.get(f.id)===f.polygon&&
        accepted.has(f.polygon)&&!f.reference&&!f.learned&&!f.inferred&&!f.confirmed&&!f.candidate):undefined,
      anchors,
    };
    const traced=volumeFootprint(raster,analysis,measured,bays,detail);
    const footprints=raster&&!detail.restored&&!detail.corrections?.length
      ?tools.recoverKitchenFloor(raster,tools.repairBoothSlab(raster,traced),anchors):traced;
    if(raster&&footprints.length){
      const {refineWallJoints,traceVolumeOpenings,traceBeds,traceStairFlights,clipStairWalls,traceGallery,
        traceSliders,traceTerraceEdges,tracePassage,lateralReturns,traceOutdoor,withoutBoothFronts,traceSanitary,traceSeating,
        completeReturns,refinePerimeters}=tools;
      registrationWalls=traceVolumeWalls(raster,footprints,detail.ink);
      const joined=refineWallJoints(completeReturns(raster,registrationWalls,bays),raster.width,raster.height);
      const gallery=traceGallery(raster,joined,footprints);
      const glass=traceSliders(raster,gallery.walls,footprints);
      const terraces=traceTerraceEdges(raster,glass.walls,footprints,measured,glass.sliders,analysis.interiors);
      const passage=tracePassage(raster,terraces.walls,footprints,glass.sliders);
      const flights=traceStairFlights(raster,registrationWalls,footprints,analysis.lines);
      const stairs=flights.map(f=>f.poly);
      const stairRuns=flights.map(({poly: _poly, ...run}) => run);
      const {boothSofas,boothFronts,pairedSofas,...outdoor}=traceOutdoor(raster,analysis.interiors,glass.sliders,footprints);
      const perimeter=refinePerimeters(raster,footprints,lateralReturns(raster,passage.walls,glass.sliders,footprints),
        glass.sliders,stairs,[...gallery.rails,...terraces.edges],measured,outdoor);
      const walls=clipStairWalls(perimeter.walls,flights);
      const openings=traceVolumeOpenings(raster,walls,perimeter.footprints);
      const {beds,structuralWalls,footprints:floor}=traceBeds(raster,measured,footprints,{
        structuralWalls:walls,footprints:perimeter.footprints,openings:[...openings,...glass.sliders],stairs,
      });
      const cover=traceCover(raster,footprints,stairs);
      const fixtures=traceSanitary(raster,perimeter.footprints);
      const seating=traceSeating(raster,perimeter.footprints,glass.sliders,[...walls,...openings,...passage.thresholds,...gallery.posts,...perimeter.rails]);
      const cleaned=withoutConsoleEdges(structuralWalls,seating.consoles,
        [...openings,...glass.sliders,...passage.thresholds,...perimeter.rails],raster.width,raster.height);
      const background=withoutBoothFronts(cleaned,boothFronts,raster.width,raster.height,
        [...openings,...glass.sliders,...passage.thresholds,...perimeter.rails,...gallery.posts]);
      if(pairedSofas&&!seating.sofas.length)seating.sofas.push(...pairedSofas);
      if(boothSofas)seating.sofas.push(...boothSofas);
      const restored=floor===footprints?detail.restored:undefined;
      const equipped=floor===footprints?detail.equipped:undefined;
      // Even-odd tracing of the two ring sets isolates the added floor.
      // Never re-run wall alignment or registration on the larger slab.
      const extra=restored&&detail.corrections?patchWalls(raster,detail.corrections,traceVolumeWalls(raster,[...footprints,...restored]),
        background,[...openings,...glass.sliders,...passage.thresholds,...perimeter.rails,...gallery.posts],stairs):[];
      surfaces={...outdoor,...fixtures,...seating,decks:perimeter.decks,footprints:equipped??restored??floor,texture:image,
        structuralWalls:extra.length?[...background,...extra]:background,openings,beds,stairs,stairRuns,cover,
        thresholds:passage.thresholds,posts:gallery.posts,rails:perimeter.rails,sliders:glass.sliders};
    }
  }
  if (!hasVolumeGeometry({...surfaces,rooms})) throw Error('EMPTY');
  const axes = features.filter(f => f.axis && f.kind === 'symbol' && !f.reference && !f.candidate)
    .map(({x,y,label}) => ({x,y,label}));
  const metersPerWidth = memory.metersPerWidth && Number.isFinite(memory.metersPerWidth) &&
    memory.metersPerWidth > 0 ? memory.metersPerWidth : undefined;
  let study:SheetGeometry['study'];
  let withChecks:SheetGeometry['withChecks'];
  const purpose=sheetPurpose(analysis);
  const ceilingMarks=purpose==='ceiling'?ceilingSymbols(analysis.features,features):undefined;
  let level:VolumeLevel={...surfaces,...(purpose?{purpose}:{}),...(ceilingMarks?.length?{ceilingMarks}:{}),id:sheet.planId,label:sheet.label,width:analysis.width,height:analysis.height,rooms,pins,metersPerWidth,printScale:printedScale(analysis),...printedHeights(analysis,true)};
  if(raster&&level.footprints?.length){
    if(!level.cover&&purpose!=='ceiling'&&!analysis.partial){
      const patches=traceShadedRoofs(raster,analysis.lines,level.footprints);
      if(patches.length)level={...level,roofPatches:patches};
    }
    const {auditVolume,checkCourt,reviewIdentity,readReview,observe}=await import('./volume-tools');
    const id=owner&&assetId?await reviewIdentity(owner,sheet.projectId,sheet.planId,assetId,
      sheet.version??'',sheet.page??1,level):undefined;
    // A background rebuild has no local vote or storage. Shared hints can
    // request extra checks but cannot veto the sheet's measured repairs.
    const review=id&&!prepared?readReview(id):undefined;
    const watch=review?.watch??[],automatic=review?.automatic??(id&&prepared?prepared.hints(id.family):[]);
    const pixels=raster;
    const detached=level.cover&&level.purpose==="furniture"&&!watch.length&&!level.rooms.some(r=>r.confirmed)&&
      (level.footprints?.length??0)>=2&&level.decks?.length===level.footprints?.length;
    const original=detached?wingAxes(pixels,level.stairs?.length===2?stairEvidence(pixels,level,analysis.lines):level):level;
    const options={watch,automatic,accessRooms,lines:analysis.lines};
    const result=auditVolume(raster,original,options);
    const symbols=(analysis as PlanAnalysis&{serviceSymbols?:unknown}).serviceSymbols;
    const furnish=(v:VolumeLevel)=>{
      // New revisions may not yet have a prepared vector overlay. Read
      // their own pixels only, never reuse the previous revision's objects.
      let layer=symbols;
      const source=v;let zones:PlanFeature[]=[];
      if(layer==null&&v.structuralWalls?.length&&v.footprints?.length&&v.purpose!=='ceiling'){
        const edited=new Set(memory.references?.filter(r=>r.originalPoint||r.originalPolygon).map(r=>r.id));
        zones=wetLabels(pixels,v,features.filter(f=>!edited.has(f.id)));
        if(zones.length)v={...v,rooms:[...v.rooms.filter(r=>!zones.some(f=>r.id===f.id)),...zones]};
        const banks=liveClosetSymbols(pixels,v);
        const showers=liveShowerSymbols(pixels,v),wetInteriors:[number,[number,number][]][]=[];
        const items=[...showers,...vanitySymbols(pixels,v,wetInteriors,showers.length),...liveTubSymbols(pixels,v),
          ...livePanSymbols(pixels,v),...singlePanSymbols(pixels,v),...banks];
        if(items.length)layer={version:1,width:v.width,height:v.height,items,wetInteriors,
          wetAccess:liveWetAccess(pixels,v),
          wetFrames:wetLabelFrames(pixels,zones).map(q=>q.map((p,i)=>p*(i%2?v.height:v.width))),
          ...(banks.length?{closetFrames:liveClosetFrames(pixels,v)}:{})};
      }
      const core=fitServiceSymbols(v,layer),extra=extraInteriors(pixels,core);
      const lined=wetLinings(pixels,wetJunctions(pixels,extra.length?{...core,fittings:[...core.fittings??[],...extra].slice(0,320)}:core));
      // Only a visual clip. Preserve the actual measured rooms for pins,
      // quantities and subsequent reviews, including all manual decisions.
      const aligned=bedroomSupport(pixels,zones.length?{...lined,rooms:source.rooms,wetClips:zones.map(r=>r.polygon!)}:lined);
      const furniture=dashedBedroomSets(pixels,aligned);
      const fronts=furniture.nightstands.map(([a,b,c,d])=>[d,c,b,a]);
      const singles=furniture.beds.length?{...aligned,beds:[...aligned.beds??[],...furniture.beds],
        ...(furniture.backings?.length?{headboardBackings:[...aligned.headboardBackings??[],...furniture.backings]}:{}),
        bedsideShelves:[...aligned.bedsideShelves??[],...furniture.shelves],
        nightstands:[...aligned.nightstands??[],...fronts],
        consoles:[...aligned.consoles??[],...furniture.consoles??[]]}:aligned;
      const pairs=twinSets(pixels,singles);
      if(!pairs.length&&!furniture.beds.length)return aligned;
      const owners=(key:'beds'|'nightstands'|'consoles')=>[
        ...(aligned[key]??[]).map(()=>''),...furniture.owners?.[key]??[],
        ...pairs.flatMap(q=>key==='nightstands'?[]:(q[key]??[]).map(()=>q.owner))];
      return {...singles,beds:[...singles.beds??[],...pairs.flatMap(q=>q.beds)],
        bedroomOwners:{beds:owners('beds'),nightstands:owners('nightstands'),consoles:owners('consoles')},
        consoles:[...singles.consoles??[],...pairs.flatMap(q=>q.consoles??[])]};
    };
    // Apply the same exclusions to the initial render and any later review.
    // Display repairs never become control points for level registration.
    const finish=(input:VolumeLevel,checks:readonly string[])=>{
      const furnished=furnish(input);
      if(analysis.partial||checks.some(k=>['slab','wall','glazing','door','stairs','outline','evidence'].includes(k)))return furnished;
      const edged=glazingTips(pixels,recoverTerraces(pixels,sideBoundaries(pixels,furnished),analysis.interiors));
      const left=landingEdge(pixels,edged,analysis.lines);
      const landings=outsideLanding(pixels,left,analysis.lines);
      const sides=wingReturns(pixels,slabDimensions(pixels,landings));
      const outside=terraceFronts(pixels,sides);
      const partitions=mirroredPartitions(pixels,outside,analysis.lines);
      const corners=printedCorners(pixels,partitions);
      const furnishedRooms=checks.includes('furniture')?corners:bedroomCasework(pixels,corners);
      const fixtures=checks.includes('sanitary')?furnishedRooms:residentialSanitary(pixels,furnishedRooms);
      const detailed=curtainedBays(pixels,suiteDoors(pixels,fixtures));
      if(checks.includes('furniture'))return detailed;
      const sanitary=!checks.includes('sanitary');
      const traced=wallSignaturesFor(pixels,recessCasework(pixels,detailed),analysis.lines);
      const wet=sanitary?wcReturns(pixels,washerSymbols(pixels,wetBays(pixels,traced))):traced;
      const lobby=liftLobby(pixels,bedAlcoves(pixels,wet));
      const fitted=fitBedroomWalls(pixels,suiteCabinets(pixels,lobby));
      const rooms=dressingSuite(pixels,fitted);
      const service=sanitary?courtyardSuite(pixels,serviceLanding(pixels,rooms)):rooms;
      const flights=turnFlight(pixels,terraceBasins(pixels,service),analysis.lines);
      const pools=poolPlans(pixels,stairEvidence(pixels,flights,analysis.lines),analysis.lines);
      const base=partitionMemory(pixels,pools);
      const recovered=twinBays(pixels,base,sanitary);
      const joined=facadeJoints(pixels,sleepingTraces(pixels,recovered));
      const deck=angledDeck(pixels,sanitary?wellAccess(pixels,joined):joined);
      const terrace=poolTerrace(pixels,deck,analysis.lines);
      const access=offsetEntry(pixels,recessRails(pixels,terrace));
      const seating=loggiaSeating(pixels,sanitary?sittingRoom(pixels,readingCorner(pixels,access)):access);
      const lounge=skewLounge(pixels,seating);
      const wetRooms=sanitary?linkedWashrooms(pixels,recessJambs(pixels,cabinAccess(pixels,dressingLanding(pixels,twinReturns(pixels,lounge))))):lounge;
      const edge=exposedElbow(pixels,poolRim(pixels,longBedsides(pixels,livingReturns(pixels,wetRooms))));
      const perimeter=poolEnd(pixels,cutReturn(pixels,edge));
      const wings=finishWings(pixels,sharedBack(pixels,alignedJunctions(pixels,doubleFront(pixels,sanitary?recessedWing(pixels,perimeter):perimeter,analysis.lines))));
      return pavilionRooms(pixels,guestRow(pixels,wings,sanitary));
    };
    const finished=withEnvelope(finish(result.level,watch),analysis.lines,analysis.partial);
    const checked=finished.envelope?.kind==='garden'&&!review?.vote
      ?checkCourt(raster,finished,analysis,result.report,options,auditVolume)
      :!review?.vote&&!analysis.partial?tileOpenings(raster,finished,result.report,options,auditVolume)
      :{level:finished,report:result.report};
    if(review)observe(review,checked.report);
    const display=analysis.partial||watch.length||review?.vote?checked.level:courtPockets(pixels,checked.level,analysis.lines);
    level={...display,quality:{report:checked.report,review}};
    // Revisit the original traces, never the geometry inferred by the first
    // pass. An explicit local assessment takes precedence for this page.
    if(review||prepared)study=()=>({sheet:pixels,rooms:accessRooms??rooms});
    if(review)withChecks=kinds=>{
      const extra=kinds.filter(k=>!watch.includes(k));
      if(!extra.length||review.vote)return level;
      // A shared check can arrive after the initial render and supersede
      // an automatic hint. Keep its explicit veto and show it only once.
      const explicit=[...watch,...extra];
      const hints=automatic.filter(k=>!explicit.includes(k));
      const second=auditVolume(pixels,original,{accessRooms,watch:explicit,automatic:hints,lines:analysis.lines});
      return {...withEnvelope(finish(second.level,explicit),analysis.lines,analysis.partial),quality:{report:second.report,review:{...review,watch:explicit,automatic:hints}}};
    };
  }else{
    // A room-only fallback cannot vouch for a slab, facade or opening.
    level.quality={report:{checked:0,repaired:0,remaining:1,issues:[{kind:'evidence',status:'review',count:1}]}};
  }
  return {
    assetId, axes, planRatio:axes.length?planCaption(analysis):undefined, detail:axes.length?detailFrame(analysis):undefined, sections:axes.length?undefined:sectionFrame(analysis,raster), registrationWalls, withChecks, study, uncertain: !!level.quality?.report.remaining || rooms.length!==candidates.length || !!analysis.partial || candidates.some(f=>f.candidate) || structure!==candidates ||
      features.some(f => f.kind === 'room' && !f.polygon?.length),
    level,
  };
}

export function visibleLevel(source: SheetGeometry, pins: PlanPin[], page: number): SheetGeometry {
  const checked = new Map(source.level.pins.map(p => [p.id,p]));
  const filtered = pins.filter(pin => {
    if (!pin.id || (pin.page ?? 1) !== page || !Number.isSafeInteger(pin.number) || pin.number < 1 ||
        ![pin.x,pin.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100)) return false;
    if (!source.assetId) return true; // Pilot input is scoped by the live plan workspace.
    const live = checked.get(pin.id);
    return !!live && live.x === pin.x && live.y === pin.y && live.number === pin.number && (live.page ?? 1) === page;
  });
  return {...source,level:{...source.level,pins:filtered}};
}
