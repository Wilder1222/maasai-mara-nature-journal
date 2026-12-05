import { useEffect, useMemo, useState } from 'react'
import { Camera, Download, Star, Trash2 } from 'lucide-react'
import { useGame } from '../store/game'
import { ALBUM_MAX, deletePhoto, listPhotos, type Photo } from '../data/album'
import { Frame } from './Modals'
import { sfx } from '../audio/sound'

function Stars({ n }: { n: number }) {
  return <span className="inline-flex gap-0.5" aria-label={`${n} 星`}>
    {[1, 2, 3].map(k => <Star key={k} size={14} className={k <= n ? 'fill-[#e7b23c] text-[#b98516]' : 'text-[#cdbfa9]'} />)}
  </span>
}

/** Plan 4.7, the explorer's album: the photos taken in the photo mode, newest first, with their stars. */
export function Album() {
  const setModal = useGame(s => s.setModal)
  const setPhoto = useGame(s => s.setPhoto)
  const setAlbumCount = useGame(s => s.setAlbumCount)
  const [list, setList] = useState<Photo[] | null>(null)
  const [open, setOpen] = useState<Photo | null>(null)
  useEffect(() => { listPhotos().then(setList) }, [])
  const urls = useMemo(() => new Map((list ?? []).map(p => [p.id!, URL.createObjectURL(p.blob)])), [list])
  useEffect(() => () => urls.forEach(u => URL.revokeObjectURL(u)), [urls])
  const stars = (list ?? []).reduce((a, p) => a + p.stars, 0)
  const remove = async (p: Photo) => {
    await deletePhoto(p.id!)
    const next = (list ?? []).filter(x => x.id !== p.id)
    setList(next)
    setAlbumCount(next.length)
    if (open?.id === p.id) setOpen(null)
  }
  const name = (p: Photo) => `马拉相册_${new Date(p.at).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`
  return <Frame title="探险相册" onClose={() => setModal(null)}>
    <div className="flex items-end justify-between gap-4">
      <div>
        <div className="text-[12px] tracking-[0.3em] text-clay-deep font-bold">SAFARI ALBUM</div>
        <h2 className="text-[22px] font-bold">探险相册</h2>
        <p className="text-[13px] text-ink-soft mt-1">女摄影师的微缩移轴照片。照片只存在这台设备的浏览器里，最多 {ALBUM_MAX} 张。</p>
      </div>
      <div className="text-right">
        <div className="text-[28px] font-bold tabular-nums text-olive-deep">{list?.length ?? 0}<span className="text-[15px] text-ink-soft"> 张</span></div>
        <div className="text-[12px] text-ink-soft tabular-nums">共 {stars} 颗星</div>
      </div>
    </div>
    {open && <figure className="mt-4 rise">
      <img src={urls.get(open.id!)} alt={open.caption} className="w-full rounded-xl" />
      <figcaption className="mt-2 flex flex-wrap items-center gap-3 text-[13px]">
        <b className="text-[15px]">{open.caption}</b><Stars n={open.stars} />
        <span className="text-ink-soft">{new Date(open.at).toLocaleString('zh-CN')}</span>
        <span className="ml-auto flex gap-1">
          <a className="chip text-ink hover:bg-clay/15" href={urls.get(open.id!)} download={name(open)}><Download size={14} />下载</a>
          <button className="chip text-ink hover:bg-clay/15" onClick={() => setOpen(null)}>收起</button>
        </span>
      </figcaption>
      <ul className="mt-1 text-[12px] text-ink-soft list-disc pl-5">{open.notes.map(n => <li key={n}>{n}</li>)}</ul>
    </figure>}
    {list && list.length === 0 && <div className="mt-6 text-center text-[14px] text-ink-soft">
      还没有照片。
      <button className="btn ml-3" onClick={() => { setModal(null); setPhoto(true) }}><Camera size={16} />去拍一张</button>
    </div>}
    <div className="perforated mt-4 pt-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
      {(list ?? []).map(p => <figure key={p.id} className={`rounded-xl overflow-hidden bg-ivory border ${open?.id === p.id ? 'border-olive' : 'border-clay/25'}`}>
        <button className="block w-full" onClick={() => { sfx.click(); setOpen(p) }} aria-label={`看大图：${p.caption}`}>
          <img src={urls.get(p.id!)} alt="" className="w-full aspect-video object-cover" />
        </button>
        <figcaption className="px-2.5 py-1.5 flex items-center gap-2 text-[12px]">
          <span className="font-semibold truncate">{p.caption}</span>
          <Stars n={p.stars} />
          <button className="ml-auto icon-btn !w-7 !h-7" onClick={() => { if (confirm('删掉这张照片？')) void remove(p) }} aria-label="删除这张照片"><Trash2 size={14} /></button>
        </figcaption>
      </figure>)}
    </div>
  </Frame>
}
