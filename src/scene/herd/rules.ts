// The migration herd's numbers, shared by the GPU and the CPU simulation and the controller (Herd.tsx explains the whole).

export type Kind = 'wildebeest' | 'gazelle'
export const KINDS: Kind[] = ['wildebeest', 'gazelle']
export const COUNT: Record<'high' | 'lite' | 'cpu', Record<Kind, number>> = {
  high: { wildebeest: 240, gazelle: 60 },
  lite: { wildebeest: 120, gazelle: 30 },
  cpu: { wildebeest: 12, gazelle: 3 },
}
/** Height on the board. Smaller than the lead wildebeest (0.48), so a few hundred fit on two plates. */
export const HEIGHT: Record<Kind, number> = { wildebeest: 0.27, gazelle: 0.17 }
/** Body radius, for spacing. */
export const BODY: Record<Kind, number> = { wildebeest: 0.075, gazelle: 0.055 }
/** Board units one walk cycle covers: the legs follow the ground speed. */
export const STRIDE: Record<Kind, number> = { wildebeest: 0.12, gazelle: 0.1 }
/** Speeds (board units / s); in water times waterK, gazelles times gazelleK. */
export const SPEED = { graze: 0.06, trek: 0.3, flee: 0.75, waterK: 0.7, gazelleK: 1.15 }
export const NEIGH = 0.42
/**
 * Spacing: a neighbour's distance along this animal's heading counts `along` times (bodies are longer than wide), and
 * besides steering away, crowded animals are pushed apart at up to `max` units/s (`push` per unit of overlap). The push
 * moves them without turning them or driving the walk cycle, so a packed crowd at a ford never sinks into itself.
 */
export const SEP = { along: 0.55, push: 0.35, max: 0.12 }
/** Width of the migrating column: each animal keeps to its own lane across the route (narrowed by walls and crowding). */
export const LANE = 0.34
export const CELL = 0.06
/** The herd keeps this far from the ground the jeep drives over (an animal's mesh reaches ~0.17 from its centre). */
export const ROAD_KEEP = 0.2
export const TILES = new Set(['wildebeest', 'hippo'])
export const GRAZE_R = 1.5
export const WP_MAX = 96
export const REP_MAX = 12
/**
 * The two fords, by x range on the hippo plate (the river runs along x there, the far bank is a strip by the board's
 * edge): out across the eastern one, back across the western one, clear of the hippo's pool further west.
 */
export const FORDS: [number, number][] = [[8.0, 9.3], [5.5, 6.6]]
/**
 * Each ford's gate opens when `crowd` of those still to cross wait on the bank (at least 4) or `wait` s after the
 * first got there, and then stays open for the rest of the lap. The far bank is a narrow strip, so the way back
 * gathers less.
 */
export const GATE = [{ crowd: 0.35, wait: 6 }, { crowd: 0.15, wait: 3 }]
/**
 * The release spread of a lap, and the wait from the button (or the herd showing up) to the first animal leaving.
 * (Holding the herd on the far bank until a second press was tried: the strip there is too narrow for 300, and the
 * queue backed up into the river.)
 */
export const LAP = { spread: { gpu: 12, cpu: 6 }, first: 2.5 }

export const SAY = {
  calm: '大迁徙：每年约 130 万头角马带着斑马和瞪羚，追着雨水和青草，在塞伦盖蒂和马赛马拉之间绕一大圈。',
  angry: '兽群受惊散开！渡马拉河时，它们先在岸边挤成一团，再一头接一头跳进河里。',
}

/**
 * What a lap of the migration is doing now (the 大迁徙 button shows it) and the line told when it starts. The
 * order is the order of a lap; a phase is told once a lap.
 */
export const PHASES = {
  set: { label: '出发', say: '大迁徙开始：角马群离开草场，排成长队走向马拉河。' },
  gather: { label: '岸边集结', say: '角马挤在河岸上，谁也不敢先下水……' },
  cross: { label: '渡河', say: '第一头角马跳进马拉河，整群跟着冲了下去！鳄鱼正盯着它们。' },
  far: { label: '对岸', say: '过河了！兽群沿着对岸走向西边的渡口。' },
  back: { label: '回渡', say: '兽群再一次跳进马拉河，往草场游回去。' },
  home: { label: '回草场', say: '兽群爬上岸，回到草场。' },
  done: { label: '完成', say: '大迁徙走完一圈。点「再迁徙一次」可以再看。' },
} as const
export type MigrationPhase = keyof typeof PHASES
