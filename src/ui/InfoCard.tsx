import { useEffect, useState } from 'react'
import { Award, BookOpen, CloudRain, Droplets, Flame, Hand, MapPin, Play, Route as RouteIcon, Scissors, Sprout, TreePine, X } from 'lucide-react'
import { IUCN_COLOR, IUCN_LABEL, RESERVE, SPECIES_BY_ID, type Iucn, type SpeciesId } from '../data/species'
import { ROUTE_ORDER, TILE_BY_ID, type TileId } from '../data/tiles'
import { useGame, type EcoTopic } from '../store/game'
import { sfx } from '../audio/sound'
import { asset } from '../asset'
import { mediaSrc } from '../data/preload'

/** Plan 3.4: the rain cloud (7.8) and the ranger toolbox (7.9), cut out of their reference images (v2_ui_cutout.py). */
const FIX_ART: Partial<Record<EcoTopic, string>> = {
  fire: asset('art/ui/rain_cloud.webp'), tree: asset('art/ui/toolbox.webp'), water: asset('art/ui/toolbox.webp'),
  trap: asset('art/ui/toolbox.webp'),
}

const ECO: Record<EcoTopic, { title: string; text: string; fix: string; Icon: typeof Flame; FixIcon: typeof Sprout }> = {
  tree: { title: '过度砍伐', text: '金合欢是长颈鹿的餐桌，也是花豹藏猎物的树屋。砍掉一棵树，许多动物会失去食物和庇护。', fix: '补种幼苗', Icon: TreePine, FixIcon: Sprout },
  water: { title: '水源污染', text: '旱季的水塘和马拉河是动物的生命线。垃圾和污水会让动物生病，也会伤害河马和鱼。', fix: '净化水源', Icon: Droplets, FixIcon: Droplets },
  fire: { title: '野火风险', text: '旱季的草叶干透了，一点火星就能烧成一大片。野火会吓跑斑马，烧掉幼苗和鸟巢。', fix: '召唤阵雨', Icon: Flame, FixIcon: CloudRain },
  trap: { title: '盗猎套索', text: '这是一根铁丝捕兽套，会勒伤路过的犀牛和大象。护林员每天都在巡逻拆除套索。', fix: '拆除陷阱', Icon: Scissors, FixIcon: Scissors },
  offroad: { title: '请留在道路上', text: '游猎车开出道路，会压坏刚发芽的幼草和地上的鸟巢。看动物时，车要待在路上。', fix: '我知道了', Icon: RouteIcon, FixIcon: Hand },
}

/**
 * The card frame. `fit`: the content is laid out to fit the screen (the reserve introduction), so the frame
 * neither caps its height nor scrolls; other cards scroll inside a capped height.
 */
function Shell({ children, onClose, fit = false, closeLabel = '关闭' }: { children: React.ReactNode; onClose: () => void; fit?: boolean; closeLabel?: string }) {
  // bottom-[116px]: above the bottom dock's zoom buttons (90 px high, 16 px from the edge); at 76 px the card's
  // lower right corner sat on top of them.
  // hud-sheet: on phones a sheet between the top bar and the dock, scrolling when the card is taller (index.css).
  return <section className={`card rise hud-sheet scroll-pan absolute left-4 bottom-[116px] pointer-events-auto ${fit
    ? 'w-[min(360px,calc(100vw-2rem))] overflow-hidden'
    : 'w-[min(400px,calc(100vw-2rem))] max-h-[calc(100vh-250px)] overflow-y-auto scroll-thin'}`}>
    <button className="icon-btn absolute right-2 top-2 z-10 !w-8 !h-8" onClick={onClose} aria-label={closeLabel} title={closeLabel}><X size={16} /></button>
    {children}
  </section>
}

/**
 * A field clip, fetched only when its play button is pressed (it is not part of the opening download): the poster
 * with a spinner until the first frames are in.
 */
function Clip({ src, poster }: { src: string; poster: string }) {
  const [waiting, setWaiting] = useState(true)
  return <>
    <video src={src} poster={poster} className="w-full h-full object-cover" autoPlay muted playsInline controls loop preload="auto"
      onWaiting={() => setWaiting(true)} onPlaying={() => setWaiting(false)} onCanPlay={() => setWaiting(false)} onError={() => setWaiting(false)} />
    {waiting && <span className="absolute inset-0 grid place-items-center pointer-events-none" role="status" aria-label="短片加载中">
      <span className="w-10 h-10 rounded-full border-[3px] border-paper/90 border-t-transparent animate-spin drop-shadow" />
    </span>}
  </>
}

function SpeciesCard({ id }: { id: SpeciesId }) {
  const s = SPECIES_BY_ID[id]
  const stamped = useGame(st => !!st.stamps[id])
  const [play, setPlay] = useState(false)
  useEffect(() => setPlay(false), [id])
  const at = useGame(st => st.at)
  const travelTo = useGame(st => st.travelTo)
  const stop = ROUTE_ORDER.indexOf(id) + 1
  return <div>
    <div className="relative aspect-[21/9] rounded-t-[18px] overflow-hidden bg-[#e9dfcf]">
      {play
        ? <Clip key={s.video} src={s.video} poster={mediaSrc(s.poster)} />
        : <button className="group w-full h-full" onClick={() => { sfx.click(); setPlay(true) }} aria-label={`播放${s.name}实拍短片`}>
          <img src={mediaSrc(s.poster)} alt="" className="w-full h-full object-cover" />
          <span className="absolute inset-0 grid place-items-center bg-ink/10 group-hover:bg-ink/20 transition-colors">
            <span className="w-12 h-12 rounded-full bg-paper/90 grid place-items-center shadow-lg"><Play size={20} className="text-olive-deep translate-x-0.5" /></span>
          </span>
          <span className="absolute left-3 bottom-2 text-[11px] text-paper drop-shadow">实拍 · {s.location}</span>
        </button>}
    </div>
    <div className="px-4 pt-2.5 pb-3">
      <div className="flex items-start gap-2 pr-1">
        <div className="flex-1 min-w-0">
          <h2 className="text-[18px] font-bold leading-tight">{s.name}
            <span className={`chip align-middle ml-2 !py-0.5 !px-2 text-[11px] ${stamped ? 'bg-olive-deep text-paper' : 'bg-ink/5 text-ink-soft'}`}><Award size={11} />{stamped ? '已盖章' : '未盖章'}</span>
          </h2>
          <div className="text-[12px] text-ink-soft truncate"><i className="font-latin">{s.latin}</i> · {s.english}</div>
        </div>
      </div>
      <IucnScale iucn={s.iucn} />
      <div className="mt-2 flex flex-wrap gap-1 text-[11.5px]">
        <span className="chip !py-0.5 !px-2 bg-olive/12 text-olive-deep">{s.temper}</span>
        {s.bigFive && <span className="chip !py-0.5 !px-2 bg-clay/15 text-clay-deep">非洲五霸</span>}
        {at === id
          ? <span className="chip !py-0.5 !px-2 bg-ink/5 text-ink-soft"><MapPin size={11} />第 {stop} 站 · {s.habitat}</span>
          : <button className="chip !py-0.5 !px-2 bg-olive-deep text-paper" title="坐吉普车去它的板块" onClick={() => { sfx.unlock(); travelTo(id) }}><MapPin size={11} />坐车前往 · 第 {stop} 站 {s.habitat}</button>}
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-1.5">
        {s.stats.map(st => <Fact key={st.label} label={st.label} value={st.value} />)}
      </dl>
      <div className="mt-2 grid gap-1 text-[12px] leading-snug">
        <div className="flex gap-2"><span className="shrink-0 font-semibold text-olive-deep">轻点 1 次</span><span>{s.calm}</span></div>
        <div className="flex gap-2"><span className="shrink-0 font-semibold text-clay-deep">连点 3 次</span><span>{s.angry}</span></div>
      </div>
      <div className="perforated mt-2.5 pt-2.5 text-[12.5px] leading-relaxed">
        <span className="font-bold text-clay-deep">科普彩蛋 · {s.effect}　</span>{s.egg}
      </div>
      <Refs refs={[...s.refs, 'IUCN 红色名录']} />
      <div className="mt-2 text-[10.5px] text-ink-soft/80 leading-snug">
        影像：{s.credit} · {s.location} · Wikimedia Commons · {s.license}
      </div>
    </div>
  </div>
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="rounded-lg bg-ivory/80 px-2.5 py-1.5">
    <dt className="text-[10.5px] text-ink-soft leading-tight">{label}</dt>
    <dd className="text-[12.5px] font-semibold leading-snug">{value}</dd>
  </div>
}

const IUCN_ORDER: Iucn[] = ['CR', 'EN', 'VU', 'NT', 'LC']

// Five-step red-list scale with the species' category raised and labelled.
function IucnScale({ iucn }: { iucn: Iucn }) {
  return <div className="mt-2 flex items-center gap-2" title="IUCN 红色名录评估等级">
    <span className="text-[10.5px] text-ink-soft shrink-0">IUCN 红色名录</span>
    <span className="flex-1 grid grid-cols-5 gap-0.5">
      {IUCN_ORDER.map(k => <span key={k} className={`h-5 rounded grid place-items-center text-[10.5px] font-semibold ${k === iucn ? 'text-paper' : 'text-paper/90 opacity-35'}`} style={{ background: IUCN_COLOR[k] }}>
        {k === iucn ? `${IUCN_LABEL[k]} ${k}` : k}
      </span>)}
    </span>
  </div>
}

// Where the facts come from, by name only: the app opens no outside website (Xiaomi Browser rules).
function Refs({ refs }: { refs: string[] }) {
  return <div className="mt-2.5 text-[10.5px] text-ink-soft leading-snug flex items-start gap-1">
    <BookOpen size={11} className="shrink-0 mt-[2px]" /><span>资料来源：{refs.join(' · ')}</span>
  </div>
}

function TileCard({ id }: { id: TileId }) {
  const t = TILE_BY_ID[id]
  const travelTo = useGame(s => s.travelTo)
  const open = useGame(s => s.openCard)
  const next = ROUTE_ORDER[(ROUTE_ORDER.indexOf(id) + 1) % ROUTE_ORDER.length]
  return <div className="p-5">
    <img src={mediaSrc(t.art)} alt="" className="w-full aspect-[16/9] object-cover rounded-xl" />
    <h2 className="mt-3 text-[19px] font-bold">{t.name}</h2>
    <p className="mt-1 text-[14px] leading-relaxed text-ink-soft">{t.desc}</p>
    {t.species && <button className="mt-2 text-[13px] font-semibold text-olive-deep underline" onClick={() => { sfx.click(); open({ type: 'species', id: t.species! }) }}>查看这里的明星 · {SPECIES_BY_ID[t.species].name}</button>}
    <button className="btn mt-4" onClick={() => { sfx.unlock(); travelTo(next) }}>出发 · 前往{TILE_BY_ID[next].short}</button>
  </div>
}

function EcoCard({ topic, name }: { topic: EcoTopic; name?: string }) {
  const e = ECO[topic]
  const repair = useGame(s => s.repair)
  const open = useGame(s => s.openCard)
  const damaged = useGame(s => (name ? !!s.hazards[name]?.damaged : false))
  const act = () => {
    sfx.unlock()
    if (topic === 'offroad' || !name) { open(null); return }
    if (topic === 'fire') sfx.rain()
    sfx.good()
    repair(name)
  }
  return <div className="p-5">
    <div className="flex items-center gap-3">
      <span className="w-11 h-11 rounded-2xl grid place-items-center bg-[#b2412e]/12 text-[#b2412e]"><e.Icon size={22} /></span>
      <div>
        <div className="text-[12px] text-ink-soft">生态警报</div>
        <h2 className="text-[19px] font-bold">{e.title}</h2>
      </div>
    </div>
    <p className="mt-3 text-[14px] leading-relaxed">{e.text}</p>
    {(damaged || topic === 'offroad') && <div className="mt-3 flex items-center gap-3">
      {topic !== 'offroad' && FIX_ART[topic] && <img src={mediaSrc(FIX_ART[topic])} alt="" className="w-16 h-16 object-contain drop-shadow-md -my-1" />}
      <button className={`btn ${topic === 'offroad' ? '' : 'btn-clay'}`} onClick={act}><e.FixIcon size={17} />{e.fix}</button>
    </div>}
    {!damaged && topic !== 'offroad' && <div className="mt-4 text-[13px] text-olive-deep font-semibold">已经修复好了，谢谢你！</div>}
  </div>
}

/**
 * The reserve introduction, the card the app starts with. 360 px wide (the 460 px first try covered too much of
 * the board), laid out to fit without a scrollbar (about 550 px high on a 900 px screen, 525 px on 768): a banner
 * that shrinks with the screen height, the facts in two columns, one paragraph.
 * Closed with the X; the brand card at the top left (TopBar) opens and closes it again.
 */
function ReserveCard() {
  const travelTo = useGame(s => s.travelTo)
  return <div className="p-4">
    {/* The banner takes what the screen height leaves (the rest of the card is about 395 px; it sits 116 px above
        the bottom, the brand card ends 82 px from the top): 150 px from 760 px screens up, 110 px on 720. */}
    <img src={mediaSrc(asset('art/overview.webp'))} alt="" className="w-full h-[clamp(72px,calc(100vh-610px),150px)] object-cover rounded-xl" />
    <h2 className="mt-2.5 text-[18px] font-bold leading-tight">{RESERVE.name}</h2>
    <div className="font-latin italic text-[12.5px] text-ink-soft">{RESERVE.english}</div>
    <dl className="mt-2 grid grid-cols-2 gap-1.5">
      {RESERVE.facts.map(f => <Fact key={f.label} label={f.label} value={f.value} />)}
    </dl>
    <p className="perforated mt-2.5 pt-2.5 text-[12.5px] leading-relaxed">{RESERVE.meaning}{RESERVE.migration}</p>
    <div className="mt-2.5 flex items-end justify-between gap-3">
      <Refs refs={RESERVE.refs} />
      <button className="btn shrink-0 !px-4 !py-2.5 !text-[13.5px]" onClick={() => { sfx.unlock(); travelTo('hippo') }}>坐上吉普车，开始巡游</button>
    </div>
  </div>
}

export function InfoCard() {
  const card = useGame(s => s.card)
  const open = useGame(s => s.openCard)
  if (!card) return null
  const close = () => open(null)
  const reserve = card.type === 'reserve'
  return <Shell onClose={close} fit={reserve} closeLabel={reserve ? '收起（点左上角「马赛马拉自然志」再打开）' : '关闭'}>
    {card.type === 'species' && <SpeciesCard id={card.id} />}
    {card.type === 'tile' && <TileCard id={card.id} />}
    {card.type === 'eco' && <EcoCard topic={card.topic} name={card.name} />}
    {card.type === 'reserve' && <ReserveCard />}
  </Shell>
}
