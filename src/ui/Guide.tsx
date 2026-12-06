import { useState } from 'react'
import { Check, ChevronLeft, ChevronRight, MapPin, Navigation } from 'lucide-react'
import { ROUTE_ORDER, TILE_BY_ID } from '../data/tiles'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'
import { mediaSrc } from '../data/preload'

/**
 * The route rail on the right. It folds into a strip of the stops' pictures (60 px instead of 232), so on narrower
 * screens it leaves more of the board in view: folded by default below 1440 px (laptops), and the choice is remembered.
 */
const KEY = 'mara-rail-open'
function startOpen() {
  try { const v = localStorage.getItem(KEY); if (v !== null) return v === '1' } catch { /* storage off */ }
  return innerWidth >= 1440
}

export function GuideRail() {
  const at = useGame(s => s.at)
  const dest = useGame(s => s.dest)
  const stamps = useGame(s => s.stamps)
  const travelTo = useGame(s => s.travelTo)
  const [open, setOpen] = useState(startOpen)
  const toggle = () => {
    sfx.unlock(); sfx.click()
    setOpen(o => { try { localStorage.setItem(KEY, o ? '0' : '1') } catch { /* storage off */ } return !o })
  }
  // Below 1024 px the dock at the bottom left reaches under the rail: the rail ends above it.
  return <nav aria-label="导览图" className={`absolute right-4 top-[214px] bottom-4 max-lg:bottom-[72px] ${open ? 'w-[232px] p-2' : 'w-[60px] px-1.5 py-2'} card flex flex-col pointer-events-auto max-md:hidden transition-[width] duration-200`}>
    <div className={`pt-1 pb-2 flex items-center ${open ? 'px-2 justify-between' : 'justify-center'}`}>
      {open && <span className="text-[14px] font-bold flex items-center gap-1.5"><MapPin size={15} className="text-clay-deep" />导览图</span>}
      <span className="flex items-center gap-1">
        {open && <span className="text-[11px] text-ink-soft">一条路 · 11 站</span>}
        <button className="w-7 h-7 rounded-lg grid place-items-center text-ink-soft hover:bg-clay/15 hover:text-ink" onClick={toggle}
          aria-expanded={open} aria-label={open ? '收起导览图' : '展开导览图'} title={open ? '收起导览图' : '展开导览图'}>
          {open ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
      </span>
    </div>
    <ol className={`flex-1 overflow-y-auto scroll-thin space-y-1 ${open ? 'pr-1' : ''}`}>
      {ROUTE_ORDER.map((id, i) => {
        const t = TILE_BY_ID[id]
        const here = at === id && !dest
        const going = dest === id
        const done = t.species ? !!stamps[t.species] : true
        const label = t.species ? t.short : t.name
        return <li key={id}>
          <button onClick={() => { sfx.unlock(); sfx.click(); travelTo(id) }}
            className={`w-full flex items-center gap-2.5 p-1.5 rounded-xl text-left transition-colors ${open ? '' : 'justify-center'} ${here ? 'bg-olive-deep text-paper' : going ? 'bg-clay/20' : 'hover:bg-clay/12'}`}
            aria-current={here ? 'location' : undefined} aria-label={open ? undefined : `${i + 1} ${label}`} title={open ? undefined : `${i + 1} · ${t.name}`}>
            <span className="relative shrink-0">
              <img src={mediaSrc(t.art)} alt="" className="w-11 h-11 rounded-lg object-cover" />
              <span className={`absolute -left-1.5 -top-1.5 w-5 h-5 rounded-full grid place-items-center text-[10px] font-bold ${here ? 'bg-clay text-paper' : 'bg-paper text-ink border border-clay/40'}`}>{i + 1}</span>
              {!open && (going || (t.species && done)) && <span className={`absolute -right-1 -bottom-1 w-4 h-4 rounded-full grid place-items-center ${going ? 'bg-clay text-paper' : 'bg-olive text-paper'}`}>
                {going ? <Navigation size={9} /> : <Check size={10} />}
              </span>}
            </span>
            {open && <>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-bold truncate">{label}</span>
                <span className={`block text-[11px] truncate ${here ? 'text-paper/75' : 'text-ink-soft'}`}>{t.name}</span>
              </span>
              {going ? <Navigation size={15} className="text-clay-deep animate-pulse" /> : t.species && done ? <Check size={15} className={here ? 'text-paper' : 'text-olive'} /> : null}
            </>}
          </button>
        </li>
      })}
    </ol>
  </nav>
}
