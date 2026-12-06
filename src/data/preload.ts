// The pictures and field clips the cards show, fetched behind the loading veil so nothing pops in afterwards.
import { asset } from '../asset'
import { SPECIES } from './species'
import { TILE_BY_ID } from './tiles'
import { loadMeter } from '../scene/runtime'

/**
 * Every picture of the UI: the species' posters and stamps, the stops' pictures, the reserve banner, the repair art
 * (InfoCard.tsx FIX_ART), the ranger badge (Modals.tsx) and the logo.
 */
export const PICTURES = [...new Set([
  asset('mara.svg'), asset('art/overview.webp'), asset('art/ui/rain_cloud.webp'), asset('art/ui/toolbox.webp'), asset('art/ui/ranger_badge.webp'),
  ...SPECIES.flatMap(s => [s.poster, s.art]), ...Object.values(TILE_BY_ID).map(t => t.art),
])]
export const VIDEOS = SPECIES.map(s => s.video)

/** Weights on the veil's bar (a model counts 1): a picture is ~30 KB, a clip ~250 KB, a model ~400 KB. */
const W = { picture: 0.1, video: 0.6 }
/** A picture or clip that does not come within this long counts as done (the veil never waits for good). */
const GIVE_UP = 15000

/**
 * Over http every picture and clip is fetched whole into memory (blob: URLs, used by the cards from then on, so
 * opening one never goes back to the server whatever its cache rules); the pictures are decoded too, and kept.
 */
const held: HTMLImageElement[] = []
const copies = new Map<string, string>()
/** From disk: the hidden players that read the clips, kept so they finish reading (not cut off half-way). */
const reading: HTMLVideoElement[] = []

/** The URL to show a picture or play a clip from: the copy fetched during loading, else the file. */
export const mediaSrc = (url: string) => copies.get(url) ?? url

const fromDisk = () => location.protocol === 'file:'

/** The whole file into memory, reporting its progress; null if it fails or takes longer than GIVE_UP. */
async function fetchCopy(url: string, type: string, progress?: (k: number) => void) {
  try {
    const stop = new AbortController()
    const t = setTimeout(() => stop.abort(), GIVE_UP)
    const r = await fetch(url, { signal: stop.signal })
    if (!r.ok) throw new Error(`${r.status}`)
    const total = Number(r.headers.get('content-length')) || 0
    let blob: Blob
    if (total && r.body && progress) {
      const reader = r.body.getReader(), parts: Uint8Array[] = []
      let got = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        parts.push(value); got += value.length
        progress(got / total)
      }
      blob = new Blob(parts as BlobPart[], { type })
    } else blob = await r.blob()
    clearTimeout(t)
    const copy = URL.createObjectURL(blob)
    copies.set(url, copy)
    return copy
  } catch (err) {
    console.warn('preload', url, err)
    return null
  }
}

export function expectMedia() {
  loadMeter.expect(PICTURES, W.picture, 'media')
  loadMeter.expect(VIDEOS, W.video, 'media')
}

/** Fetched (over http), then decoded; from disk (file://, where fetch is not allowed) only decoded. */
async function picture(url: string) {
  const src = fromDisk() ? url : (await fetchCopy(url, url.endsWith('.svg') ? 'image/svg+xml' : 'image/webp')) ?? url
  await new Promise<void>(resolve => {
    const img = new Image()
    img.decoding = 'async'
    img.src = src
    held.push(img)
    const t = setTimeout(resolve, GIVE_UP)
    img.decode().catch(() => {}).finally(() => { clearTimeout(t); resolve() })
  })
  loadMeter.set(url, 1)
}

/** Fetched whole (over http); from disk a hidden video element reads it until it could play through. */
async function clip(url: string) {
  if (!fromDisk()) await fetchCopy(url, 'video/mp4', k => loadMeter.set(url, 0.95 * k))
  else await new Promise<void>(resolve => {
    const v = document.createElement('video')
    v.muted = true; v.preload = 'auto'
    reading.push(v)
    const done = () => { clearTimeout(t); resolve() }
    const t = setTimeout(done, GIVE_UP)
    v.addEventListener('canplaythrough', done, { once: true })
    v.addEventListener('error', done, { once: true })
    v.src = url
  })
  loadMeter.set(url, 1)
}

/** Fetches them all: the pictures four at a time, the clips one after the other. */
export async function loadMedia() {
  const queue = [...PICTURES]
  const lane = async () => { for (let u = queue.shift(); u; u = queue.shift()) await picture(u) }
  await Promise.all([lane(), lane(), lane(), lane(), (async () => { for (const v of VIDEOS) await clip(v) })()])
}
