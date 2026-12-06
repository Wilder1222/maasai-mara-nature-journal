import { useEffect, useRef, useState } from 'react'
import { BookOpen, Camera, Car, ChevronDown, CloudRain, CloudSun, Footprints, HelpCircle, Leaf, Minus, Moon, Orbit, Plus, RotateCw, Sparkles, Sun, Sunrise, Sunset, Volume2, VolumeX, Wind, X } from 'lucide-react'
import { useGame, type Period, type View, type Weather } from '../store/game'
import { TILE_BY_ID } from '../data/tiles'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { mediaSrc } from '../data/preload'
import { clockText, PRESET_HOUR, temperature, wrap24 } from '../scene/daylight'
import { useHeightVar, usePhone } from './phone'

const PERIODS: { id: Period; label: string; Icon: typeof Sun }[] = [
  { id: 'morning', label: '清晨', Icon: Sunrise },
  { id: 'noon', label: '正午', Icon: Sun },
  { id: 'dusk', label: '黄昏', Icon: Sunset },
  { id: 'night', label: '星夜', Icon: Moon },
]

const WEATHERS: { id: Weather; label: string; Icon: typeof Sun }[] = [
  { id: 'clear', label: '晴朗', Icon: Sun },
  { id: 'rain', label: '阵雨', Icon: CloudRain },
  { id: 'dust', label: '沙尘', Icon: Wind },
  { id: 'fireflies', label: '萤火', Icon: Sparkles },
]
const WEATHER_NAME: Record<Weather, string> = { clear: '晴朗微风', rain: '东非阵雨', dust: '热浪沙尘', fireflies: '星夜萤火' }

/** The slider runs in minutes; within 20 minutes of a preset it snaps onto it. */
const SNAP = 20
const MINUTES = 24 * 60

/**
 * Track of the day under the slider: night indigo, sunrise gold, the cream day, sunset orange, back to night
 * (the stops are the hours of the sun track's keys, src/scene/daylight.ts).
 */
const TRACK = 'linear-gradient(90deg, #1c2540 0%, #26304d 19%, #b98f8e 22.5%, #f5c48f 24.5%, #f6dfbf 28%, #f7efdf 52%, #f3d6b3 70%, #f08e55 75%, #8a5f7a 78.5%, #26304d 82.5%, #1c2540 100%)'

function EcoMeter({ compact = false }: { compact?: boolean }) {
  const eco = useGame(s => s.eco)
  const mood = eco >= 85 ? '生机勃勃' : eco >= 60 ? '有些受伤' : eco >= 35 ? '需要帮助' : '岌岌可危'
  return <div className={`card pointer-events-auto ${compact ? 'flex-1 min-w-0 px-3 py-2 flex flex-col justify-center' : 'px-4 py-2.5 w-[min(340px,44vw)]'}`} role="meter" aria-valuenow={eco} aria-valuemin={0} aria-valuemax={100} aria-label="草原生态健康度">
    <div className="flex items-center justify-between text-[13px] font-semibold whitespace-nowrap">
      <span className="flex items-center gap-1.5 text-olive-deep"><Leaf size={15} />{compact ? '生态' : '草原生态健康度'}</span>
      <span className="tabular-nums"><b className="text-[15px]">{eco}</b><span className="text-ink-soft"> · {mood}</span></span>
    </div>
    <div className="mt-2 h-2.5 rounded-full bg-[#e7dccb] overflow-hidden">
      <div className="h-full meter transition-[width] duration-700 ease-out" style={{ width: `${eco}%`, backgroundSize: `${(100 / Math.max(eco, 1)) * 100}% 100%` }} />
    </div>
  </div>
}

/**
 * Plan 9.3: the 24 h sun slider with the four presets as snap points (their labels under the track jump to them),
 * and the four weathers. The header reads the time, its period and the temperature.
 */
function WeatherCard({ wide = false }: { wide?: boolean }) {
  const hour = useGame(s => s.hour)
  const period = useGame(s => s.period)
  const weather = useGame(s => s.weather)
  const setHour = useGame(s => s.setHour)
  const setPeriod = useGame(s => s.setPeriod)
  const setWeather = useGame(s => s.setWeather)
  const p = PERIODS.find(x => x.id === period)!
  const minutes = Math.round(wrap24(hour) * 60) % MINUTES
  const onSlide = (m: number) => {
    let h = m / 60
    for (const x of Object.values(PRESET_HOUR)) if (Math.abs(m - x * 60) <= SNAP) h = x
    setHour(h)
  }
  return <div className={`card px-3 pt-2.5 pb-2 pointer-events-auto ${wide ? 'w-full rise' : 'w-[300px]'}`}>
    <div className="flex items-center gap-2 text-[13px] font-semibold">
      <p.Icon size={17} className="text-clay-deep" />
      <span className="tabular-nums">{clockText(hour)}</span>
      <span className="text-ink-soft">{p.label}</span>
      <span className="ml-auto tabular-nums">{temperature(hour, weather)}°</span>
      <span className="text-ink-soft text-[12px]">· {WEATHER_NAME[weather]}</span>
    </div>
    <input type="range" className="time-range mt-2 w-full" min={0} max={MINUTES - 5} step={5} value={minutes}
      style={{ background: TRACK }} aria-label="一天中的时间" aria-valuetext={`${clockText(hour)} ${p.label}`}
      onPointerDown={() => sfx.unlock()} onChange={e => onSlide(Number(e.currentTarget.value))} />
    <div className="relative h-5 mt-0.5" role="radiogroup" aria-label="昼夜">
      {PERIODS.map(({ id, label }) => {
        const on = Math.abs(wrap24(hour) - PRESET_HOUR[id]) < 0.01
        return <button key={id} role="radio" aria-checked={on} onClick={() => { sfx.unlock(); sfx.click(); setPeriod(id) }}
          style={{ left: `calc(9px + ${(PRESET_HOUR[id] * 60) / (MINUTES - 5)} * (100% - 18px))` }}
          className={`absolute -translate-x-1/2 top-0 px-1.5 rounded-md text-[11px] font-semibold leading-5 whitespace-nowrap ${on ? 'bg-olive-deep text-paper' : 'text-ink-soft hover:text-ink hover:bg-clay/15'}`}>
          {label}
        </button>
      })}
    </div>
    <div className="mt-1.5 grid grid-cols-4 gap-1 perforated pt-1.5" role="radiogroup" aria-label="天气">
      {WEATHERS.map(({ id, label, Icon }) => {
        const on = id === weather
        return <button key={id} role="radio" aria-checked={on} onClick={() => { sfx.unlock(); sfx.click(); setWeather(id) }}
          className={`chip justify-center !px-1 !py-1.5 !text-[12px] ${on ? 'bg-olive-deep text-paper shadow-md' : 'text-ink hover:bg-clay/15'}`}>
          <Icon size={15} />{label}
        </button>
      })}
    </div>
  </div>
}

export function TopBar() {
  return usePhone() ? <PhoneTopBar /> : <DesktopTopBar />
}

/**
 * Phone: the brand card and the eco meter in one row below the host's floating buttons; the other controls are in
 * the dock at the bottom (PhoneDock).
 */
function PhoneTopBar() {
  const reserveOpen = useGame(s => s.card?.type === 'reserve')
  const openCard = useGame(s => s.openCard)
  const ref = useRef<HTMLElement>(null)
  useHeightVar(ref, '--top-h')
  const toggleReserve = () => { sfx.click(); openCard(reserveOpen ? null : { type: 'reserve' }) }
  return <header ref={ref} className="phone-top absolute inset-x-0 px-3 pt-1 flex items-stretch gap-2 pointer-events-none">
    <button className="card card-btn shrink-0 pl-2 pr-3 py-1.5 flex items-center gap-2 pointer-events-auto text-left"
      onClick={toggleReserve} aria-expanded={reserveOpen} title={reserveOpen ? '收起保护区介绍' : '打开保护区介绍'}>
      <img src={mediaSrc(asset('mara.svg'))} alt="" className="w-8 h-8 rounded-lg" />
      <span className="text-[15px] font-bold tracking-wide whitespace-nowrap">马赛马拉自然志</span>
    </button>
    <EcoMeter compact />
  </header>
}

function DesktopTopBar() {
  const muted = useGame(s => s.muted)
  const toggleMute = useGame(s => s.toggleMute)
  const setModal = useGame(s => s.setModal)
  const stamps = useGame(s => s.stamps)
  const count = Object.keys(stamps).length
  // The brand card opens and closes the reserve introduction (the card the app starts with).
  const reserveOpen = useGame(s => s.card?.type === 'reserve')
  const openCard = useGame(s => s.openCard)
  const toggleReserve = () => { sfx.click(); openCard(reserveOpen ? null : { type: 'reserve' }) }
  return <header className="absolute inset-x-0 top-0 p-4 flex items-start justify-between gap-4 pointer-events-none">
    <button className="card card-btn pl-3 pr-4 py-2.5 flex items-center gap-3 pointer-events-auto text-left"
      onClick={toggleReserve} aria-expanded={reserveOpen} title={reserveOpen ? '收起保护区介绍' : '打开保护区介绍'}>
      <img src={mediaSrc(asset('mara.svg'))} alt="" className="w-10 h-10 rounded-xl" />
      <div>
        <div className="text-[17px] font-bold tracking-wide">马赛马拉自然志</div>
        <div className="text-[12px] text-ink-soft tracking-wider">3D 实时互动科普沙盘</div>
      </div>
      <ChevronDown size={16} className={`text-ink-soft transition-transform ${reserveOpen ? 'rotate-180' : ''}`} aria-hidden />
    </button>
    <EcoMeter />
    <div className="flex flex-col items-end gap-2 pointer-events-auto">
      <WeatherCard />
      <div className="card p-1 flex gap-1">
        <button className="icon-btn" onClick={() => { sfx.unlock(); toggleMute() }} aria-label={muted ? '打开声音' : '静音'} title={muted ? '打开声音' : '静音'}>
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <button className="chip text-ink hover:bg-clay/15" onClick={() => setModal('passport')}><BookOpen size={16} />探险护照 <span className="tabular-nums text-clay-deep">{count}/12</span></button>
        <button className="chip text-ink hover:bg-clay/15" onClick={() => setModal('quiz')}><HelpCircle size={16} />科普测验</button>
      </div>
    </div>
  </header>
}

const VIEWS: { id: View; label: string; Icon: typeof Car }[] = [
  { id: 'orbit', label: '自由视角', Icon: Orbit },
  { id: 'follow', label: '跟随车视角', Icon: Car },
  { id: 'balloon', label: '热气球俯瞰', Icon: CloudSun },
]

export function ViewDock() {
  return usePhone() ? <PhoneDock /> : <DesktopDock />
}

/**
 * Phone dock, bottom up: the views; photo mode, migration and the time / sound / passport / quiz buttons; the
 * jeep's destination while it drives; the time and weather card while its button is on. Two fingers zoom.
 */
function PhoneDock() {
  const view = useGame(s => s.view)
  const setView = useGame(s => s.setView)
  const setPhoto = useGame(s => s.setPhoto)
  const dest = useGame(s => s.dest)
  const muted = useGame(s => s.muted)
  const toggleMute = useGame(s => s.toggleMute)
  const setModal = useGame(s => s.setModal)
  const count = useGame(s => Object.keys(s.stamps).length)
  const period = useGame(s => s.period)
  const [sky, setSky] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useHeightVar(ref, '--dock-h')
  const P = PERIODS.find(x => x.id === period)!
  return <div ref={ref} className="phone-dock absolute inset-x-3 flex flex-col gap-2 pointer-events-none">
    {sky && <WeatherCard wide />}
    {dest && <div className="self-start card px-3 py-2 text-[12.5px] font-semibold rise pointer-events-auto">
      <span className="inline-block w-2 h-2 rounded-full bg-clay mr-2 animate-pulse" />吉普车正驶往 · {TILE_BY_ID[dest].short}
    </div>}
    <div className="flex flex-wrap items-center gap-2">
      <div className="card p-1 flex gap-1 pointer-events-auto">
        <button className="chip text-ink hover:bg-clay/15 !px-2.5" onClick={() => { sfx.click(); setPhoto(true) }} aria-label="摄影模式" title="微缩移轴摄影：抓拍动物发脾气的瞬间">
          <Camera size={16} />摄影
        </button>
        <MigrationButton compact />
      </div>
      <div className="card p-1 flex gap-0.5 pointer-events-auto ml-auto">
        <button className="icon-btn !w-9 !h-9" aria-pressed={sky} onClick={() => { sfx.unlock(); sfx.click(); setSky(v => !v) }} aria-label="时间与天气" title="时间与天气"><P.Icon size={18} /></button>
        <button className="icon-btn !w-9 !h-9" onClick={() => { sfx.unlock(); toggleMute() }} aria-label={muted ? '打开声音' : '静音'} title={muted ? '打开声音' : '静音'}>
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </button>
        <button className="icon-btn !w-9 !h-9 relative" onClick={() => setModal('passport')} aria-label={`探险护照 ${count}/12`} title="探险护照">
          <BookOpen size={18} />
          <span className="absolute -right-0.5 -top-0.5 min-w-4 h-4 px-1 rounded-full bg-clay-deep text-paper text-[9.5px] font-bold leading-4 tabular-nums">{count}</span>
        </button>
        <button className="icon-btn !w-9 !h-9" onClick={() => setModal('quiz')} aria-label="科普测验" title="科普测验"><HelpCircle size={18} /></button>
      </div>
    </div>
    <div className="card p-1 grid grid-cols-3 gap-1 pointer-events-auto" role="radiogroup" aria-label="视角">
      {VIEWS.map(({ id, label, Icon }) => <button key={id} role="radio" aria-checked={view === id} onClick={() => { sfx.click(); setView(id) }}
        className={`chip justify-center !px-1 whitespace-nowrap ${view === id ? 'bg-olive-deep text-paper' : 'text-ink hover:bg-clay/15'}`}><Icon size={16} />{label}</button>)}
    </div>
  </div>
}

function DesktopDock() {
  const view = useGame(s => s.view)
  const setView = useGame(s => s.setView)
  const zoomBy = useGame(s => s.zoomBy)
  const setPhoto = useGame(s => s.setPhoto)
  const dest = useGame(s => s.dest)
  return <div className="absolute left-4 bottom-4 flex items-end gap-2 pointer-events-none">
    <div className="card p-1.5 flex gap-1 pointer-events-auto" role="radiogroup" aria-label="视角">
      {VIEWS.map(({ id, label, Icon }) => <button key={id} role="radio" aria-checked={view === id} onClick={() => { sfx.click(); setView(id) }}
        className={`chip ${view === id ? 'bg-olive-deep text-paper' : 'text-ink hover:bg-clay/15'}`}><Icon size={16} />{label}</button>)}
    </div>
    <div className="card p-1 flex flex-col pointer-events-auto">
      <button className="icon-btn" onClick={() => zoomBy(2.5)} aria-label="放大"><Plus size={18} /></button>
      <button className="icon-btn" onClick={() => zoomBy(-2.5)} aria-label="缩小"><Minus size={18} /></button>
    </div>
    <div className="card p-1.5 flex gap-1 pointer-events-auto">
      <button className="chip text-ink hover:bg-clay/15" onClick={() => { sfx.click(); setPhoto(true) }} title="微缩移轴摄影：抓拍动物发脾气的瞬间">
        <Camera size={16} />摄影模式
      </button>
      <MigrationButton />
    </div>
    {dest && <div className="card px-4 py-2.5 text-[13px] font-semibold rise pointer-events-auto">
      <span className="inline-block w-2 h-2 rounded-full bg-clay mr-2 animate-pulse" />吉普车正驶往 · {TILE_BY_ID[dest].short}
    </div>}
  </div>
}

/**
 * 大迁徙: nothing of the migration herd is loaded until this is pressed (Herd.tsx). Off: load it, then one lap across
 * the Mara and back. Loading: the progress. On: what the lap is doing. Done: go again. The × beside it ends the
 * migration and frees the herd.
 */
function MigrationButton({ compact = false }: { compact?: boolean }) {
  const state = useGame(s => s.migration)
  const load = useGame(s => s.migrationLoad)
  const phase = useGame(s => s.migrationPhase)
  const start = useGame(s => s.startMigration)
  const stop = useGame(s => s.stopMigration)
  const busy = state === 'loading' || state === 'on'
  // Phone: short labels, so the dock row keeps its width.
  const label = compact
    ? state === 'off' ? '大迁徙' : state === 'loading' ? `${Math.round(load * 100)}%` : state === 'on' ? '迁徙中' : '再迁徙'
    : state === 'off' ? '大迁徙' : state === 'loading' ? `兽群加载中 ${Math.round(load * 100)}%`
    : state === 'on' ? `大迁徙 · ${phase || '出发'}` : '再迁徙一次'
  return <>
    <button className={`chip ${busy ? 'bg-olive-deep text-paper' : 'text-ink hover:bg-clay/15'}`} disabled={busy} aria-busy={busy}
      onClick={() => { sfx.unlock(); sfx.click(); start() }}
      title={state === 'off' ? '300 只角马和瞪羚渡过马拉河（点了才加载兽群）' : state === 'done' ? '再看一次兽群渡河' : '兽群正在迁徙'}>
      <Footprints size={16} className={state === 'loading' ? 'animate-pulse' : ''} />
      <span className="tabular-nums">{label}</span>
    </button>
    {state !== 'off' && <button className="icon-btn !w-8 !h-8 self-center" onClick={() => { sfx.click(); stop() }} aria-label="结束大迁徙" title="结束大迁徙（兽群离场）">
      <X size={15} />
    </button>}
  </>
}

export function Toast() {
  const toast = useGame(s => s.toast)
  const [shown, setShown] = useState(toast)
  useEffect(() => {
    if (!toast) return
    setShown(toast)
    const t = setTimeout(() => setShown(null), toast.tone === 'angry' ? 5200 : 3800)
    return () => clearTimeout(t)
  }, [toast])
  if (!shown) return null
  const tone = { calm: 'border-olive/50', angry: 'border-clay-deep/70', info: 'border-clay/40', warn: 'border-[#b2412e]/60', good: 'border-olive/60' }[shown.tone]
  return <div key={shown.tick} role="status" aria-live="polite"
    className={`toast hud-toast absolute left-1/2 bottom-24 max-w-[min(560px,86vw)] card px-5 py-3 text-[14px] font-medium border-2 ${tone} pointer-events-none`}>
    {shown.text}
  </div>
}

/**
 * The loading veil: stays up until everything the sandbox opens with is in (World.tsx: models, pictures, sound
 * recordings), with a bar for the share loaded and the step under way.
 */
export function Veil() {
  const status = useGame(s => s.status)
  const text = useGame(s => s.statusText)
  const k = useGame(s => s.loadProgress)
  if (status === 'ready') return null
  const pct = Math.round(k * 100)
  return <div className="absolute inset-0 grid place-items-center bg-ivory/70 backdrop-blur-sm">
    <div className="card px-8 py-6 text-center w-[min(420px,calc(100vw-2rem))]">
      <img src={asset('mara.svg')} alt="" className="w-12 h-12 mx-auto rounded-xl" />
      {status === 'loading' && <>
        <div className="mt-3 font-bold">正在铺开马赛马拉沙盘…</div>
        <div className="mt-4 h-2.5 rounded-full bg-ink/10 overflow-hidden" role="progressbar" aria-label="加载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <div className="h-full rounded-full bg-gradient-to-r from-olive to-clay transition-[width] duration-300 ease-out" style={{ width: `${Math.max(3, pct)}%` }} />
        </div>
        <div className="mt-2 flex justify-between text-ink-soft text-[13px]">
          <span>{text}</span><span className="tabular-nums font-semibold">{pct}%</span>
        </div>
      </>}
      {/* A model that did not load (missing), or 3D that could not start or stopped (error): say so, offer a retry. */}
      {status !== 'loading' && <div className="pointer-events-auto">
        <div className="mt-3 font-bold">{status === 'error' ? '3D 画面没能显示' : '沙盘没能加载完'}</div>
        <div className="mt-1 text-ink-soft text-sm">{status === 'error' ? '这台设备的浏览器可能不支持 3D 显示，或显卡暂时不可用。' : '网络可能中断了，请重新加载试试。'}</div>
        <button className="btn mt-4" onClick={() => location.reload()}><RotateCw size={16} />重新加载</button>
        <div className="mt-2 text-[11px] text-ink-soft/70 break-all">{text}</div>
      </div>}
    </div>
  </div>
}
