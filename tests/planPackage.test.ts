import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopilotError } from '../vercel-app/lib/copilot-input';
import { isPlanCatalog } from '../lib/copilot/catalog';

const services = vi.hoisted(() => ({
  auth: vi.fn(), gate: vi.fn(), open: vi.fn(), sign: vi.fn(), snapshot: vi.fn(), budget: vi.fn(), model: vi.fn(),
}));
vi.mock('next/server', () => ({ NextResponse: Response }));
vi.mock('../vercel-app/lib/server-auth', () => ({
  authenticateRequest: services.auth, enforcePrivateMediaClient: services.gate,
}));
vi.mock('../vercel-app/lib/rateLimit', () => ({ checkRateLimit: () => ({allowed:true}) }));
vi.mock('../vercel-app/lib/copilot-scope', () => ({
  resolveFile: services.sign, openScope: services.open, snapshot: services.snapshot,
}));
vi.mock('../vercel-app/lib/copilot-model', () => ({
  modelConfigured: () => true, readBudget: services.budget, ModelError: class extends Error {}, runModel: services.model,
}));
vi.mock('../vercel-app/lib/copilot-memory', () => ({}));
vi.mock('../vercel-app/lib/copilot-conversations', () => ({}));
vi.mock('../vercel-app/lib/copilot-engine', () => ({ catalog: (menu: unknown) => menu, answer: services.model }));

let handle: (request:Request, fileOnly:boolean) => Promise<Response>;
beforeAll(async () => {
  const url = pathToFileURL(resolve(import.meta.dirname, '../vercel-app/lib/copilot-http.ts')).href;
  handle = (await import(/* @vite-ignore */ url)).copilotRequest;
});
const file = {url:'https://test.invalid/file',assetId:'asset',planPins:[]};
const menu = {project:'Work',plans:[{id:'p',label:'Plan'}],reserves:[],companies:[],documents:[],visits:[]};
beforeEach(() => {
  vi.resetAllMocks();
  services.auth.mockResolvedValue({supabase:{},authority:{userId:'owner'}});
  services.gate.mockResolvedValue({allowed:true});
  services.open.mockResolvedValue({projectId:'s',enabled:true,canCreate:false,canExport:true});
  services.sign.mockResolvedValue(file);
  services.snapshot.mockResolvedValue(menu);
  services.budget.mockResolvedValue({remaining:0,limit:10});
});
afterEach(() => {
  vi.useRealTimers();
  expect(services.model).not.toHaveBeenCalled();
});
function read(optIn=true) {
  const headers = new Headers({'Content-Type':'application/json'});
  if (optIn) headers.set('X-BuildTrack-Plan-Catalog','1');
  return handle(new Request('https://test.invalid/api/copilot/file', {method:'POST',headers,
    body:JSON.stringify({task:'plan',projectId:'s',planId:'p',lang:'fr'})}),true);
}
describe('Plan file and optional plan picker', () => {
  it('authenticates once, scopes the picker, and preserves permissions and an exhausted allowance', async () => {
    const response=await read();
    expect(response.headers.get('cache-control')).toContain('no-store');
    const data=await response.json();
    expect(data).toMatchObject({...file,catalog:{...menu,canCreate:false,canExport:true,remaining:0}});
    expect(isPlanCatalog(data.catalog,'p')).toBe(true);
    expect(isPlanCatalog(data.catalog,'other')).toBe(false);
    expect(isPlanCatalog({...data.catalog,plans:[null]},'p')).toBe(false);
    expect(services.auth).toHaveBeenCalledTimes(1);
    expect(services.open).toHaveBeenCalledTimes(1);
    expect(services.open).toHaveBeenCalledWith(expect.anything(),expect.anything(),true,true);
    expect(services.snapshot).toHaveBeenCalledWith(expect.anything(),{task:'catalog',catalogFor:'plan',projectId:'s',lang:'fr'});
  });
  it('keeps older clients on the original contract', async () => {
    expect(await (await read(false)).json()).toEqual(file);
    expect(services.open).toHaveBeenCalledWith(expect.anything(),expect.anything(),true,false);
    expect(services.snapshot).not.toHaveBeenCalled();
    expect(services.budget).not.toHaveBeenCalled();
  });
  it('enforces the media policy returned with the current authorization without a second check',async()=>{
    services.auth.mockResolvedValueOnce({supabase:{},authority:{userId:'owner'},mediaGate:{allowed:false,status:426}});
    const response=await read();
    expect(response.status).toBe(403);
    expect(services.auth).toHaveBeenCalledWith(expect.anything(),undefined,expect.objectContaining({checkMediaClient:true}));
    expect(services.gate).not.toHaveBeenCalled();
    expect(services.open).not.toHaveBeenCalled();
    expect(services.sign).not.toHaveBeenCalled();
  });
  it('does not request files when the private media gate fails', async () => {
    services.gate.mockResolvedValue({allowed:false,status:403});
    expect((await read()).status).toBe(403);
    expect(services.sign).not.toHaveBeenCalled();
    expect(services.snapshot).not.toHaveBeenCalled();
  });
  it.each(['file','picker','absent'])('does not return any private data after refusal or stale selection (%s)',async mode => {
    if (mode==='file') services.sign.mockRejectedValue(new CopilotError('FORBIDDEN'));
    if (mode==='picker') services.snapshot.mockRejectedValue(new CopilotError('FORBIDDEN'));
    if (mode==='absent') services.snapshot.mockResolvedValue({...menu,plans:[]});
    const response=await read();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({code:'FORBIDDEN'});
  });
  it('can retry the picker separately when the optional list fails',async () => {
    services.snapshot.mockRejectedValue(new CopilotError('UNAVAILABLE'));
    expect(await (await read()).json()).toEqual(file);
  });
  it('keeps the verified picker without guessing the remaining quota when only the budget is slow',async () => {
    vi.useFakeTimers();
    services.budget.mockReturnValue(new Promise(() => {}));
    const pending=read();
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(150);
    expect(settled).toBe(true);
    const data=await (await pending).json();
    expect(data).toEqual({...file,catalog:{...menu,enabled:true,canCreate:false,canExport:true}});
    expect(isPlanCatalog(data.catalog,'p')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps the file-only fallback if the picker itself never completes', async () => {
    vi.useFakeTimers();
    services.snapshot.mockReturnValue(new Promise(() => {}));
    const pending=read();
    await vi.advanceTimersByTimeAsync(2600);
    expect(await (await pending).json()).toEqual(file);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('never applies the short quota deadline while menu visibility is pending', async () => {
    vi.useFakeTimers();
    services.budget.mockReturnValue(new Promise(() => {}));
    services.snapshot.mockImplementation(() => new Promise(resolve => {
      setTimeout(() => resolve({...menu,plans:[]}),400);
    }));
    const pending = read();
    await vi.advanceTimersByTimeAsync(450);
    expect((await pending).status).toBe(403);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('still returns the full menu when quota has arrived before a slow file', async () => {
    vi.useFakeTimers();
    services.sign.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve(file),900)));
    services.budget.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({remaining:0,limit:10}),600)));
    const pending = read();
    await vi.advanceTimersByTimeAsync(950);
    expect(await (await pending).json()).toMatchObject({...file,catalog:{remaining:0,limit:10}});
    expect(vi.getTimerCount()).toBe(0);
  });
});
