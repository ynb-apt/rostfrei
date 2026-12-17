// Lokale Dateien der Oberfläche (Hintergrundbild, Schrift, eigenes Icon) in
// IndexedDB. Sie bleiben auf dem Gerät und werden nirgendwohin gesendet.

const DB_NAME = 'rostfrei';
const STORE = 'assets';
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

function run(mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  }));
}

/** Liefert `{ type, name, data: ArrayBuffer }` oder null. */
export function getAsset(key) {
  return run('readonly', (s) => s.get(key)).then((v) => v || null).catch(() => null);
}

/** Speichert Daten als ArrayBuffer (zuverlässiger als Blobs in allen WebViews). */
export async function putAsset(key, blob, name = '') {
  const data = await blob.arrayBuffer();
  await run('readwrite', (s) => s.put({ type: blob.type || '', name, data }, key));
}

export function deleteAsset(key) {
  return run('readwrite', (s) => s.delete(key)).catch(() => {});
}

export function assetBlob(asset) {
  return asset && asset.data ? new Blob([asset.data], { type: asset.type || '' }) : null;
}
