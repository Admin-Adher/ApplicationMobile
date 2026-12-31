// Append only. The order is part of the canonical v1 object stored in R2.
// This module is also imported by the browser and the shape worker.
export const kinds=['basins','baths','toilets','bidets','beds','sofas','wardrobes','nightstands','consoles',
  'insetCounters','bathSurrounds','headboardBackings','stairs','tables','armchairs','chairs','loungers',
  'islands','cooktops','singleSinks','doubleSinks','counterSeats','lowTables','sideTables','coffeeTables',
  'benches','bayCabinets','serviceSinks','serviceCabinets','wallFaces','glazingFaces','doorFrames','partitionFaces',
  'serviceCounters','caseworkLinings','rugs','decks','walkways',
  'tapDetails','basinBacks','postDetails','railDetails','thresholdDetails',
  'jambDetails','trackDetails','swingDetails','openingDetails','passageDetails',
  'hallDetails','sideEntries','suiteEntries','sliderEntries','coverEdges',
  'slabEdges'] as const;
