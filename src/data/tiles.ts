import type { SpeciesId } from './species'
import { asset } from '../asset'

export type TileId = 'camp' | SpeciesId

export interface TileInfo {
  id: TileId
  name: string
  short: string
  species: SpeciesId | null
  desc: string
  art: string
}

// Order of the single winding road, starting at the camp.
// v2 board (models/work/board/road_path.json "order"): camp, then the plates in road order, the hippo at the end.
export const ROUTE_ORDER: TileId[] = [
  'camp', 'wildebeest', 'leopard', 'giraffe', 'elephant', 'lion',
  'rhino', 'buffalo', 'zebra', 'cheetah', 'hippo',
]

const art = (id: TileId) => asset(id === 'camp' ? 'art/tiles/camp.webp' : `art/animals/${id}.webp`)

const LIST: Omit<TileInfo, 'art'>[] = [
  { id: 'camp', name: '东部帆布游猎营地', short: '游猎营地', species: null, desc: '帆布帐篷、篝火和弯弯的河湾。旅程从这里出发。' },
  { id: 'cheetah', name: '东区白蚁丘冲刺草坡', short: '白蚁丘草坡', species: 'cheetah', desc: '红粘土白蚁丘高高耸起，是猎豹的瞭望台。' },
  { id: 'zebra', name: '中央金色花海草甸', short: '金色草甸', species: 'zebra', desc: '金色草甸边上，是一级级的裂谷水池。' },
  { id: 'buffalo', name: '西区沼泽泥潭草滩', short: '泥潭草滩', species: 'buffalo', desc: '湿润的泥潭，水牛在这里泥浴，防晒又驱虫。' },
  { id: 'elephant', name: '金合欢清泉林地', short: '清泉林地', species: 'elephant', desc: '金合欢林抱着一汪蓝绿色的清泉。' },
  { id: 'giraffe', name: '高冠金合欢草原', short: '高冠草原', species: 'giraffe', desc: '高大的伞形金合欢，是长颈鹿的餐桌。' },
  { id: 'leopard', name: '北岸岩石悬崖古木', short: '悬崖古木', species: 'leopard', desc: '雪山脚下的岩壁和老树，是花豹的藏身处。' },
  { id: 'lion', name: '花岗岩狮岩高地', short: '狮岩 Kopje', species: 'lion', desc: '花岗岩石堆（Kopje）是狮群晒太阳、眺望草原的高台。' },
  { id: 'rhino', name: '红土荆棘灌木丛', short: '荆棘灌木', species: 'rhino', desc: '红土上长满荆棘灌木，黑犀牛在这里吃枝叶。' },
  { id: 'hippo', name: '马拉河湾浅滩湿地', short: '河湾浅滩', species: 'hippo', desc: '马拉河在这里拐弯，浅滩是河马白天泡澡的地方。' },
  { id: 'wildebeest', name: '马拉河大迁徙渡口', short: '迁徙渡口', species: 'wildebeest', desc: '每年 7–10 月，角马群从这里冲过马拉河。' },
]

export const TILES: TileInfo[] = LIST.map(t => ({ ...t, art: art(t.id) }))
export const TILE_BY_ID = Object.fromEntries(TILES.map(t => [t.id, t])) as Record<TileId, TileInfo>
export const isTileId = (v: string): v is TileId => v in TILE_BY_ID
