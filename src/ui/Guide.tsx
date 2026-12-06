import { Check, MapPin, Navigation } from 'lucide-react'
import { ROUTE_ORDER, TILE_BY_ID } from '../data/tiles'
import { useGame } from '../store/game'
import { sfx } from '../audio/sound'
import { mediaSrc } from '../data/preload'

export function GuideRail() {
  const at = useGame(s => s.at)
  const dest = useGame(s => s.dest)
  const stamps = useGame(s => s.stamps)
  const travelTo = useGame(s => s.travelTo)
  // Below 1024 px the dock at the bottom left reaches under the rail: the rail ends above it.
  return <nav aria-label="导览图" className="absolute right-4 top-[214px] bottom-4 max-lg:bottom-[72px] w-[232px] card p-2 flex flex-col pointer-events-auto max-md:hidden">
    <div className="px-2 pt-1 pb-2 flex items-center justify-between">
      <span className="text-[14px] font-bold flex items-center gap-1.5"><MapPin size={15} className="text-clay-deep" />导览图</span>
      <span className="text-[11px] text-ink-soft">一条路 · 11 站</span>
    </div>
    <ol className="flex-1 overflow-y-auto scroll-thin space-y-1 pr-1">
      {ROUTE_ORDER.map((id, i) => {
        const t = TILE_BY_ID[id]
        const here = at === id && !dest
        const going = dest === id
        const done = t.species ? !!stamps[t.species] : true
        return <li key={id}>
          <button onClick={() => { sfx.unlock(); sfx.click(); travelTo(id) }}
            className={`w-full flex items-center gap-2.5 p-1.5 rounded-xl text-left transition-colors ${here ? 'bg-olive-deep text-paper' : going ? 'bg-clay/20' : 'hover:bg-clay/12'}`}
            aria-current={here ? 'location' : undefined}>
            <span className="relative shrink-0">
              <img src={mediaSrc(t.art)} alt="" className="w-11 h-11 rounded-lg object-cover" />
              <span className={`absolute -left-1.5 -top-1.5 w-5 h-5 rounded-full grid place-items-center text-[10px] font-bold ${here ? 'bg-clay text-paper' : 'bg-paper text-ink border border-clay/40'}`}>{i + 1}</span>
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-bold truncate">{t.species ? t.short : t.name}</span>
              <span className={`block text-[11px] truncate ${here ? 'text-paper/75' : 'text-ink-soft'}`}>{t.name}</span>
            </span>
            {going ? <Navigation size={15} className="text-clay-deep animate-pulse" /> : t.species && done ? <Check size={15} className={here ? 'text-paper' : 'text-olive'} /> : null}
          </button>
        </li>
      })}
    </ol>
  </nav>
}
