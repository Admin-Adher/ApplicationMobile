import { evaluateShapes,type Work } from './volume-shape-evaluation';

// No storage, network access or credentials. The caller terminates this
// short-lived worker on a sheet change, access expiry or completion.
self.onmessage=(event:MessageEvent<Work>)=>{
  self.postMessage(evaluateShapes(event.data));
};
