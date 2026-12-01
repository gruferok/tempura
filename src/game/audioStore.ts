import type { TrackSpec } from './types';

const DB_NAME = 'tempura_audio_store_v1';
const DB_VERSION = 1;
const STORE_NAME = 'audio_blobs';

export interface StoredAudioRecord {
  trackId: string;
  name: string;
  mimeType: string;
  size: number;
  savedAt: string;
  spec: TrackSpec;
  blob: Blob;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openAudioDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'trackId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveAudioBlob(
  trackId: string,
  spec: TrackSpec,
  blob: Blob,
  mimeType = blob.type || 'audio/mpeg'
): Promise<boolean> {
  const db = await openAudioDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredAudioRecord = {
        trackId,
        name: spec.name,
        mimeType,
        size: blob.size,
        savedAt: new Date().toISOString(),
        spec,
        blob,
      };
      store.put(record);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function loadAudioBlob(trackId: string): Promise<StoredAudioRecord | null> {
  const db = await openAudioDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(trackId);
      req.onsuccess = () => {
        db.close();
        resolve((req.result as StoredAudioRecord | undefined) ?? null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function listStoredAudioMeta(): Promise<Array<Omit<StoredAudioRecord, 'blob'>>> {
  const db = await openAudioDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        db.close();
        const rows = (req.result as StoredAudioRecord[] | undefined) ?? [];
        resolve(
          rows
            .map(({ trackId, name, mimeType, size, savedAt, spec }) => ({
              trackId,
              name,
              mimeType,
              size,
              savedAt,
              spec,
            }))
            .sort((a, b) => b.savedAt.localeCompare(a.savedAt))
        );
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      db.close();
      resolve([]);
    }
  });
}

export async function deleteAudioBlob(trackId: string): Promise<boolean> {
  const db = await openAudioDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(trackId);
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}
