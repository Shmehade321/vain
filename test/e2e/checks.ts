import type { Page } from '@playwright/test'

/** Lists visible text that is too faint or too small. Disabled controls and logos are exempt, as in WCAG. */
export const faint = (p: Page): Promise<string[]> => p.evaluate(() => {
  type C = [number, number, number, number]
  const parse = (c: string): C => { const n = c.match(/[\d.]+/g)!.map(Number); return [n[0]!, n[1]!, n[2]!, n[3] ?? 1] }
  const over = (a: C, b: C): C => [0, 1, 2].map((i) => a[i]! * a[3] + b[i]! * (1 - a[3])).concat(1) as C
  const lum = (c: C) => { const f = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]) }
  const bad = new Set<string>(), w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  while (w.nextNode()) {
    const el = w.currentNode.parentElement!, text = w.currentNode.textContent!.trim()
    if (!text || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || el.closest(':disabled, script, style, .sr, .tile')) continue
    const layers: C[] = []; for (let e: Element | null = el; e; e = e.parentElement) layers.push(parse(getComputedStyle(e).backgroundColor))
    const bg = layers.reverse().reduce((a, b) => over(b, a), [0, 0, 0, 1] as C), s = getComputedStyle(el), fg = over(parse(s.color), bg), [x, y] = [lum(fg), lum(bg)].sort((a, b) => b - a) as [number, number]
    const ratio = (x + 0.05) / (y + 0.05)
    if (ratio < 4.5) bad.add(`${ratio.toFixed(2)} "${text.slice(0, 40)}"`); if (parseFloat(s.fontSize) < 12) bad.add(`${s.fontSize} "${text.slice(0, 40)}"`)
  }
  return [...bad]
})
/** Controls a screen reader could not name, and fixed parts whose content is cut off sideways. */
export const unnamed = (p: Page): Promise<string[]> => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, input, textarea, select, [tabindex="0"]')].filter((e) => e.checkVisibility() && !(e.getAttribute('aria-label') || e.textContent?.trim() || (e as HTMLInputElement).labels?.length)).map((e) => e.outerHTML.slice(0, 120)))
export const sideways = (p: Page): Promise<number> => p.evaluate(() => document.documentElement.scrollWidth - innerWidth)
/** Walks with Tab and reports stops without a visible focus ring. */
export async function walk(p: Page, max = 80): Promise<{ stops: number; hidden: string[]; path: string[] }> {
  const hidden: string[] = [], path: string[] = []; let stops = 0
  await p.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  for (let i = 0; i < max; i++) {
    await p.keyboard.press('Tab')
    const r = await p.evaluate(() => { const e = document.activeElement as HTMLElement; if (!e || e === document.body) return null; const seen = (e as any).__seen; (e as any).__seen = true; const s = getComputedStyle(e), box = e.closest('.composer'); return { seen, ok: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || (!!box && getComputedStyle(box).boxShadow !== 'none'), what: e.outerHTML.slice(0, 100), name: e.getAttribute('aria-label') || e.innerText.slice(0, 40) } })
    path.push(r ? `${r.seen ? 'again ' : ''}${r.name}` : 'nothing'); if (!r || r.seen) break
    stops++; if (!r.ok) hidden.push(r.what)
  }
  return { stops, hidden, path }
}
