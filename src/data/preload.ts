// The pictures the cards show, fetched behind the loading veil so nothing pops in afterwards. The field clips are not
// part of it: each loads when its play button is pressed (InfoCard.tsx), which keeps 2.3 MB off the opening download.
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

/** Weight of a picture on the veil's bar (a model counts 1): a picture is ~30 KB, a model ~400 KB. */
const W = 0.1
/** A picture that does not come within this long counts as done (the veil never waits for good). */
const GIVE_UP = 15000

/**
 * Over http every picture is fetched whole into memory (blob: URLs, used by the cards from then on, so opening one
 * never goes back to the server whatever its cache rules), then decoded, and kept.
 */
const held: HTMLImageElement[] = []
const copies = new Map<string, string>()

/** The URL to show a picture from: the copy fetched during loading, else the file. */
export const mediaSrc = (url: string) => copies.get(url) ?? url

const fromDisk = () => location.protocol === 'file:'

/** The whole file into memory; null if it fails or takes longer than GIVE_UP. */
async function fetchCopy(url: string, type: string) {
  try {
    const stop = new AbortController()
    const t = setTimeout(() => stop.abort(), GIVE_UP)
    const r = await fetch(url, { signal: stop.signal })
    if (!r.ok) throw new Error(`${r.status}`)
    const blob = new Blob([await r.arrayBuffer()], { type })
    clearTimeout(t)
    const copy = URL.createObjectURL(blob)
    copies.set(url, copy)
    return copy
  } catch (err) {
    console.warn('preload', url, err)
    return null
  }
}

export function expectMedia() { loadMeter.expect(PICTURES, W, 'media') }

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

/** Fetches them all, four at a time. */
export async function loadMedia() {
  const queue = [...PICTURES]
  const lane = async () => { for (let u = queue.shift(); u; u = queue.shift()) await picture(u) }
  await Promise.all([lane(), lane(), lane(), lane()])
}
