// One mounted A canvas owns one comparison selection. A selection object
// represents a single tap, including retrying the very same page. This slot
// keeps only its identity and cancellation handle, never response data.
export function comparisonRead<T extends object>(
  start: (choice:T, controller:AbortController, current:()=>boolean)=>void,
) {
  let selected: {choice:T;controller:AbortController}|undefined;
  function cancel() {
    const active=selected;
    selected=undefined;
    active?.controller.abort();
  }
  function begin(choice:T) {
    if (selected?.choice===choice) return;
    cancel();
    const active={choice,controller:new AbortController()};
    selected=active;
    start(choice,active.controller,()=>selected===active);
  }
  return {begin,cancel};
}
