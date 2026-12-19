/**
 * Local IndexedDB cache storing ONLY generated word audio blobs (never camera images).
 * Keys strictly follow `lang:normalizedWord` (e.g. `ar:تُفَّاحَةٌ`, `en:apple`).
 */

const DB_NAME = 'toddler_vision_audio_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'word_audio';
const MAX_AUDIO_BLOB_BYTES = 512 * 1024; // 512 KB sanity cap per single word clip

let dbPromise: Promise<IDBDatabase | null> | null = null;

function buildCacheKey(lang: 'ar' | 'en', word: string): string {
  return `${lang}:${word.trim().toLowerCase()}`;
}

function openAudioDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

export async function getCachedWordAudio(
  lang: 'ar' | 'en',
  word: string,
): Promise<Blob | null> {
  const cleanWord = word.trim();
  if (!cleanWord) return null;

  const db = await openAudioDb();
  if (!db) return null;

  const key = buildCacheKey(lang, cleanWord);

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);

      req.onsuccess = () => {
        const value = req.result;
        if (value instanceof Blob && value.size > 0 && value.type.startsWith('audio/')) {
          resolve(value);
          return;
        }
        resolve(null);
      };

      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedWordAudio(
  lang: 'ar' | 'en',
  word: string,
  blob: Blob,
): Promise<void> {
  const cleanWord = word.trim();
  if (!cleanWord) return;

  // Hard guard: refuse anything that is not a reasonably sized audio Blob
  if (!blob.type.startsWith('audio/') || blob.size <= 0 || blob.size > MAX_AUDIO_BLOB_BYTES) {
    return;
  }

  const db = await openAudioDb();
  if (!db) return;

  const key = buildCacheKey(lang, cleanWord);

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(blob, key);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
