import { useCallback, useEffect, useRef, useState } from 'react'
import { Camera, Images, Star, X } from 'lucide-react'
import { useGame } from '../store/game'
import { takeShot, useFraming } from '../scene/Photo'
import { addPhoto, ALBUM_MAX, type Photo } from '../data/album'
import { sfx } from '../audio/sound'

function Stars({ n, size = 16 }: { n: number; size?: number }) {
  return <span className="inline-flex gap-0.5" aria-label={`${n} 星`}>
    {[1, 2, 3].map(k => <Star key={k} size={size} className={k <= n ? 'fill-[#e7b23c] text-[#b98516]' : 'text-paper/70'} />)}
  </span>
}

function Bar({ label, value }: { label: string; value: number }) {
  return <div className="flex items-center gap-2 text-[12px]">
    <span className="w-8 text-paper/85">{label}</span>
    <span className="h-1.5 w-20 rounded-full bg-paper/25 overflow-hidden"><span className="block h-full bg-[#e7b23c] transition-[width] duration-200" style={{ width: `${Math.round(value * 100)}%` }} /></span>
  </div>
}

interface Result { url: string | null; stars: number; caption: string; notes: string[]; saved: boolean; why?: string }

const DEBUG = new URLSearchParams(location.search).has('debug')

/**
 * The photo mode's viewfinder (plan 9.1 / 4.7): corner marks, third lines and the focus band of the tilt-shift
 * lens, live hints for the framing and the moment, the shutter (Space) and the way out (Esc). Taps still reach the
 * animals, so you can tease one and shoot its temper.
 */
export function PhotoOverlay() {
  const setPhoto = useGame(s => s.setPhoto)
  const setModal = useGame(s => s.setModal)
  const albumCount = useGame(s => s.albumCount)
  const setAlbumCount = useGame(s => s.setAlbumCount)
  const modal = useGame(s => s.modal)
  const f = useFraming(s => s.f)
  const [flash, setFlash] = useState(0)
  const [result, setResult] = useState<Result | null>(null)
  const [intro, setIntro] = useState(true)
  const busy = useRef(false)
  const lastUrl = useRef<string | null>(null)

  useEffect(() => { const t = setTimeout(() => setIntro(false), 4200); return () => clearTimeout(t) }, [])
  useEffect(() => () => { if (lastUrl.current) URL.revokeObjectURL(lastUrl.current) }, [])
  useEffect(() => {
    if (!result) return
    const t = setTimeout(() => setResult(null), 6500)
    return () => clearTimeout(t)
  }, [result])

  const shoot = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    sfx.unlock()
    sfx.shutter()
    setFlash(n => n + 1)
    const t0 = performance.now()
    try {
      const shot = await takeShot()
      if (DEBUG) console.info(`photo: ${Math.round(performance.now() - t0)} ms (${JSON.stringify(shot.ms)})`)
      const fr = shot.framing
      const url = shot.blob ? URL.createObjectURL(shot.blob) : null
      if (lastUrl.current) URL.revokeObjectURL(lastUrl.current)
      lastUrl.current = url
      if (!fr.subject || !shot.blob) {
        setResult({ url, stars: 0, caption: '取景框里没有动物', notes: ['把镜头对准一只动物再拍'], saved: false })
        return
      }
      const count = useGame.getState().albumCount
      if (count >= ALBUM_MAX) {
        setResult({ url, stars: fr.stars, caption: fr.caption, notes: fr.notes, saved: false, why: `相册满了（${ALBUM_MAX} 张），先删几张` })
        return
      }
      const p: Photo = { at: Date.now(), stars: fr.stars as 1 | 2 | 3, subject: fr.subject, caption: fr.caption, notes: fr.notes, blob: shot.blob, w: shot.w, h: shot.h }
      await addPhoto(p)
      if (DEBUG) console.info(`photo: saved ${Math.round(performance.now() - t0)} ms`)
      setAlbumCount(count + 1)
      if (fr.stars === 3) sfx.good()
      setResult({ url, stars: fr.stars, caption: fr.caption, notes: fr.notes, saved: true })
    } catch (err) {
      console.warn('photo', err)
      setResult({ url: null, stars: 0, caption: '没能存进相册', notes: ['浏览器不让写本地存储（隐私模式？）'], saved: false })
    } finally {
      busy.current = false
    }
  }, [setAlbumCount])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modal) return
      if (e.code === 'Space') { e.preventDefault(); void shoot() }
      else if (e.code === 'Escape') setPhoto(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shoot, setPhoto, modal])

  const bandTop = `${Math.max(0, f.y - Math.max(0.07, Math.min(0.22, f.size * 0.7))) * 100}%`
  const bandBottom = `${Math.min(1, f.y + Math.max(0.07, Math.min(0.22, f.size * 0.7))) * 100}%`
  const corner = 'absolute w-10 h-10 border-paper/90'
  return <div className="absolute inset-0 pointer-events-none select-none" aria-label="摄影模式">
    {/* Viewfinder: corners and the third lines. */}
    {/* photo-*: on phones the viewfinder and its top line stay below the host's floating buttons (index.css). */}
    <div className="photo-finder absolute inset-6">
      <span className={`${corner} left-0 top-0 border-l-2 border-t-2 rounded-tl-lg`} />
      <span className={`${corner} right-0 top-0 border-r-2 border-t-2 rounded-tr-lg`} />
      <span className={`${corner} left-0 bottom-0 border-l-2 border-b-2 rounded-bl-lg`} />
      <span className={`${corner} right-0 bottom-0 border-r-2 border-b-2 rounded-br-lg`} />
    </div>
    <div className="absolute inset-0 opacity-30">
      <span className="absolute top-0 bottom-0 left-1/3 border-l border-paper" />
      <span className="absolute top-0 bottom-0 left-2/3 border-l border-paper" />
      <span className="absolute left-0 right-0 top-1/3 border-t border-paper" />
      <span className="absolute left-0 right-0 top-2/3 border-t border-paper" />
    </div>
    {/* The sharp band of the tilt-shift lens: ticks on both edges. */}
    {[bandTop, bandBottom].map((t, k) => <div key={k} className="absolute left-6 right-6 flex justify-between transition-[top] duration-300" style={{ top: t }}>
      <span className="w-6 border-t-2 border-[#e7b23c]/90" /><span className="w-6 border-t-2 border-[#e7b23c]/90" />
    </div>)}
    {f.subject && <div className="absolute -translate-x-1/2 -translate-y-1/2 transition-[left,top] duration-150" style={{ left: `${f.x * 100}%`, top: `${f.y * 100}%` }}>
      <div className="w-14 h-14 rounded-full border-2 border-[#e7b23c]/90 grid place-items-center"><span className="w-1.5 h-1.5 rounded-full bg-[#e7b23c]" /></div>
      <div className="mt-1 text-center text-[12px] font-bold text-paper drop-shadow whitespace-nowrap">对焦 · {f.label}</div>
    </div>}

    {/* Top: what this is, and the live hints. */}
    <div className="photo-top absolute top-8 left-1/2 -translate-x-1/2 flex flex-col items-center gap-2">
      <div className="rounded-full bg-ink/55 text-paper px-4 py-1.5 text-[13px] font-semibold flex items-center gap-2 backdrop-blur-sm whitespace-nowrap">
        <Camera size={15} />微缩移轴 · 女摄影师的相机
      </div>
      {intro && <div className="rise rounded-xl bg-ink/55 text-paper px-4 py-2 text-[13px] backdrop-blur-sm max-w-[min(520px,86vw)] text-center">
        点动物让它回应、连点 3 下让它发脾气，在那一瞬间按快门。构图和时机决定 1–3 颗星。
      </div>}
    </div>
    <div className="photo-meter absolute top-8 right-8 rounded-xl bg-ink/55 text-paper px-3 py-2.5 backdrop-blur-sm flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3 text-[12px] font-semibold"><span>{f.subject ? f.label : '没有对准动物'}</span><Stars n={f.stars} size={14} /></div>
      <Bar label="构图" value={f.comp} />
      <Bar label="时机" value={f.moment} />
      {f.subject && <div className="text-[11px] text-paper/80 max-w-[180px]">{f.notes[f.moment >= 1 ? 0 : 2]}</div>}
    </div>

    {/* Bottom: way out, shutter, album. */}
    <div className="photo-bottom absolute bottom-8 left-1/2 -translate-x-1/2 flex items-center gap-6 pointer-events-auto">
      <button className="w-12 h-12 rounded-full bg-ink/55 text-paper grid place-items-center backdrop-blur-sm hover:bg-ink/70" onClick={() => { sfx.click(); setPhoto(false) }} aria-label="退出摄影模式（Esc）" title="退出（Esc）"><X size={20} /></button>
      <button className="w-[72px] h-[72px] rounded-full border-4 border-paper bg-paper/25 grid place-items-center hover:bg-paper/40 active:scale-95 transition-transform" onClick={() => void shoot()} aria-label="按快门（空格）" title="快门（空格）">
        <span className="w-[52px] h-[52px] rounded-full bg-paper" />
      </button>
      <button className="h-12 px-4 rounded-full bg-ink/55 text-paper flex items-center gap-2 backdrop-blur-sm hover:bg-ink/70 text-[13px] font-semibold whitespace-nowrap" onClick={() => { sfx.click(); setModal('album') }} aria-label="打开探险相册">
        <Images size={18} />相册 <span className="tabular-nums">{albumCount}</span>
      </button>
    </div>

    {flash > 0 && <div key={flash} className="absolute inset-0 bg-white shutter-flash" />}
    {result && <div className="rise photo-result absolute right-8 bottom-8 w-[300px] rounded-2xl bg-ink/70 text-paper p-3 backdrop-blur-sm pointer-events-auto" role="status" aria-live="polite">
      {result.url && <img src={result.url} alt="" className="w-full rounded-lg" />}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[14px] font-bold">{result.caption}</span>
        {result.stars > 0 && <Stars n={result.stars} />}
      </div>
      <ul className="mt-1 text-[12px] text-paper/85 list-disc pl-4">{result.notes.map(n => <li key={n}>{n}</li>)}</ul>
      <div className="mt-2 text-[12px] font-semibold text-[#e7b23c]">{result.saved ? '已收进探险相册' : result.why ?? '没有存进相册'}</div>
    </div>}
  </div>
}
