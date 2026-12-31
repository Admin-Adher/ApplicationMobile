// Append only. The order is part of the canonical v1 object stored in R2.
// This module is also imported by the browser and the shape worker.
export const families=['basins','baths','toilets','bidets','beds','sofas','wardrobes','nightstands','consoles',
  'insetCounters','bathSurrounds','headboardBackings','stairs','tables','armchairs','chairs','loungers',
  'islands','cooktops','singleSinks','doubleSinks','counterSeats','lowTables','sideTables','coffeeTables',
  'benches','bayCabinets','serviceSinks','serviceCabinets','wallFaces','glazingFaces','doorFrames','partitionFaces',
  'serviceCounters','caseworkLinings','rugs','decks','walkways',
  'tapDetails','basinBacks','postDetails','railDetails','thresholdDetails',
  'jambDetails','trackDetails','swingDetails','openingDetails','passageDetails',
  'hallDetails','sideEntries','suiteEntries','sliderEntries','coverEdges',
  'slabEdges'] as const;

// A detail must be selected by a reviewer. A probable passage is never
// proof of a sliding mechanism. Existing rows keep their original order.
export const variants=[
  'hingedDoor','doubleLeafDoor','slidingDoor','pocketDoor','foldingDoor',
  'fixedWindow','hingedWindow','slidingWindow','frenchDoor','slidingBay',
  'facadeWall','interiorWall','partyWall','solidPartition','glassPartition','lowPartition',
  'straightStair','quarterStair','halfStair','angledLandingStair'
] as const;
export const kinds=[...families,...variants] as const;
type Kind=typeof kinds[number];
const doors=['hingedDoor','doubleLeafDoor','slidingDoor','pocketDoor','foldingDoor'] as const;
const glazing=['fixedWindow','hingedWindow','slidingWindow','frenchDoor','slidingBay'] as const;
const partitions=['solidPartition','glassPartition','lowPartition'] as const;
const walls=['facadeWall','interiorWall','partyWall',...partitions] as const;
const flights=['straightStair','quarterStair','halfStair','angledLandingStair'] as const;
const detail=new Set<Kind>(variants);
export const isVariant=(kind:Kind)=>detail.has(kind);
export function variantsFor(kind:Kind):readonly Kind[]{
  switch(kind){
    case 'doorFrames':case 'passageDetails':case 'sliderEntries':return doors;
    case 'glazingFaces':case 'openingDetails':return glazing;
    // A thick line may still be a partition. The thin-line detector
    // produces candidates only, never a structural determination.
    case 'wallFaces':return walls;
    case 'partitionFaces':return partitions;
    case 'stairs':return flights;
    default:return [];
  }
}
