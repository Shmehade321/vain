// Draws the app icon and writes it in every format the systems want. Run `pnpm icon` after changing the drawing.
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import { ARMS } from '../src/ui/mark.ts'

const INK = '#e6eeee', STEPS = ['#67c7d4', '#f0b35e', '#ff9b73']
const mark = ARMS.map((d, i) => `<path d="${d}" fill="${i ? STEPS[i - 1] : INK}" stroke="${i ? STEPS[i - 1] : INK}" stroke-width="1.6" stroke-linejoin="round"/>`).join('')
/** `room` is the empty edge. `zoom` makes the letter larger for small sizes. */
const svg = (room, zoom = 1, shadow = false) => {
  const s = (100 - 2 * room) / 100, f = `translate(${room} ${room}) scale(${s})`, z = `translate(${50 - 50 * zoom} ${50 - 50.5 * zoom}) scale(${zoom})`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a4046"/><stop offset="1" stop-color="#0c1416"/></linearGradient><linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".5" stop-color="#fff" stop-opacity=".07"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>${shadow ? '<filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.1" flood-opacity=".35"/></filter>' : ''}</defs><g transform="${f}"><rect width="100" height="100" rx="22.5" fill="url(#tile)"${shadow ? ' filter="url(#drop)"' : ''}/><rect x=".5" y=".5" width="99" height="99" rx="22" fill="none" stroke="url(#rim)"/><g transform="${z}">${mark}</g></g></svg>`
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), page = await browser.newPage()
const png = async (source, size) => {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${source}`)
  return page.screenshot({ omitBackground: true })
}
const zoom = (size) => (size <= 24 ? 1.22 : size <= 48 ? 1.12 : 1)
const plain = (size) => png(svg(size <= 48 ? 0 : 3, zoom(size)), size), mac = (size) => png(svg(9.77, zoom(size), size > 64), size)

fs.mkdirSync('assets/icons', { recursive: true })
fs.writeFileSync('assets/icon.svg', `${svg(3)}\n`)
for (const n of [16, 32, 48, 64, 128, 256, 512]) fs.writeFileSync(`assets/icons/${n}x${n}.png`, await plain(n))

// Windows: a small header, one entry per picture, then the pictures.
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256], pics = []
for (const n of sizes) pics.push(await plain(n))
const head = Buffer.alloc(6 + 16 * sizes.length); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
let at = head.length
sizes.forEach((n, i) => { const o = 6 + 16 * i; head.writeUInt8(n % 256, o); head.writeUInt8(n % 256, o + 1); head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6); head.writeUInt32LE(pics[i].length, o + 8); head.writeUInt32LE(at, o + 12); at += pics[i].length })
fs.writeFileSync('assets/icon.ico', Buffer.concat([head, ...pics]))

// macOS: the length and a code for each picture. Codes icp4 and icp5 stay out, because Finder draws a PNG there as noise. Its icons keep an empty edge.
const parts = []
for (const [code, n] of [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]]) {
  const b = await mac(n), h = Buffer.alloc(8); h.write(code, 'latin1'); h.writeUInt32BE(b.length + 8, 4); parts.push(h, b)
}
const all = Buffer.concat(parts), top = Buffer.alloc(8); top.write('icns', 'latin1'); top.writeUInt32BE(all.length + 8, 4)
fs.writeFileSync('assets/icon.icns', Buffer.concat([top, all]))
fs.writeFileSync('assets/icon-mac.png', await mac(512))
await browser.close()
