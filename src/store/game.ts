import { create } from 'zustand'
import type { SpeciesId } from '../data/species'
import type { TileId } from '../data/tiles'

export type Period = 'morning' | 'noon' | 'dusk' | 'night'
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
  at: TileId
  dest: TileId | null
  view: View
  period: Period
  eco: number
  hazards: Record<string, HazardInfo>
  trap: string | null
  stamps: Partial<Record<StampId, number>>
  reaction: { id: SpeciesId; mood: Mood; tick: number } | null
  alert: { from: SpeciesId | 'fire'; tick: number } | null
  card: Card | null
  toast: Toast | null
  modal: null | 'passport' | 'quiz'
  muted: boolean
  honk: number
  shake: number
  zoom: { delta: number; tick: number }

  setStatus: (status: GameState['status'], text?: string) => void
  travelTo: (id: TileId) => void
  arrive: (id: TileId) => void
  setView: (v: View) => void
  setPeriod: (p: Period) => void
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
  toggleMute: () => void
  zoomBy: (delta: number) => void
  shakeCamera: () => void
  resetPassport: () => void
}

let tick = 0
const next = () => ++tick

export const useGame = create<GameState>((set, get) => ({
  status: 'loading',
  statusText: '',
  at: 'camp',
  dest: null,
  view: 'orbit',
  period: 'morning',
  eco: 100,
  hazards: {},
  trap: null,
  stamps: loadStamps(),
  reaction: null,
  alert: null,
  card: { type: 'reserve' },
  toast: null,
  modal: null,
  muted: false,
  honk: 0,
  shake: 0,
  zoom: { delta: 0, tick: 0 },

  setStatus: (status, text = '') => set({ status, statusText: text }),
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
  setPeriod: period => set({ period }),
  openCard: card => set({ card }),
  react: (id, mood) => {
    set({ reaction: { id, mood, tick: next() }, card: { type: 'species', id } })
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
  toggleMute: () => set(s => ({ muted: !s.muted })),
  zoomBy: delta => set({ zoom: { delta, tick: next() } }),
  shakeCamera: () => set({ shake: next() }),
  resetPassport: () => { try { localStorage.removeItem(STAMP_KEY) } catch { /* ignore */ } set({ stamps: {} }) },
}))
