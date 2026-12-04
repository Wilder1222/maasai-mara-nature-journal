import { create } from 'zustand'

/**
 * Render quality. 'high' is the full look. 'lite' is for machines that cannot hold the frame rate: no GTAO
 * pass, the sun's shadow map every second frame, 6 grass shells instead of 10. With the CPU slowed 4x at
 * 1280x720 (a stand-in for a mid-range machine) it measured 23-56 fps against 16-29 for 'high'; the spread is
 * the test machine's own (its turbo clock varies). The reference machine keeps 'high'.
 *
 * The app switches to 'lite' by itself when the frame rate stays under LITE_BELOW for 9 seconds once the
 * scene is up (see useQualityWatch in World.tsx), and never switches back in that session.
 * ?quality=lite or ?quality=high forces a tier.
 */
export type Quality = 'high' | 'lite'

const forced = (() => {
  const q = new URLSearchParams(location.search).get('quality')
  return q === 'lite' || q === 'high' ? q : null
})()

export const useQuality = create<{ quality: Quality; auto: boolean; setQuality: (q: Quality) => void }>(set => ({
  quality: forced ?? 'high',
  auto: forced === null,
  setQuality: quality => set({ quality }),
}))

/** Frames per second under which the app drops to 'lite'. */
export const LITE_BELOW = 40
