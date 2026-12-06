import { useMemo, useState } from 'react'
import { Award, Images, RotateCcw, X } from 'lucide-react'
import { SPECIES } from '../data/species'
import { asset } from '../asset'
import { QUIZ } from '../data/quiz'
import { useGame, type StampId } from '../store/game'
import { sfx } from '../audio/sound'
import { mediaSrc } from '../data/preload'

export function Frame({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  // modal-wrap / modal-box: on phones the dialog stays below the host's floating buttons (index.css).
  return <div className="modal-wrap absolute inset-0 grid place-items-center bg-ink/25 backdrop-blur-[2px] pointer-events-auto" onClick={onClose}>
    <div role="dialog" aria-modal="true" aria-label={title} className="modal-box scroll-pan card rise w-[min(720px,92vw)] max-h-[88vh] overflow-y-auto scroll-thin p-6 relative" onClick={e => e.stopPropagation()}>
      <button className="icon-btn absolute right-3 top-3" onClick={onClose} aria-label="关闭"><X size={18} /></button>
      {children}
    </div>
  </div>
}

export function Passport() {
  const stamps = useGame(s => s.stamps)
  const setModal = useGame(s => s.setModal)
  const reset = useGame(s => s.resetPassport)
  const albumCount = useGame(s => s.albumCount)
  const items: { id: StampId; label: string; art?: string; rare?: boolean }[] = [
    ...SPECIES.map(s => ({ id: s.id as StampId, label: s.name, art: s.art })),
    { id: 'ranger', label: '反盗猎护林员', rare: true },
    { id: 'quiz', label: '草原科普达人', rare: true },
  ]
  const count = items.filter(i => stamps[i.id]).length
  return <Frame title="探险护照" onClose={() => setModal(null)}>
    <div className="flex items-end justify-between gap-4">
      <div>
        <div className="text-[12px] tracking-[0.3em] text-clay-deep font-bold">SAFARI PASSPORT</div>
        <h2 className="text-[22px] font-bold">马赛马拉探险护照</h2>
        <p className="text-[13px] text-ink-soft mt-1">认识动物、拆除陷阱、通过测验，都会盖上一枚印章。</p>
      </div>
      <div className="text-right">
        <div className="text-[28px] font-bold tabular-nums text-olive-deep">{count}<span className="text-[15px] text-ink-soft">/12</span></div>
      </div>
    </div>
    <div className="perforated mt-4 pt-5 grid grid-cols-3 sm:grid-cols-4 gap-5">
      {items.map((it, k) => {
        const got = !!stamps[it.id]
        return <figure key={it.id} className="text-center">
          <div className={`stamp ${got ? 'fresh' : 'locked'}`} style={{ ['--tilt' as string]: `${(k % 3 - 1) * 7}deg` }}>
            {it.art ? <img src={mediaSrc(it.art)} alt="" /> : it.id === 'ranger' ? <img className="cut" src={mediaSrc(asset('art/ui/ranger_badge.webp'))} alt="" /> : <Award size={42} />}
          </div>
          <figcaption className={`mt-2 text-[12px] font-semibold ${it.rare ? 'text-clay-deep' : ''}`}>{it.label}{it.rare ? ' · 稀有' : ''}</figcaption>
          {got && <div className="text-[10px] text-ink-soft tabular-nums">{new Date(stamps[it.id]!).toLocaleDateString('zh-CN')}</div>}
        </figure>
      })}
    </div>
    <div className="mt-5 flex justify-between">
      <button className="chip text-ink hover:bg-clay/15" onClick={() => setModal('album')}><Images size={15} />探险相册 · <span className="tabular-nums">{albumCount}</span> 张</button>
      <button className="chip text-ink-soft hover:bg-clay/15" onClick={() => { if (confirm('清空护照里的全部印章？')) reset() }}><RotateCcw size={14} />重新开始</button>
    </div>
  </Frame>
}

export function Quiz() {
  const setModal = useGame(s => s.setModal)
  const stamp = useGame(s => s.stamp)
  const [i, setI] = useState(0)
  const [pick, setPick] = useState<number | null>(null)
  const [score, setScore] = useState(0)
  const done = i >= QUIZ.length
  const q = QUIZ[Math.min(i, QUIZ.length - 1)]
  const passed = score >= 4
  const order = useMemo(() => q.options.map((_, k) => k), [q])
  const choose = (k: number) => {
    if (pick !== null) return
    setPick(k)
    if (k === q.answer) { setScore(s => s + 1); sfx.good() } else sfx.bad()
  }
  const next = () => {
    const ni = i + 1
    setI(ni)
    setPick(null)
    if (ni >= QUIZ.length && score >= 4) { stamp('quiz'); sfx.stamp() }
  }
  return <Frame title="草原生态科普测验" onClose={() => setModal(null)}>
    <div className="text-[12px] tracking-[0.3em] text-clay-deep font-bold">SAVANNA QUIZ</div>
    <h2 className="text-[22px] font-bold">草原生态科普测验</h2>
    {!done && <>
      <div className="mt-3 flex items-center gap-1.5" aria-hidden>
        {QUIZ.map((_, k) => <span key={k} className={`h-1.5 flex-1 rounded-full ${k < i ? 'bg-olive' : k === i ? 'bg-clay' : 'bg-[#e7dccb]'}`} />)}
      </div>
      <p className="mt-4 text-[16px] font-semibold leading-relaxed">第 {i + 1} 题 · {q.q}</p>
      <div className="mt-3 grid sm:grid-cols-2 gap-2">
        {order.map(k => {
          const right = pick !== null && k === q.answer
          const wrong = pick === k && k !== q.answer
          return <button key={k} onClick={() => choose(k)} disabled={pick !== null}
            className={`text-left rounded-xl px-4 py-3 text-[14px] font-medium border-2 transition-colors ${right ? 'border-olive bg-olive/12' : wrong ? 'border-[#b2412e] bg-[#b2412e]/10' : 'border-clay/25 hover:bg-clay/10'}`}>
            <span className="font-bold mr-2 text-clay-deep">{'ABCD'[k]}</span>{q.options[k]}
          </button>
        })}
      </div>
      {pick !== null && <div className="rise mt-4 rounded-xl bg-ivory px-4 py-3 text-[13px] leading-relaxed">
        <b className={pick === q.answer ? 'text-olive-deep' : 'text-[#b2412e]'}>{pick === q.answer ? '答对了！' : '再想想：'}</b>{q.why}
      </div>}
      {pick !== null && <div className="mt-4 flex justify-end"><button className="btn" onClick={next}>{i + 1 < QUIZ.length ? '下一题' : '看成绩'}</button></div>}
    </>}
    {done && <div className="mt-6 text-center">
      <div className="text-[44px] font-bold text-olive-deep tabular-nums">{score}<span className="text-[20px] text-ink-soft">/{QUIZ.length}</span></div>
      <p className="mt-1 text-[14px]">{passed ? '太棒了！你获得了「草原科普达人」印章。' : '答对 4 题以上可以获得印章，再试一次吧。'}</p>
      <div className="mt-5 flex justify-center gap-3">
        <button className="btn btn-clay" onClick={() => { setI(0); setPick(null); setScore(0) }}><RotateCcw size={16} />再来一次</button>
        <button className="btn" onClick={() => setModal(passed ? 'passport' : null)}>{passed ? '去看护照' : '继续探索'}</button>
      </div>
    </div>}
  </Frame>
}
