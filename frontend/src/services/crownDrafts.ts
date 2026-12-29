import type { Plan } from '../lib/prescription';

// Only an explicit Save persists geometry. Keep the lightweight index separate
// so opening setup does not load every mesh into memory. No file/patient names.
export type DraftHeader = { id: string; tooth: number; saved: number };
export type CrownDraft = DraftHeader & { data: Uint8Array; plan: Plan; workingSide: number };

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
    tx.objectStore('headers').put({id,tooth,saved});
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
