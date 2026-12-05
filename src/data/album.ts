/**
 * The explorer's photo album (plan 4.7: thumbnails in IndexedDB). Each photo is a JPEG of the frame (960 px wide)
 * with its star score and caption. Kept on this device only.
 */
export interface Photo {
  id?: number
  at: number
  stars: 1 | 2 | 3
  /** Species id, 'herd', or '' (no animal in the frame). */
  subject: string
  caption: string
  /** What the score was made of, shown under the photo. */
  notes: string[]
  blob: Blob
  w: number
  h: number
}

export const ALBUM_MAX = 40
const DB = 'mara-album-v1'
const STORE = 'photos'

let db: Promise<IDBDatabase> | null = null
function open() {
  if (!db) {
    db = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1)
      r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true }) }
      r.onsuccess = () => resolve(r.result)
      r.onerror = () => reject(r.error)
    })
    db.catch(() => { db = null })
  }
  return db
}

function run<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(d => new Promise<T>((resolve, reject) => {
    const req = f(d.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}

export const addPhoto = (p: Photo) => run('readwrite', s => s.add(p)).then(id => id as number)
export const deletePhoto = (id: number) => run('readwrite', s => s.delete(id)).then(() => undefined)
export const countPhotos = () => run('readonly', s => s.count()).catch(() => 0)
/** Newest first. */
export const listPhotos = () => run<Photo[]>('readonly', s => s.getAll()).then(l => l.sort((a, b) => b.at - a.at)).catch(() => [] as Photo[])
