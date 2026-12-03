// Science content follows the project document (技术方案 v2.0, 1.3 / 2.3).
// Field footage: Wikimedia Commons clips, credited per clip (see public/media/CREDITS.md).
import { asset } from '../asset'

export type SpeciesId =
  | 'elephant' | 'giraffe' | 'lion' | 'rhino' | 'leopard'
  | 'zebra' | 'cheetah' | 'hippo' | 'buffalo' | 'wildebeest'

export type Iucn = 'CR' | 'EN' | 'VU' | 'NT' | 'LC'

export interface Species {
  id: SpeciesId
  name: string
  latin: string
  english: string
  habitat: string
  iucn: Iucn
  bigFive: boolean
  stats: { label: string; value: string }[]
  temper: string
  calm: string
  angry: string
  effect: string
  egg: string
  video: string
  poster: string
  art: string
  location: string
  credit: string
  source: string
  license: string
  licenseUrl: string
  refs: SpeciesRef[]
}

export const IUCN_LABEL: Record<Iucn, string> = {
  CR: '极危', EN: '濒危', VU: '易危', NT: '近危', LC: '无危',
}

export const IUCN_COLOR: Record<Iucn, string> = {
  CR: '#b2412e', EN: '#c86a33', VU: '#c88a4b', NT: '#8c8f46', LC: '#667340',
}

export interface SpeciesRef { label: string; hint: string; url: string }

// Encyclopedia links shown on the species card. Titles checked against the zh/en Wikipedia APIs and awf.org.
const refs = (zh: string, en: string, awf: string): SpeciesRef[] => [
  { label: '维基百科', hint: '中文百科词条', url: `https://zh.wikipedia.org/zh-cn/${encodeURIComponent(zh)}` },
  { label: 'Wikipedia', hint: '英文百科词条', url: `https://en.wikipedia.org/wiki/${en}` },
  { label: 'AWF', hint: '非洲野生动物基金会物种资料', url: `https://www.awf.org/wildlife-conservation/${awf}` },
]

export const iucnUrl = (latin: string) => `https://www.iucnredlist.org/search?query=${encodeURIComponent(latin)}&searchType=species`

const media = (id: SpeciesId) => ({ video: asset(`media/${id}.mp4`), poster: asset(`media/${id}.webp`), art: asset(`art/animals/${id}.webp`) })

export const SPECIES: Species[] = [
  {
    id: 'elephant', name: '非洲草原象', latin: 'Loxodonta africana', english: 'African savanna elephant',
    habitat: '金合欢清泉林地', iucn: 'EN', bigFive: true,
    stats: [
      { label: '体重（雄性）', value: '约 5,900 kg' }, { label: '肩高', value: '约 3.2 m' },
      { label: '孕期', value: '约 22 个月' }, { label: '野外寿命', value: '24–40 岁' },
    ],
    temper: '温厚重情 · 护群威严',
    calm: '它卷起长鼻友好地摆了摆，又扇了扇大耳朵。',
    angry: '双耳全张、高举象鼻，向前假冲锋！请给象群留出空间。',
    effect: '次声波光环',
    egg: '大象耳朵里布满血管，扇耳能给血液降温。象群由年长的母象带领，遇到危险会把小象围在中间。',
    ...media('elephant'), refs: refs('非洲草原象', 'African_bush_elephant', 'elephant'), location: '南非 · 阿多大象国家公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Savanna_Elephant_(Loxodonta_africana)_bull_drinking_from_a_rain_puddle.webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'giraffe', name: '马赛长颈鹿', latin: 'Giraffa tippelskirchi', english: 'Masai giraffe',
    habitat: '高冠金合欢草原', iucn: 'EN', bigFive: false,
    stats: [
      { label: '身高', value: '现存最高陆生动物' }, { label: '孕期', value: '15 个月' },
      { label: '野外寿命', value: '10–15 年' }, { label: '分类', value: '2025 年 IUCN 确认 4 个独立物种' },
    ],
    temper: '优雅好奇 · 警觉哨兵',
    calm: '它垂下长颈凑近你，眨眨眼，慢慢咀嚼。',
    angry: '它昂首远眺发出预警，旁边的斑马也跟着转过头。',
    effect: '头顶雷达波',
    egg: '长颈鹿站得高、看得远，常常最先发现狮子。其他食草动物会留意它的视线，它就是草原上的天然高空哨兵。',
    ...media('giraffe'), refs: refs('马赛长颈鹿', 'Masai_giraffe', 'giraffe'), location: '肯尼亚 · 内罗毕国家公园', credit: 'Addshore',
    source: 'https://commons.wikimedia.org/wiki/File:Nairobi_National_Park_(August_2025)_Giraffe_eating.webm',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
  },
  {
    id: 'lion', name: '非洲狮', latin: 'Panthera leo', english: 'African lion',
    habitat: '花岗岩狮岩高地（Kopje）', iucn: 'VU', bigFive: true,
    stats: [
      { label: '体重（雄狮）', value: '150–250 kg' }, { label: '短距冲刺', value: '80 km/h' },
      { label: '狮吼', value: '114 dB，可传 8 km' }, { label: '狩猎分工', value: '雌狮承担约 90%' },
    ],
    temper: '慵懒高傲 · 王者暴躁',
    calm: '它懒洋洋地甩甩尾巴，点点头，打了个大哈欠。',
    angry: '它挺身甩鬃，发出 114 分贝的低沉狮吼！',
    effect: '金色声浪震荡波',
    egg: '狮吼在约 8 公里外都能听见，用来宣示领地、召集同伴。狮群里多数狩猎由雌狮合作完成。',
    ...media('lion'), refs: refs('狮', 'Lion', 'lion'), location: '南非 · 克鲁格国家公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Lion_(Panthera_leo)_sniffing_at_the_ground.webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'rhino', name: '黑犀牛', latin: 'Diceros bicornis', english: 'Black rhinoceros',
    habitat: '红土荆棘灌木丛', iucn: 'CR', bigFive: true,
    stats: [
      { label: '体重', value: '800–1,400 kg' }, { label: '全球数量', value: '仅存约 6,487 只' },
      { label: '取食', value: '钩状上唇专吃灌木枝叶' }, { label: '野外寿命', value: '30–35 年' },
    ],
    temper: '独行暴躁 · 高度近视',
    calm: '它喷出一股白气鼻息，耳朵像雷达一样转来转去。',
    angry: '虚张声势！它低头刨土、向前假冲锋，然后小跑着转身。',
    effect: '红土尘雾',
    egg: '黑犀牛视力很差，几十米外就看不清，但嗅觉和听觉极其灵敏。被惊扰时常先冲再看。',
    ...media('rhino'), refs: refs('黑犀', 'Black_rhinoceros', 'rhinoceros'), location: '南非 · 山斑马国家公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Black_Rhino_(Diceros_bicornis_bicornis)_browsing_....webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'leopard', name: '非洲豹', latin: 'Panthera pardus', english: 'African leopard',
    habitat: '北岸岩石悬崖古木', iucn: 'VU', bigFive: true,
    stats: [
      { label: '体重（雄性）', value: '31–65 kg' }, { label: '短距冲刺', value: '58 km/h' },
      { label: '斑纹', value: '中空玫瑰花环斑' }, { label: '习性', value: '把猎物拖上树藏匿' },
    ],
    temper: '高冷孤傲 · 隐匿大师',
    calm: '它在岩石上轻甩长尾，冷漠地回眸一瞥。',
    angry: '它一跃上了金合欢的树影，只剩一双发光的眼睛。',
    effect: '树叶抖落',
    egg: '花豹力气很大，能把比自己还重的猎物拖上树枝，躲开狮子和鬣狗的抢夺。',
    ...media('leopard'), refs: refs('非洲豹', 'African_leopard', 'leopard'), location: '南非 · 克鲁格国家公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Leopard_(Panthera_pardus)_female_resting_in_a_tree_....webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'zebra', name: '平原斑马', latin: 'Equus quagga', english: 'Plains zebra',
    habitat: '中央金色花海草甸', iucn: 'NT', bigFive: false,
    stats: [
      { label: '体重', value: '250–300 kg' }, { label: '肩高', value: '约 1.5 m' },
      { label: '孕期', value: '13 个月' }, { label: '野外寿命', value: '约 20 年' },
    ],
    temper: '群居机敏 · 视觉防御',
    calm: '它低头啃草，轻轻踢了踢前蹄。',
    angry: '它原地尥蹶子，踢着腿绕小圈小跑！',
    effect: '黑白条纹残影',
    egg: '一群斑马跑起来，条纹连成一片，捕食者很难锁定其中一只。斑马也是大迁徙的先锋。',
    ...media('zebra'), refs: refs('平原斑馬', 'Plains_zebra', 'zebra'), location: '肯尼亚 · 内罗毕国家公园', credit: 'ROCKY',
    source: 'https://commons.wikimedia.org/wiki/File:Zebra_at_Nairobi_National_Park.webm',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
  },
  {
    id: 'cheetah', name: '东非猎豹', latin: 'Acinonyx jubatus', english: 'Cheetah',
    habitat: '东区白蚁丘冲刺草坡', iucn: 'VU', bigFive: false,
    stats: [
      { label: '极限时速', value: '约 112 km/h' }, { label: '体重', value: '21–72 kg' },
      { label: '全球野生', value: '约 7,000 只' }, { label: '面部', value: '防眩光黑色泪痕' },
    ],
    temper: '专注冷峻 · 极速猎手',
    calm: '它跃上白蚁丘顶，四处巡视。',
    angry: '它压低身姿，沿草坡高速冲刺一圈，再停下来喘气降温。',
    effect: '金色速度线与尘尾',
    egg: '猎豹是陆地上最快的动物，几秒内就能加速到百公里，但只能坚持很短的距离，冲刺后必须休息降温。',
    ...media('cheetah'), refs: refs('猎豹', 'Cheetah', 'cheetah'), location: '南非 · 卡拉哈迪跨境公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Cheetah_(Acinonyx_jubatus)_male_resting_in_the_shade_....webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'hippo', name: '河马', latin: 'Hippopotamus amphibius', english: 'Common hippopotamus',
    habitat: '马拉河湾浅滩湿地', iucn: 'VU', bigFive: false,
    stats: [
      { label: '体重', value: '1,300–3,600 kg' }, { label: '咬合力', value: '约 1,800 PSI' },
      { label: '皮肤', value: '分泌粉红色天然防晒液' }, { label: '交流', value: '80% 在水下完成' },
    ],
    temper: '嗜水暴脾气 · 河道霸主',
    calm: '它潜出水面抖抖耳朵，吐出一串水泡。',
    angry: '它张开 150° 的巨口亮出獠牙，猛地甩起水花！',
    effect: '水花飞溅',
    egg: '河马咬合力约 1,800 PSI，是陆地动物中最强之一。它看起来笨重，却是非洲最危险的大型动物之一。',
    ...media('hippo'), refs: refs('河马', 'Hippopotamus', 'hippopotamus'), location: '乌干达 · 伊丽莎白女王国家公园', credit: 'Giles Laurent',
    source: 'https://commons.wikimedia.org/wiki/File:003_Baby_Hippopotamus_in_the_rain_at_Queen_Elizabeth_National_Park_Video_by_Giles_Laurent.webm',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
  },
  {
    id: 'buffalo', name: '非洲水牛', latin: 'Syncerus caffer', english: 'African buffalo',
    habitat: '西区沼泽泥潭草滩', iucn: 'NT', bigFive: true,
    stats: [
      { label: '体重（雄性）', value: '425–870 kg' }, { label: '角盾', value: '额头融合的骨质角盾' },
      { label: '群体', value: '大群可超 1,000 头' }, { label: '驯化', value: '从未被驯化' },
    ],
    temper: '刚烈团结 · 泥浴达人',
    calm: '它在泥潭里惬意地甩了甩泥点。',
    angry: '它低下厚重的角盾，闷哼着蹬蹄，摆出防御阵势！',
    effect: '泥点飞溅',
    egg: '水牛群遇到狮子会围成一圈，把小牛护在中间，成年水牛甚至会合力反击狮群。',
    ...media('buffalo'), refs: refs('非洲水牛', 'African_buffalo', 'african-buffalo'), location: '南非 · 克鲁格国家公园', credit: 'Bernard DUPONT',
    source: 'https://commons.wikimedia.org/wiki/File:Cape_Buffaloes_(Syncerus_caffer)_bulls_....webm',
    license: 'CC BY-SA 2.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/2.0',
  },
  {
    id: 'wildebeest', name: '蓝角马', latin: 'Connochaetes taurinus', english: 'Blue wildebeest',
    habitat: '马拉河大迁徙渡口', iucn: 'LC', bigFive: false,
    stats: [
      { label: '体重', value: '110–275 kg' }, { label: '肩高', value: '1.1–1.45 m' },
      { label: '野外寿命', value: '18–20 年' }, { label: '身份', value: '东非大迁徙绝对主角' },
    ],
    temper: '热衷迁徙 · 群体躁动',
    calm: '它发出洪亮的鼻音，呼唤同伴。',
    angry: '两头角马同步踏步扬尘，朝马拉河渡口试探着前冲！',
    effect: '河岸尘土',
    egg: '每年 7–10 月，逾百万头角马跨过马拉河。它们靠此起彼伏的鼻音保持联系，维持庞大的队形。',
    ...media('wildebeest'), refs: refs('斑纹角马', 'Blue_wildebeest', 'wildebeest'), location: '肯尼亚 · 马赛马拉国家保护区', credit: 'Lebu Ayiga',
    source: 'https://commons.wikimedia.org/wiki/File:Wildebeest_herd_running_in_the_Maasai_Mara_National_Reserve.webm',
    license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0',
  },
]

export const SPECIES_BY_ID = Object.fromEntries(SPECIES.map(s => [s.id, s])) as Record<SpeciesId, Species>

export const RESERVE = {
  name: '马赛马拉国家保护区',
  english: 'Masai Mara National Reserve',
  facts: [
    { label: '位置', value: '肯尼亚西南部 · 纳罗克郡' },
    { label: '划定', value: '1961 年' },
    { label: '面积', value: '约 1,510 km²（580 平方英里）' },
    { label: '海拔', value: '1,480–2,280 m' },
  ],
  meaning: '「Mara」在马赛语（Maa）中意为「斑驳的」。',
  migration: '每年 7 月至 10 月旱季，逾百万头蓝角马携平原斑马与瞪羚，从塞伦盖蒂北迁跨越马拉河。',
  refs: [
    { label: '维基百科', hint: '中文百科词条', url: `https://zh.wikipedia.org/zh-cn/${encodeURIComponent('马赛马拉')}` },
    { label: 'Wikipedia', hint: '英文百科词条', url: 'https://en.wikipedia.org/wiki/Maasai_Mara' },
    { label: '大迁徙', hint: '英文百科：塞伦盖蒂大迁徙', url: 'https://en.wikipedia.org/wiki/Serengeti#Great_migration' },
  ] as SpeciesRef[],
}
