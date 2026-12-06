import { useEffect, useState, type RefObject } from 'react'

/**
 * Phone layout: the Xiaomi Browser container at most 760 px wide. The host floats its back / home / favourite
 * buttons over the top of the page there, so the top bar starts below var(--host-top-safe) and the other controls
 * move to a dock at the bottom (index.css). PAD and PC (> 760 px) keep the desktop layout.
 */
const PHONE = '(max-width: 760px)'

export function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches)
  useEffect(() => {
    const m = matchMedia(PHONE)
    const on = () => setPhone(m.matches)
    m.addEventListener('change', on)
    on()
    return () => m.removeEventListener('change', on)
  }, [])
  return phone
}

/** Keeps an element's height in a CSS variable on <html> (--top-h, --dock-h: the cards between them fit to them). */
export function useHeightVar(ref: RefObject<HTMLElement | null>, name: string) {
  useEffect(() => {
    const el = ref.current
    const root = document.documentElement.style
    if (!el) return
    const ro = new ResizeObserver(() => root.setProperty(name, `${Math.ceil(el.getBoundingClientRect().height)}px`))
    ro.observe(el)
    return () => { ro.disconnect(); root.setProperty(name, '0px') }
  }, [ref, name])
}
