type Worker = import('pdfjs-dist/legacy/build/pdf.mjs').PDFWorker;
type Bytes = {data:Uint8Array};
export type SplitPdfOptions = {
  module: Promise<{PDFWorker:new()=>Worker}>;
  download?: (uri:string,signal:AbortSignal)=>Promise<Bytes>;
};

// Owned by one explicit click. The public worker can boot in parallel with
// the two authorization checks, but it never sees the URL or any bytes here.
export function splitPdf(options:SplitPdfOptions) {
  let worker:Worker|undefined;
  let closed=false;
  let started=false;
  let pending:{uri:string;control:AbortController;file:Promise<Bytes>}|undefined;
  const expire=setTimeout(close,12000);
  void options.module.then(pdfjs=>{
    if(closed)return;
    const candidate=worker=new pdfjs.PDFWorker();
    void candidate.promise.catch(()=>{
      if(worker===candidate){worker=undefined;candidate.destroy();}
    });
  }).catch(()=>{}); // Normal load still available if the optional start fails.
  function close(){
    clearTimeout(expire);
    closed=true;
    pending?.control.abort();
    pending=undefined;
    worker?.destroy();
    worker=undefined;
  }
  return {
    close,
    takeWorker(){
      const ready=worker;
      worker=undefined;
      close();
      return ready;
    },
    // Called only after checking the exact sheet digest and active session.
    // The no-store reader can use the time until React mounts its canvas.
    authorized(uri:string){
      if(started || closed || !options.download)return;
      started=true;
      const control=new AbortController();
      const file=options.download(uri,control.signal);
      void file.catch(()=>{}); // Surface the original error to the consumer.
      pending={uri,control,file};
    },
    takePdf(uri:string,signal:AbortSignal){
      signal.throwIfAborted();
      if(!pending || pending.uri!==uri)return;
      const {file,control}=pending;
      pending=undefined;
      const abort=()=>control.abort();
      signal.addEventListener('abort',abort,{once:true});
      return file.then(bytes=>{
        signal.throwIfAborted();
        return bytes;
      }).finally(()=>signal.removeEventListener('abort',abort));
    },
  };
}
