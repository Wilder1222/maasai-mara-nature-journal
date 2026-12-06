import { create } from 'zustand'
import type { SpeciesId } from '../data/species'
import type { TileId } from '../data/tiles'
import { isNight, periodOf, PRESET_HOUR, wrap24 } from '../scene/daylight'

export type Period = 'morning' | 'noon' | 'dusk' | 'night'
/**
 * Plan 9.3, four weathers: clear with a breeze, an East African shower, dry-season heat and dust, and the
 * fireflies of a clear night. A clear night is always 'fireflies' (they come out by themselves after dark), and
 * 'fireflies' turns back into 'clear' at dawn.
 */
export type Weather = 'clear' | 'rain' | 'dust' | 'fireflies'
export type View = 'orbit' | 'follow' | 'balloon'
export type HazardKind = 'tree' | 'water' | 'fire' | 'trap'
export type EcoTopic = HazardKind | 'offroad'
export type StampId = SpeciesId | 'ranger' | 'quiz'
export type Mood = 'calm' | 'angry'

export interface HazardInfo { name: string; kind: HazardKind; tile: TileId | null; damaged: boolean }

export type Card =
  | { type: 'species'; id: SpeciesId }
  | { type: 'tile'; id: TileId }
  | { type: 'eco'; topic: EcoTopic; name?: string }
  | { type: 'reserve' }

export interface Toast { text: string; tone: 'calm' | 'angry' | 'info' | 'warn' | 'good'; tick: number }

export const PENALTY: Record<HazardKind, number> = { tree: 12, water: 15, fire: 18, trap: 10 }

const STAMP_KEY = 'mara-passport-v1'
function loadStamps(): Partial<Record<StampId, number>> {
  try { return JSON.parse(localStorage.getItem(STAMP_KEY) ?? '{}') } catch { return {} }
}

interface GameState {
  status: 'loading' | 'ready' | 'missing' | 'error'
  statusText: string
  /**
   * Loading veil: share loaded (0..1) of everything the sandbox opens with (models, pictures and clips, sound); the
   * veil lifts (status 'ready') once all are in.
   */
  loadProgress: number
  /** The board (stage 1) is built and warm behind the veil: the other loads may start (runtime.afterFirstScreen). */
  boardUp: boolean
  /** All in; the veil waits for the click (进入沙盘) that may start the sound. `entered`: it came. */
  awaitEnter: boolean
  entered: boolean
  at: TileId
  dest: TileId | null
  view: View
  /** Hour of the day, 0..24 (the 24 h sun slider). */
  hour: number
  /** The period the hour falls in (labels, ambience); the presets are its snap points. */
  period: Period
  weather: Weather
  eco: number
  hazards: Record<string, HazardInfo>
  trap: string | null
  stamps: Partial<Record<StampId, number>>
  /** The latest temper reaction; `at` is performance.now() then (the photo mode scores the moment). */
  reaction: { id: SpeciesId; mood: Mood; tick: number; at: number } | null
  alert: { from: SpeciesId | 'fire'; tick: number } | null
  card: Card | null
  toast: Toast | null
  modal: null | 'passport' | 'quiz' | 'album'
  /** Plan 9.1 photo mode: the female explorer's camera, tilt-shift on, the HUD put away. */
  photo: boolean
  /** Photos in the album (IndexedDB, src/data/album.ts). */
  albumCount: number
  /**
   * The great migration (Herd.tsx), off until the 大迁徙 button: 'loading' fetches the far meshes and builds the
   * herd (`migrationLoad` 0..1); each press is then one lap across the Mara and back: 'on' while it runs, 'done'
   * when the herd is home (the button goes again). `migrationPhase` is what the herd is doing now, for the button;
   * `migrationRun` counts the laps asked for.
   */
  migration: 'off' | 'loading' | 'on' | 'done'
  migrationLoad: number
  migrationPhase: string
  migrationRun: number
  muted: boolean
  honk: number
  shake: number
  zoom: { delta: number; tick: number }

  setStatus: (status: GameState['status'], text?: string) => void
  enter: () => void
  travelTo: (id: TileId) => void
  arrive: (id: TileId) => void
  setView: (v: View) => void
  /** Jumps to a preset hour (06:30, 12:30, 17:45, 22:30). */
  setPeriod: (p: Period) => void
  setHour: (h: number) => void
  setWeather: (w: Weather) => void
  /** A passing shower (the wildfire's 召唤阵雨): rain for `seconds`, then the weather before it. */
  shower: (seconds: number) => void
  openCard: (c: Card | null) => void
  react: (id: SpeciesId, mood: Mood) => void
  alertFrom: (from: SpeciesId | 'fire') => void
  registerHazards: (list: HazardInfo[]) => void
  damage: (name: string) => void
  repair: (name: string) => void
  spawnTrap: (name: string) => void
  offroad: () => void
  stamp: (id: StampId) => void
  say: (text: string, tone?: Toast['tone']) => void
  setModal: (m: GameState['modal']) => void
  setPhoto: (on: boolean) => void
  setAlbumCount: (n: number) => void
  /** The 大迁徙 button: load the herd and run a lap across the river and back, or (once it is home) another. */
  startMigration: () => void
  /** Ends the migration: the herd leaves and its GPU data is freed. */
  stopMigration: () => void
  toggleMute: () => void
  zoomBy: (delta: number) => void
  shakeCamera: () => void
  resetPassport: () => void
}

let tick = 0
const next = () => ++tick
/** Bumped by every weather choice, so a passing shower does not undo a choice made while it rains. */
let showerToken = 0

export const useGame = create<GameState>((set, get) => ({
  status: 'loading',
  statusText: '',
  loadProgress: 0,
  boardUp: false,
  awaitEnter: false,
  entered: false,
  at: 'camp',
  dest: null,
  view: 'orbit',
  hour: PRESET_HOUR.morning,
  period: 'morning',
  weather: 'clear',
  eco: 100,
  hazards: {},
  trap: null,
  stamps: loadStamps(),
  reaction: null,
  alert: null,
  card: { type: 'reserve' },
  toast: null,
  modal: null,
  photo: false,
  albumCount: 0,
  migration: 'off',
  migrationLoad: 0,
  migrationPhase: '',
  migrationRun: 0,
  muted: false,
  honk: 0,
  shake: 0,
  zoom: { delta: 0, tick: 0 },

  setStatus: (status, text = '') => set({ status, statusText: text, ...(status === 'ready' ? { awaitEnter: false } : {}) }),
  enter: () => set({ entered: true }),
  travelTo: id => {
    const { at, dest } = get()
    if (dest === id) return
    if (id === at && !dest) { get().arrive(id); return }
    set({ dest: id })
  },
  arrive: id => {
    const t = id === 'camp' ? null : id
    set({ at: id, dest: null, card: t ? { type: 'species', id: t } : { type: 'tile', id } })
  },
  setView: view => set({ view }),
  setPeriod: period => get().setHour(PRESET_HOUR[period]),
  setHour: h => {
    const hour = wrap24(h)
    const night = isNight(hour)
    let weather = get().weather
    if (night && weather === 'clear') weather = 'fireflies'
    if (!night && weather === 'fireflies') weather = 'clear'
    set({ hour, period: periodOf(hour), weather })
  },
  setWeather: w => {
    showerToken++
    const { hour } = get()
    // The fireflies come out at night; a clear sky by day.
    if (w === 'fireflies' && !isNight(hour)) set({ hour: PRESET_HOUR.night, period: 'night' })
    if (w === 'clear' && isNight(hour)) set({ hour: PRESET_HOUR.morning, period: 'morning' })
    set({ weather: w })
    // Rain puts out a wildfire (plan 9.3: the shower is linked to fighting fires), once it has rained a moment.
    if (w === 'rain') setTimeout(() => {
      if (get().weather !== 'rain') return
      for (const h of Object.values(get().hazards)) if (h.kind === 'fire' && h.damaged) get().repair(h.name)
    }, 2500)
  },
  shower: seconds => {
    const before = get().weather
    if (before === 'rain') return
    get().setWeather('rain')
    const token = showerToken
    setTimeout(() => {
      // Only if nobody chose a weather since.
      if (showerToken !== token || get().weather !== 'rain') return
      set({ weather: before === 'fireflies' && !isNight(get().hour) ? 'clear' : before === 'clear' && isNight(get().hour) ? 'fireflies' : before })
    }, seconds * 1000)
  },
  openCard: card => set({ card }),
  react: (id, mood) => {
    // In the photo mode the card stays shut: it would cover the shot.
    set(s => ({ reaction: { id, mood, tick: next(), at: performance.now() }, card: s.photo ? null : { type: 'species', id } }))
    get().stamp(id)
  },
  alertFrom: from => set({ alert: { from, tick: next() } }),
  // Keeps the state of hazards already known (props loaded in the background register again).
  registerHazards: list => set(s => ({ hazards: Object.fromEntries(list.map(h => [h.name, s.hazards[h.name] ?? h])) })),
  damage: name => {
    const h = get().hazards[name]
    if (!h || h.damaged) { if (h) set({ card: { type: 'eco', topic: h.kind, name } }); return }
    set(s => ({
      hazards: { ...s.hazards, [name]: { ...h, damaged: true } },
      eco: Math.max(0, s.eco - PENALTY[h.kind]),
      card: { type: 'eco', topic: h.kind, name },
    }))
  },
  repair: name => {
    const h = get().hazards[name]
    if (!h || !h.damaged) return
    set(s => ({
      hazards: { ...s.hazards, [name]: { ...h, damaged: false } },
      eco: Math.min(100, s.eco + PENALTY[h.kind]),
      trap: s.trap === name ? null : s.trap,
      card: null,
    }))
    if (h.kind === 'trap') get().stamp('ranger')
    get().say(h.kind === 'trap' ? '陷阱拆除了！你获得了稀有印章「反盗猎护林员」。' : '修复完成，草原又恢复了生机。', 'good')
    // 召唤阵雨: a shower passes over the whole board.
    if (h.kind === 'fire') get().shower(14)
  },
  spawnTrap: name => {
    const h = get().hazards[name]
    if (!h || get().trap) return
    set(s => ({ trap: name, hazards: { ...s.hazards, [name]: { ...h, damaged: true } }, eco: Math.max(0, s.eco - PENALTY.trap) }))
    get().say('草丛边好像有什么在反光……', 'warn')
  },
  offroad: () => set({ honk: next(), card: { type: 'eco', topic: 'offroad' } }),
  stamp: id => {
    if (get().stamps[id]) return
    const stamps = { ...get().stamps, [id]: Date.now() }
    try { localStorage.setItem(STAMP_KEY, JSON.stringify(stamps)) } catch { /* private mode */ }
    set({ stamps })
  },
  say: (text, tone = 'info') => set({ toast: { text, tone, tick: next() } }),
  setModal: modal => set({ modal }),
  setPhoto: on => set(on ? { photo: true, card: null, modal: null } : { photo: false }),
  setAlbumCount: albumCount => set({ albumCount }),
  startMigration: () => set(s => s.migration === 'off' ? { migration: 'loading', migrationLoad: 0, migrationPhase: '', migrationRun: 1 }
    : s.migration === 'done' ? { migration: 'on', migrationRun: s.migrationRun + 1 } : {}),
  stopMigration: () => set({ migration: 'off', migrationLoad: 0, migrationPhase: '', migrationRun: 0 }),
  toggleMute: () => set(s => ({ muted: !s.muted })),
  zoomBy: delta => set({ zoom: { delta, tick: next() } }),
  shakeCamera: () => set({ shake: next() }),
  resetPassport: () => { try { localStorage.removeItem(STAMP_KEY) } catch { /* ignore */ } set({ stamps: {} }) },
}))
