import type { Plan } from '../lib/prescription';
import type { AiCase } from '../lib/aiCase';
import { scanTexture } from '../lib/scanSelection';

// Only an explicit Save persists geometry. Keep the lightweight index separate
// so opening setup does not load every mesh into memory. No file/patient names.
export type DraftHeader = { id: string; tooth: number; saved: number; paired?: boolean };
export type CrownDraft = DraftHeader & {
  data: Uint8Array; plan: Plan; workingSide: number;
  registration?: {source: AiCase; history: Uint8Array};
};

// Persist immutable copies, never live filesystem references. Avoid user names
// and local paths in both the index and the stored File metadata.
export async function snapshotPair(source:AiCase):Promise<AiCase> {
  const copy=async(file:File,name:string)=>new File([await file.arrayBuffer()],name,{type:file.type});
  const scans: [File,File]=await Promise.all([
    copy(source.scans[0],'scan-0.ply'),copy(source.scans[1],'scan-1.ply'),
  ]);
  const images:File[]=[];
  for(const [index,scan] of source.scans.entries()){
    const texture=scanTexture(scan,source.images);
    if(texture) images.push(await copy(texture,scans[index].name+'.png'));
  }
  const segments=await Promise.all(source.segments.map(async({file,tooth})=>
    ({tooth,file:await copy(file,'label_'+tooth+'.ply')})));
  return {...source,scans,images,segments,crown:await copy(source.crown,'tooth_crown.stl'),
    preparation:source.preparation && await copy(source.preparation,'prepared.ply')};
}

async function transact<T>(write: boolean, run: (tx: IDBTransaction) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('aibo-crown-drafts', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('headers', {keyPath:'id'});
      req.result.createObjectStore('drafts', {keyPath:'id'});
    };
    req.onblocked = () => reject(new Error('请关闭其他工作台页面后重试'));
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(['headers','drafts'], write ? 'readwrite' : 'readonly');
      tx.onabort = () => reject(tx.error ?? new Error('浏览器本地存储不可用'));
      try {
        const request = run(tx);
        tx.oncomplete = () => resolve(request.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally { db.close(); }
}

export function storeCrown(draft: CrownDraft) {
  const {id,tooth,saved} = draft;
  return transact(true, tx => {
    tx.objectStore('headers').put({id,tooth,saved,paired:!!draft.registration});
    return tx.objectStore('drafts').put(draft);
  });
}
export async function listCrowns(): Promise<DraftHeader[]> {
  const items = await transact<DraftHeader[]>(false, tx => tx.objectStore('headers').getAll());
  return items.sort((a,b) => b.saved - a.saved);
}
export function readCrown(id:string) {
  return transact<CrownDraft|undefined>(false, tx => tx.objectStore('drafts').get(id));
}
export function forgetCrown(id:string) {
  return transact(true, tx => {
    tx.objectStore('headers').delete(id);
    return tx.objectStore('drafts').delete(id);
  });
}
