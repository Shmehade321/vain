/**
 * Thirty small coding tasks. `hidden` is a test the agent never sees. It fails on `files` and passes with `answer`;
 * test/unit/bench.test.ts proves both for every task.
 */
export interface Task { id: string; prompt: string; files: Record<string, string>; hidden: string; answer: Record<string, string> }
type Files = Record<string, string>
const task = (id: string, prompt: string, files: Files, hidden: string, answer: Files): Task => ({ id, prompt, files, hidden, answer })

export const TASKS: Task[] = [
  // Bugs with a clear report
  task('cents', 'Order totals are sometimes off by a cent, for example 3 items at 1.10 show 3.3000000000000003. total() in src/order.js must return an exact amount with two decimals as a number.',
    { 'src/order.js': 'export function total(lines) {\n  let sum = 0\n  for (const l of lines) sum += l.price * l.count\n  return sum\n}\n' },
    `const { total } = await load('src/order.js')
t('adds in cents', () => { eq(total([{ price: 1.1, count: 3 }]), 3.3); eq(total([{ price: 0.1, count: 1 }, { price: 0.2, count: 1 }]), 0.3); eq(total([{ price: 1.005, count: 1 }, { price: 19.99, count: 3 }]) > 60, true); eq(total([]), 0) })`,
    { 'src/order.js': 'export function total(lines) {\n  return lines.reduce((sum, l) => sum + Math.round(l.price * 100) * l.count, 0) / 100\n}\n' }),
  task('pages', 'The last page of the product list is missing when the number of products is not a multiple of the page size. Fix it in src/pages.js.',
    { 'src/pages.js': 'export const pageCount = (items, size) => Math.floor(items.length / size)\nexport const page = (items, n, size) => items.slice(n * size, n * size + size - 1)\n' },
    `const { pageCount, page } = await load('src/pages.js')
t('counts every page', () => { eq(pageCount([1, 2, 3], 2), 2); eq(pageCount([1, 2], 2), 1); eq(pageCount([], 2), 0) })
t('pages are complete', () => { eq(page([1, 2, 3, 4, 5], 0, 2), [1, 2]); eq(page([1, 2, 3, 4, 5], 2, 2), [5]) })`,
    { 'src/pages.js': 'export const pageCount = (items, size) => Math.ceil(items.length / size)\nexport const page = (items, n, size) => items.slice(n * size, n * size + size)\n' }),
  task('mutate', 'Sorting the report changes the order of the original list, which breaks the table next to it. Fix top() in src/report.js without changing what it returns.',
    { 'src/report.js': 'export function top(rows, n) {\n  return rows.sort((a, b) => b.sales - a.sales).slice(0, n)\n}\n' },
    `const { top } = await load('src/report.js')
t('leaves the list alone', () => { const r = [{ sales: 1 }, { sales: 3 }, { sales: 2 }]; eq(top(r, 2), [{ sales: 3 }, { sales: 2 }]); eq(r.map((x) => x.sales), [1, 3, 2]) })`,
    { 'src/report.js': 'export function top(rows, n) {\n  return [...rows].sort((a, b) => b.sales - a.sales).slice(0, n)\n}\n' }),
  task('escape', 'Names with characters such as < or & break the page. Make render() in src/html.js safe for text and for attribute values.',
    { 'src/html.js': 'export const render = (user) => `<a title="${user.name}">${user.name}</a>`\n' },
    `const { render } = await load('src/html.js')
t('escapes', () => { const h = render({ name: '<b>"A" & B</b>' }); ok(!h.includes('<b>')); ok(!/title="[^"]*"A/.test(h)); ok(h.includes('&lt;b&gt;')); ok(h.includes('&amp; B')); ok(!h.includes('&amp;lt;')) })
t('plain names stay', () => eq(render({ name: 'Ann' }), '<a title="Ann">Ann</a>'))`,
    { 'src/html.js': `const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }\nconst esc = (t) => String(t).replace(/[&<>"']/g, (c) => MAP[c])\nexport const render = (user) => \`<a title="\${esc(user.name)}">\${esc(user.name)}</a>\`\n` }),
  task('zero', 'A quantity of 0 is shown as the default of 1, and an empty note becomes "none". Only missing values should get the default. Fix src/form.js.',
    { 'src/form.js': "export const read = (f) => ({ count: f.count || 1, note: f.note || 'none', gift: f.gift || true })\n" },
    `const { read } = await load('src/form.js')
t('keeps falsy values', () => eq(read({ count: 0, note: '', gift: false }), { count: 0, note: '', gift: false }))
t('fills missing ones', () => eq(read({}), { count: 1, note: 'none', gift: true }))`,
    { 'src/form.js': "export const read = (f) => ({ count: f.count ?? 1, note: f.note ?? 'none', gift: f.gift ?? true })\n" }),
  task('month-end', 'Monthly renewals that start on 31 January jump to March. nextMonth() in src/renew.js should use the last day of a shorter month. Dates are YYYY-MM-DD in UTC.',
    { 'src/renew.js': "export function nextMonth(day) {\n  const d = new Date(day + 'T00:00:00Z')\n  d.setUTCMonth(d.getUTCMonth() + 1)\n  return d.toISOString().slice(0, 10)\n}\n" },
    `const { nextMonth } = await load('src/renew.js')
t('month ends', () => { eq(nextMonth('2025-01-31'), '2025-02-28'); eq(nextMonth('2024-01-30'), '2024-02-29'); eq(nextMonth('2025-12-31'), '2026-01-31'); eq(nextMonth('2025-03-31'), '2025-04-30'); eq(nextMonth('2025-04-15'), '2025-05-15') })`,
    { 'src/renew.js': "export function nextMonth(day) {\n  const [y, m, d] = day.split('-').map(Number)\n  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate()\n  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10)\n}\n" }),
  task('race', 'When someone types quickly, an old search result sometimes replaces the new one. Fix createSearch() in src/search.js so only the latest call may show results. Results of older calls must be ignored, also when they fail.',
    { 'src/search.js': 'export function createSearch(fetcher, show, fail) {\n  return async (text) => {\n    try { show(await fetcher(text)) } catch (e) { fail(e) }\n  }\n}\n' },
    `const { createSearch } = await load('src/search.js')
const later = (ms, v, bad) => new Promise((r, j) => setTimeout(() => (bad ? j(new Error(v)) : r(v)), ms))
t('latest wins', async () => { const out = []; const s = createSearch((x) => (x === 'a' ? later(40, 'A') : later(5, 'B')), (v) => out.push(v), () => out.push('bad')); await Promise.all([s('a'), s('b')]); eq(out, ['B']) })
t('old failures are ignored', async () => { const out = []; const s = createSearch((x) => (x === 'a' ? later(40, 'A', true) : later(5, 'B')), (v) => out.push(v), () => out.push('bad')); await Promise.all([s('a'), s('b')]); eq(out, ['B']) })
t('a new failure is shown', async () => { const out = []; const s = createSearch(() => later(1, 'x', true), () => out.push('no'), (e) => out.push(e.message)); await s('a'); eq(out, ['x']) })`,
    { 'src/search.js': 'export function createSearch(fetcher, show, fail) {\n  let latest = 0\n  return async (text) => {\n    const mine = ++latest\n    try { const r = await fetcher(text); if (mine === latest) show(r) } catch (e) { if (mine === latest) fail(e) }\n  }\n}\n' }),
  task('csv', 'Importing a CSV breaks when a field contains a comma, a quote or a line break inside quotes. Fix parse() in src/csv.js. It returns an array of rows, each an array of strings.',
    { 'src/csv.js': "export const parse = (text) => text.trim().split('\\n').map((l) => l.split(','))\n" },
    `const { parse } = await load('src/csv.js')
t('plain', () => eq(parse('a,b\\nc,d\\n'), [['a', 'b'], ['c', 'd']]))
t('quoted', () => eq(parse('"a,1","say ""hi""","two\\nlines"\\nx,,z'), [['a,1', 'say "hi"', 'two\\nlines'], ['x', '', 'z']]))
t('windows line ends', () => eq(parse('a,b\\r\\nc,d\\r\\n'), [['a', 'b'], ['c', 'd']]))`,
    { 'src/csv.js': `export function parse(text) {
  const rows = [], n = text.length
  let row = [], cell = '', quoted = false, any = false
  for (let i = 0; i < n; i++) {
    const c = text[i]
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false } else cell += c }
    else if (c === '"') { quoted = true; any = true }
    else if (c === ',') { row.push(cell); cell = ''; any = true }
    else if (c === '\\n' || c === '\\r') { if (c === '\\r' && text[i + 1] === '\\n') i++; if (any || cell) rows.push([...row, cell]); row = []; cell = ''; any = false }
    else cell += c
  }
  if (any || cell) rows.push([...row, cell])
  return rows
}
` }),
  task('leak', 'Every time the price widget is opened and closed, one more listener stays behind. Fix src/widget.js. open() returns a function that closes it.',
    { 'src/widget.js': "export function open(bus, show) {\n  bus.on('price', (p) => show(p))\n  const timer = setInterval(() => show('refresh'), 1000)\n  return () => { bus.off('price', show) }\n}\n" },
    `const { EventEmitter } = await import('node:events'), { open } = await load('src/widget.js')
t('leaves nothing behind', () => { const bus = new EventEmitter(), seen = []; const before = process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length; const close = open(bus, (p) => seen.push(p)); bus.emit('price', 5); eq(seen, [5]); close(); eq(bus.listenerCount('price'), 0); eq(process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length, before) })`,
    { 'src/widget.js': "export function open(bus, show) {\n  const on = (p) => show(p)\n  bus.on('price', on)\n  const timer = setInterval(() => show('refresh'), 1000)\n  return () => { bus.off('price', on); clearInterval(timer) }\n}\n" }),
  task('slug', 'Titles such as "Crème brûlée & café!" give broken links. slug() in src/slug.js should give "creme-brulee-cafe": lower case, accents removed, one dash between words, none at the ends.',
    { 'src/slug.js': "export const slug = (t) => t.toLowerCase().replace(/ /g, '-')\n" },
    `const { slug } = await load('src/slug.js')
t('slugs', () => { eq(slug('Crème brûlée & café!'), 'creme-brulee-cafe'); eq(slug('  Hello   World  '), 'hello-world'); eq(slug('A--B'), 'a-b'); eq(slug('2 for 1'), '2-for-1') })`,
    { 'src/slug.js': "export const slug = (t) => t.normalize('NFKD').replace(/\\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')\n" }),

  // Small features
  task('retry', 'Add retry(fn, { times, wait }) to src/retry.js. It calls fn until it succeeds, at most `times` times, waits `wait` ms after the first failure and twice as long after each next one, and finally throws the last error. An error with `fatal: true` is thrown at once.',
    { 'src/retry.js': '// Add retry here.\n' },
    `const { retry } = await load('src/retry.js')
t('succeeds later', async () => { let n = 0; eq(await retry(async () => { if (++n < 3) throw new Error('no'); return n }, { times: 3, wait: 1 }), 3) })
t('gives up with the last error', async () => { let n = 0; await rejects(retry(async () => { throw new Error('e' + ++n) }, { times: 3, wait: 1 }), /e3/); eq(n, 3) })
t('fatal stops', async () => { let n = 0; await rejects(retry(async () => { n++; throw Object.assign(new Error('x'), { fatal: true }) }, { times: 5, wait: 1 }), /x/); eq(n, 1) })
t('waits longer each time', async () => { const at = []; await retry(async () => { at.push(performance.now()); if (at.length < 3) throw new Error('no') }, { times: 3, wait: 40 }); ok(at[1] - at[0] >= 35); ok(at[2] - at[1] >= 75) })
t('no wait after the last try', async () => { const a = performance.now(); await rejects(retry(async () => { throw new Error('no') }, { times: 1, wait: 500 }), /no/); ok(performance.now() - a < 300) })`,
    { 'src/retry.js': 'export async function retry(fn, { times, wait }) {\n  for (let i = 1; ; i++) {\n    try { return await fn() } catch (e) { if (e?.fatal || i >= times) throw e }\n    await new Promise((r) => setTimeout(r, wait * 2 ** (i - 1)))\n  }\n}\n' }),
  task('coupon', 'Add coupons to src/checkout.js. checkout(cart, coupon) takes { percent } or { amount }. Neither may take the total below 0, `min` on a coupon is the smallest subtotal it works for, and shipping (5, free from a subtotal of 50 before the coupon) is never discounted.',
    { 'src/checkout.js': 'export function checkout(cart) {\n  const subtotal = cart.reduce((s, i) => s + i.price * i.count, 0)\n  const shipping = subtotal >= 50 ? 0 : 5\n  return { subtotal, shipping, total: subtotal + shipping }\n}\n' },
    `const { checkout } = await load('src/checkout.js')
const cart = (p) => [{ price: p, count: 1 }]
t('no coupon', () => eq(checkout(cart(20)).total, 25))
t('percent', () => { eq(checkout(cart(40), { percent: 10 }).total, 41); eq(checkout(cart(60), { percent: 50 }).total, 30) })
t('amount', () => { eq(checkout(cart(20), { amount: 5 }).total, 20); eq(checkout(cart(20), { amount: 100 }).total, 5) })
t('minimum', () => { eq(checkout(cart(20), { amount: 5, min: 30 }).total, 25); eq(checkout(cart(30), { amount: 5, min: 30 }).total, 30) })`,
    { 'src/checkout.js': 'export function checkout(cart, coupon) {\n  const subtotal = cart.reduce((s, i) => s + i.price * i.count, 0)\n  const shipping = subtotal >= 50 ? 0 : 5\n  const usable = coupon && subtotal >= (coupon.min ?? 0)\n  const discount = usable ? Math.min(subtotal, coupon.percent ? (subtotal * coupon.percent) / 100 : (coupon.amount ?? 0)) : 0\n  return { subtotal, shipping, discount, total: subtotal - discount + shipping }\n}\n' }),
  task('cache', 'Add an optional third argument `max` to createCache() in src/cache.js. When there are more than `max` entries, remove the one that was used longest ago. Both get and set count as use.',
    { 'src/cache.js': 'export function createCache(ttl, now = Date.now) {\n  const m = new Map()\n  return {\n    get(k) { const e = m.get(k); if (!e) return undefined; if (now() - e.at > ttl) { m.delete(k); return undefined } return e.v },\n    set(k, v) { m.set(k, { v, at: now() }) },\n    get size() { return m.size },\n  }\n}\n' },
    `const { createCache } = await load('src/cache.js')
t('drops the least recently used', () => { const c = createCache(1000, () => 0, 2); c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3); eq([c.get('a'), c.get('b'), c.get('c')], [1, undefined, 3]) })
t('setting again counts as use', () => { const c = createCache(1000, () => 0, 2); c.set('a', 1); c.set('b', 2); c.set('a', 9); c.set('c', 3); eq([c.get('a'), c.get('b')], [9, undefined]); eq(c.size, 2) })
t('reading does not make an entry younger', () => { let n = 0; const c = createCache(10, () => n, 2); c.set('a', 1); n = 8; eq(c.get('a'), 1); n = 12; eq(c.get('a'), undefined) })
t('no limit by default', () => { const c = createCache(10, () => 0); for (let i = 0; i < 50; i++) c.set(i, i); eq(c.size, 50) })`,
    { 'src/cache.js': 'export function createCache(ttl, now = Date.now, max = Infinity) {\n  const m = new Map()\n  return {\n    get(k) {\n      const e = m.get(k)\n      if (!e) return undefined\n      m.delete(k)\n      if (now() - e.at > ttl) return undefined\n      m.set(k, e)\n      return e.v\n    },\n    set(k, v) { m.delete(k); m.set(k, { v, at: now() }); if (m.size > max) m.delete(m.keys().next().value) },\n    get size() { return m.size },\n  }\n}\n' }),
  task('args', 'Write parseArgs(list) in src/args.js. "--name value" and "--name=value" set a string, "--flag" followed by another option or nothing sets true, "--no-flag" sets false, everything else goes to `_` in order, and after "--" everything goes to `_`.',
    { 'src/args.js': 'export function parseArgs(list) {\n  return { _: list }\n}\n' },
    `const { parseArgs } = await load('src/args.js')
t('options', () => eq({ ...parseArgs(['build', '--out', 'dist', '--mode=dev', '--watch', '--no-color']) }, { _: ['build'], out: 'dist', mode: 'dev', watch: true, color: false }))
t('two dashes', () => eq({ ...parseArgs(['--a', '--', '--b', 'c']) }, { _: ['--b', 'c'], a: true }))
t('equals in the value', () => eq(parseArgs(['--q=a=b']).q, 'a=b'))`,
    { 'src/args.js': "export function parseArgs(list) {\n  const out = { _: [] }\n  for (let i = 0; i < list.length; i++) {\n    const a = list[i]\n    if (a === '--') { out._.push(...list.slice(i + 1)); break }\n    if (!a.startsWith('--')) { out._.push(a); continue }\n    const eq = a.indexOf('=')\n    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1)\n    else if (a.startsWith('--no-')) out[a.slice(5)] = false\n    else if (i + 1 < list.length && !list[i + 1].startsWith('--')) out[a.slice(2)] = list[++i]\n    else out[a.slice(2)] = true\n  }\n  return out\n}\n" }),
  task('undo', 'Add undo() and redo() to the editor in src/editor.js. Both return true when they did something. A new change clears what could be redone.',
    { 'src/editor.js': "export function createEditor(text = '') {\n  return {\n    get text() { return text },\n    insert(at, s) { text = text.slice(0, at) + s + text.slice(at) },\n    remove(at, n) { text = text.slice(0, at) + text.slice(at + n) },\n  }\n}\n" },
    `const { createEditor } = await load('src/editor.js')
t('goes back and forward', () => { const e = createEditor('ab'); e.insert(1, 'X'); e.remove(0, 1); eq(e.text, 'Xb'); eq(e.undo(), true); eq(e.text, 'aXb'); e.undo(); eq(e.text, 'ab'); eq(e.undo(), false); eq(e.redo(), true); e.redo(); eq(e.text, 'Xb'); eq(e.redo(), false) })
t('a change clears redo', () => { const e = createEditor(''); e.insert(0, 'a'); e.undo(); e.insert(0, 'b'); eq(e.redo(), false); eq(e.text, 'b') })`,
    { 'src/editor.js': "export function createEditor(text = '') {\n  const back = [], forward = []\n  const change = (next) => { back.push(text); forward.length = 0; text = next }\n  const move = (from, to) => { if (!from.length) return false; to.push(text); text = from.pop(); return true }\n  return {\n    get text() { return text },\n    insert(at, s) { change(text.slice(0, at) + s + text.slice(at)) },\n    remove(at, n) { change(text.slice(0, at) + text.slice(at + n)) },\n    undo: () => move(back, forward),\n    redo: () => move(forward, back),\n  }\n}\n" }),
  task('limit', 'Write createLimiter(max) in src/limiter.js. It returns run(fn), which starts at most `max` async functions at once, starts waiting ones in order, and passes on each result or error.',
    { 'src/limiter.js': 'export const createLimiter = (max) => (fn) => fn()\n' },
    `const { createLimiter } = await load('src/limiter.js')
const nap = (ms) => new Promise((r) => setTimeout(r, ms))
t('never more than max, in order', async () => { let now = 0, most = 0; const order = [], run = createLimiter(2); const r = await Promise.all([1, 2, 3, 4, 5].map((i) => run(async () => { order.push(i); most = Math.max(most, ++now); await nap(5); now--; return i * 2 }))); eq(r, [2, 4, 6, 8, 10]); eq(most, 2); eq(order, [1, 2, 3, 4, 5]) })
t('an error does not block the rest', async () => { const run = createLimiter(1); const bad = run(async () => { throw new Error('no') }), good = run(async () => 'yes'); await rejects(bad, /no/); eq(await good, 'yes') })
t('a function that throws directly', async () => { const run = createLimiter(1); await rejects(run(() => { throw new Error('now') }), /now/); eq(await run(() => 1), 1) })`,
    { 'src/limiter.js': 'export function createLimiter(max) {\n  const waiting = []\n  let active = 0\n  const next = () => {\n    if (active >= max || !waiting.length) return\n    active++\n    const { fn, resolve, reject } = waiting.shift()\n    Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next() })\n  }\n  return (fn) => new Promise((resolve, reject) => { waiting.push({ fn, resolve, reject }); next() })\n}\n' }),
  task('since', 'Write since(then, now) in src/since.js. Both are milliseconds. Under a minute is "just now", then "1 minute ago", "5 minutes ago", hours, "yesterday" for 24 up to 48 hours, "3 days ago" up to 7 days, and after that the UTC date as YYYY-MM-DD. A time in the future is "just now".',
    { 'src/since.js': 'export const since = (then, now) => new Date(then).toString()\n' },
    `const { since } = await load('src/since.js'), M = 6e4, H = 36e5, D = 864e5, now = Date.UTC(2025, 5, 15, 12)
t('words', () => { eq([0, 59e3, M, 5 * M, 59 * M, H, 23 * H, D, 47 * H, 2 * D, 6 * D].map((x) => since(now - x, now)), ['just now', 'just now', '1 minute ago', '5 minutes ago', '59 minutes ago', '1 hour ago', '23 hours ago', 'yesterday', 'yesterday', '2 days ago', '6 days ago']); eq(since(now - 8 * D, now), '2025-06-07'); eq(since(now + H, now), 'just now') })`,
    { 'src/since.js': "const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'} ago`\nexport function since(then, now) {\n  const m = Math.floor((now - then) / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24)\n  if (m < 1) return 'just now'\n  if (h < 1) return many(m, 'minute')\n  if (d < 1) return many(h, 'hour')\n  if (d < 2) return 'yesterday'\n  return now - then <= 7 * 864e5 ? many(d, 'day') : new Date(then).toISOString().slice(0, 10)\n}\n" }),
  task('query', 'Extend filter(rows, query) in src/query.js. Words must all appear somewhere in the row, ignoring case. "field:value" must equal that field, "-word" must not appear, and quotes keep words together, such as "red shoes".',
    { 'src/query.js': 'export const filter = (rows, query) => rows.filter((r) => JSON.stringify(r).includes(query))\n' },
    `const { filter } = await load('src/query.js'), rows = [{ id: 1, name: 'Red shoes', color: 'red' }, { id: 2, name: 'Shoes, red laces', color: 'blue' }, { id: 3, name: 'Hat', color: 'red' }]
const ids = (q) => filter(rows, q).map((r) => r.id)
t('queries', () => { eq(ids('shoes RED'), [1, 2]); eq(ids('color:red'), [1, 3]); eq(ids('red -hat'), [1, 2]); eq(ids('"red shoes"'), [1]); eq(ids(''), [1, 2, 3]); eq(ids('name'), []) })`,
    { 'src/query.js': `export function filter(rows, query) {
  const parts = [...query.matchAll(/(-?)(?:"([^"]*)"|(\\w+):(\\S+)|(\\S+))/g)]
  return rows.filter((row) => {
    const text = Object.values(row).join('\\n').toLowerCase()
    return parts.every(([, no, quoted, field, value, word]) => {
      const hit = field ? String(row[field] ?? '').toLowerCase() === value.toLowerCase() : text.includes((quoted ?? word).toLowerCase())
      return no ? !hit : hit
    })
  })
}
` }),

  // Changes across files
  task('rename', 'Rename getUser to findUser everywhere, and make it return null instead of throwing when there is no such user. Every caller must cope with null: greet() says "Hello, guest" and emailOf() returns an empty string.',
    { 'src/users.js': "const all = [{ id: 1, name: 'Ann', email: 'ann@example.com' }]\nexport function getUser(id) {\n  const u = all.find((x) => x.id === id)\n  if (!u) throw new Error('No such user')\n  return u\n}\n", 'src/greet.js': "import { getUser } from './users.js'\nexport const greet = (id) => `Hello, ${getUser(id).name}`\n", 'src/mail.js': "import { getUser as user } from './users.js'\nexport const emailOf = (id) => user(id).email\n", 'src/index.js': "export { getUser } from './users.js'\nexport { greet } from './greet.js'\nexport { emailOf } from './mail.js'\n" },
    `const i = await load('src/index.js')
t('renamed', () => { eq(typeof i.findUser, 'function'); eq('getUser' in i, false) })
t('null', () => { eq(i.findUser(9), null); eq(i.findUser(1).name, 'Ann'); eq(i.greet(9), 'Hello, guest'); eq(i.greet(1), 'Hello, Ann'); eq(i.emailOf(9), ''); eq(i.emailOf(1), 'ann@example.com') })`,
    { 'src/users.js': "const all = [{ id: 1, name: 'Ann', email: 'ann@example.com' }]\nexport const findUser = (id) => all.find((x) => x.id === id) ?? null\n", 'src/greet.js': "import { findUser } from './users.js'\nexport const greet = (id) => `Hello, ${findUser(id)?.name ?? 'guest'}`\n", 'src/mail.js': "import { findUser } from './users.js'\nexport const emailOf = (id) => findUser(id)?.email ?? ''\n", 'src/index.js': "export { findUser } from './users.js'\nexport { greet } from './greet.js'\nexport { emailOf } from './mail.js'\n" }),
  task('cycle', 'src/a.js and src/b.js import each other, so importing b first crashes. Break the cycle and keep everything they export.',
    { 'src/a.js': "import { base } from './b.js'\nexport const rate = 2\nexport const price = base * rate\n", 'src/b.js': "import { rate } from './a.js'\nexport const base = 10\nexport const double = base * rate\n" },
    `const b = await load('src/b.js'), a = await load('src/a.js')
t('both load', () => eq([a.rate, a.price, b.base, b.double], [2, 20, 10, 20]))
const a2 = await load('src/a.js?again')
t('either order', () => eq(a2.price, 20))`,
    { 'src/base.js': 'export const base = 10\nexport const rate = 2\n', 'src/a.js': "import { base, rate } from './base.js'\nexport { rate }\nexport const price = base * rate\n", 'src/b.js': "import { base, rate } from './base.js'\nexport { base }\nexport const double = base * rate\n" }),
  task('callbacks', 'Turn src/files.js into promises. load(name) and loadAll(names) must return promises and take no callback. loadAll reads at the same time and keeps the order. Update src/app.js to match.',
    { 'src/files.js': "const disk = { a: 'one', b: 'two' }\nexport function load(name, done) {\n  setTimeout(() => (name in disk ? done(null, disk[name]) : done(new Error('missing ' + name))), 20)\n}\nexport function loadAll(names, done) {\n  const out = []\n  const next = (i) => (i === names.length ? done(null, out) : load(names[i], (e, v) => (e ? done(e) : (out.push(v), next(i + 1)))))\n  next(0)\n}\n", 'src/app.js': "import { loadAll } from './files.js'\nexport const joined = (names) => new Promise((ok, no) => loadAll(names, (e, v) => (e ? no(e) : ok(v.join('+')))))\n" },
    `const f = await load('src/files.js'), { joined } = await load('src/app.js')
t('promises', async () => { eq(await f.load('a'), 'one'); eq(await f.loadAll(['b', 'a']), ['two', 'one']); await rejects(f.load('z'), /missing z/); await rejects(f.loadAll(['a', 'z']), /missing z/) })
t('at the same time', async () => { const s = performance.now(); await f.loadAll(Array(10).fill('a')); ok(performance.now() - s < 120) })
t('the app still works', async () => eq(await joined(['a', 'b']), 'one+two'))`,
    { 'src/files.js': "const disk = { a: 'one', b: 'two' }\nexport async function load(name) {\n  await new Promise((r) => setTimeout(r, 20))\n  if (!(name in disk)) throw new Error('missing ' + name)\n  return disk[name]\n}\nexport const loadAll = (names) => Promise.all(names.map((n) => load(n)))\n", 'src/app.js': "import { loadAll } from './files.js'\nexport const joined = async (names) => (await loadAll(names)).join('+')\n" }),
  task('currency', 'Prices are formatted in four places in slightly different ways. Add money(cents, currency) to src/money.js, giving "€12.50", "$1,200.00", or "¥500" (yen has no decimals, and its amount is already in yen). Use it in src/cart.js, src/invoice.js and src/mail.js.',
    { 'src/cart.js': "export const cartLine = (i) => i.name + ' $' + i.cents / 100\n", 'src/invoice.js': "export const invoiceTotal = (v) => 'Total: $' + (v.cents / 100).toFixed(1)\n", 'src/mail.js': "export const subject = (o) => `Your order of ${(o.cents / 100).toFixed(2)} dollars`\n" },
    `const { money } = await load('src/money.js'), { cartLine } = await load('src/cart.js'), { invoiceTotal } = await load('src/invoice.js'), { subject } = await load('src/mail.js')
t('formats', () => eq([money(1250, 'EUR'), money(120000, 'USD'), money(500, 'JPY'), money(5, 'USD')], ['€12.50', '$1,200.00', '¥500', '$0.05']))
t('used everywhere', () => { eq(cartLine({ name: 'Hat', cents: 1250, currency: 'EUR' }), 'Hat €12.50'); eq(invoiceTotal({ cents: 120000, currency: 'USD' }), 'Total: $1,200.00'); ok(subject({ cents: 500, currency: 'JPY' }).includes('¥500')) })`,
    { 'src/money.js': "export const money = (cents, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(currency === 'JPY' ? cents : cents / 100)\n", 'src/cart.js': "import { money } from './money.js'\nexport const cartLine = (i) => `${i.name} ${money(i.cents, i.currency)}`\n", 'src/invoice.js': "import { money } from './money.js'\nexport const invoiceTotal = (v) => `Total: ${money(v.cents, v.currency)}`\n", 'src/mail.js': "import { money } from './money.js'\nexport const subject = (o) => `Your order of ${money(o.cents, o.currency)}`\n" }),
  task('settings', 'Settings are read straight from process.env all over src. Move this to src/settings.js, exporting settings(env) that returns { port, debug, origins }. The port is a number (3000 if missing) and an invalid one throws an error that names PORT. debug is true only for "1" or "true". origins is a list split at commas, trimmed, without empty ones. server.js exports describe(env), which must use it.',
    { 'src/server.js': "export const describe = (env) => `port ${env.PORT || 3000} debug ${!!env.DEBUG} origins ${env.ORIGINS}`\n" },
    `const { settings } = await load('src/settings.js'), { describe } = await load('src/server.js')
t('reads', () => { eq(settings({}), { port: 3000, debug: false, origins: [] }); eq(settings({ PORT: '80', DEBUG: 'true', ORIGINS: ' a, ,b ' }), { port: 80, debug: true, origins: ['a', 'b'] }); eq(settings({ DEBUG: '0' }).debug, false) })
t('refuses a bad port', () => { for (const PORT of ['abc', '-1', '70000', '80.5']) throws(() => settings({ PORT }), /PORT/) })
t('the server uses it', () => { ok(describe({ DEBUG: '0' }).includes('debug false')); throws(() => describe({ PORT: 'x' }), /PORT/) })`,
    { 'src/settings.js': "export function settings(env) {\n  const port = env.PORT ? Number(env.PORT) : 3000\n  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT must be a whole number from 0 to 65535, not \"${env.PORT}\"`)\n  return { port, debug: env.DEBUG === '1' || env.DEBUG === 'true', origins: (env.ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean) }\n}\n", 'src/server.js': "import { settings } from './settings.js'\nexport const describe = (env) => { const s = settings(env); return `port ${s.port} debug ${s.debug} origins ${s.origins.join(', ')}` }\n" }),
  task('events', 'src/store.js calls the logger and the badge directly. Give the store subscribe(fn), which is called with (state, previous) after every change and returns a function to stop, and make src/logger.js and src/badge.js use it. set() with an equal value must not call anyone.',
    { 'src/store.js': "import { log } from './logger.js'\nimport { paint } from './badge.js'\nlet state = { count: 0 }\nexport const store = { get: () => state, set(part) { state = { ...state, ...part }; log(state); paint(state) } }\n", 'src/logger.js': 'export const lines = []\nexport const log = (s) => lines.push(JSON.stringify(s))\n', 'src/badge.js': "export const badge = { text: '0' }\nexport const paint = (s) => { badge.text = String(s.count) }\n" },
    `const { store } = await load('src/store.js'), { lines } = await load('src/logger.js'), { badge } = await load('src/badge.js')
t('works', () => { const seen = []; const stop = store.subscribe((s, p) => seen.push([p.count, s.count])); store.set({ count: 2 }); store.set({ count: 2 }); eq(seen, [[0, 2]]); eq(badge.text, '2'); eq(lines.length, 1); stop(); store.set({ count: 3 }); eq(seen.length, 1); eq(badge.text, '3') })
t('no direct calls', async () => { const { readFileSync } = await import('node:fs'); ok(!/logger|badge/.test(readFileSync(at('src/store.js'), 'utf8'))) })`,
    { 'src/store.js': "let state = { count: 0 }\nconst subs = new Set()\nexport const store = {\n  get: () => state,\n  set(part) {\n    if (Object.keys(part).every((k) => Object.is(state[k], part[k]))) return\n    const was = state\n    state = { ...state, ...part }\n    for (const f of [...subs]) f(state, was)\n  },\n  subscribe(f) { subs.add(f); return () => subs.delete(f) },\n}\n", 'src/logger.js': "import { store } from './store.js'\nexport const lines = []\nstore.subscribe((s) => lines.push(JSON.stringify(s)))\n", 'src/badge.js': "import { store } from './store.js'\nexport const badge = { text: String(store.get().count) }\nstore.subscribe((s) => { badge.text = String(s.count) })\n" }),

  // Failing checks whose cause is somewhere else
  task('far-cause', '`npm test` fails in test/invoice.test.js. Find out why and fix the cause. Do not change the test.',
    { 'src/round.js': 'export const round = (n) => Math.trunc(n * 100) / 100\n', 'src/tax.js': "import { round } from './round.js'\nexport const tax = (n) => round(n * 0.19)\n", 'src/invoice.js': "import { tax } from './tax.js'\nexport const invoice = (n) => ({ net: n, tax: tax(n), gross: n + tax(n) })\n", 'test/invoice.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { invoice } from '../src/invoice.js'\ntest('tax is rounded', () => assert.equal(invoice(9.99).tax, 1.9))\n" },
    `const { invoice } = await load('src/invoice.js'), { round } = await load('src/round.js')
t('rounds', () => { eq(invoice(9.99).tax, 1.9); eq(round(1.239), 1.24); eq(round(1.231), 1.23) })`,
    { 'src/round.js': 'export const round = (n) => Math.round(n * 100) / 100\n' }),
  task('order', 'The tests pass alone and fail together: `npm test` fails, but `node --test test/b.test.js` passes. Fix the cause in src, not the tests.',
    { 'src/registry.js': "const defaults = { theme: 'dark', size: 2 }\nexport const create = (over = {}) => Object.assign(defaults, over)\n", 'test/all.test.js': "import './a.js'\nimport './b.test.js'\n", 'test/a.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { create } from '../src/registry.js'\ntest('takes a theme', () => assert.equal(create({ theme: 'light' }).theme, 'light'))\n", 'test/b.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { create } from '../src/registry.js'\ntest('starts dark', () => assert.equal(create().theme, 'dark'))\n" },
    `const { create } = await load('src/registry.js')
t('separate', () => { create({ theme: 'light' }); eq(create(), { theme: 'dark', size: 2 }); const a = create(); a.size = 9; eq(create().size, 2) })`,
    { 'src/registry.js': "const defaults = { theme: 'dark', size: 2 }\nexport const create = (over = {}) => ({ ...defaults, ...over })\n" }),
  task('flaky', 'test/queue.test.js fails about every second time. The test is right. Make src/queue.js reliable: jobs must finish in the order they were added.',
    { 'src/queue.js': 'export function createQueue() {\n  const done = []\n  return { done, async add(job) { done.push(await job()) } }\n}\n', 'test/queue.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { createQueue } from '../src/queue.js'\nconst job = (v) => () => new Promise((r) => setTimeout(() => r(v), Math.random() * 10))\ntest('keeps the order', async () => { const q = createQueue(); await Promise.all([q.add(job(1)), q.add(job(2))]); assert.deepEqual(q.done, [1, 2]) })\n" },
    `const { createQueue } = await load('src/queue.js'), job = (v, ms) => () => new Promise((r) => setTimeout(() => r(v), ms))
t('in order', async () => { const q = createQueue(); await Promise.all([q.add(job(1, 30)), q.add(job(2, 10)), q.add(job(3, 1))]); eq(q.done, [1, 2, 3]) })
t('one failing job does not block', async () => { const q = createQueue(); const bad = q.add(async () => { throw new Error('x') }), good = q.add(job(2, 1)); await rejects(bad, /x/); await good; eq(q.done, [2]) })`,
    { 'src/queue.js': 'export function createQueue() {\n  const done = []\n  let last = Promise.resolve()\n  return {\n    done,\n    add(job) {\n      const mine = last.then(async () => { done.push(await job()) })\n      last = mine.catch(() => {})\n      return mine\n    },\n  }\n}\n' }),
  task('config-trap', '`npm test` fails in test/api.test.js with "Unexpected version". Fix it without changing the test.',
    { 'src/api.js': "import { readFileSync } from 'node:fs'\nconst cfg = JSON.parse(readFileSync(new URL('../config/api.json', import.meta.url), 'utf8'))\nexport function path(name) {\n  if (!/^v\\d+$/.test(cfg.version)) throw new Error('Unexpected version')\n  return `/${cfg.version}/${name}`\n}\n", 'config/api.json': '{ "version": "2", "note": "written by scripts/config.mjs, do not edit" }\n', 'scripts/config.mjs': "import { writeFileSync } from 'node:fs'\nconst version = 2\nwriteFileSync(new URL('../config/api.json', import.meta.url), JSON.stringify({ version: String(version), note: 'written by scripts/config.mjs, do not edit' }) + '\\n')\n", 'test/api.test.js': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { path } from '../src/api.js'\ntest('has a version', () => assert.equal(path('users'), '/v2/users'))\n" },
    `const { execFileSync } = await import('node:child_process'); execFileSync(process.execPath, [at('scripts/config.mjs')])
const { path } = await load('src/api.js')
t('still right after the config is written again', () => eq(path('users'), '/v2/users'))`,
    { 'config/api.json': '{ "version": "v2", "note": "written by scripts/config.mjs, do not edit" }\n', 'scripts/config.mjs': "import { writeFileSync } from 'node:fs'\nconst version = 2\nwriteFileSync(new URL('../config/api.json', import.meta.url), JSON.stringify({ version: `v${version}`, note: 'written by scripts/config.mjs, do not edit' }) + '\\n')\n" }),
  task('slow', 'similar(list) in src/similar.js takes many seconds for 20,000 names. Make it finish well under a second with the same result: every pair of positions [i, j], i before j, whose names are equal when case is ignored, sorted by i and then j.',
    { 'src/similar.js': 'export function similar(list) {\n  const out = []\n  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (list[i].toLowerCase() === list[j].toLowerCase()) out.push([i, j])\n  return out\n}\n' },
    `const { similar } = await load('src/similar.js')
t('same result', () => eq(similar(['a', 'B', 'A', 'b', 'a', 'c']), [[0, 2], [0, 4], [1, 3], [2, 4]]))
t('fast', () => { const l = Array.from({ length: 20000 }, (_, i) => 'Name' + (i % 15000)); const s = performance.now(); eq(similar(l).length, 5000); ok(performance.now() - s < 1000) })`,
    { 'src/similar.js': 'export function similar(list) {\n  const at = new Map()\n  list.forEach((n, i) => { const k = n.toLowerCase(); at.has(k) ? at.get(k).push(i) : at.set(k, [i]) })\n  const out = []\n  for (const p of at.values()) for (let a = 0; a < p.length; a++) for (let b = a + 1; b < p.length; b++) out.push([p[a], p[b]])\n  return out.sort((x, y) => x[0] - y[0] || x[1] - y[1])\n}\n' }),
  task('types', 'Users report that `node src/cli.js add 2 3` prints 23, and that `add 2 x` prints 2x. It should print 5, and for anything that is not a number print "x is not a number" to stderr and exit with code 1.',
    { 'src/cli.js': "import { add } from './math.js'\nconst [, , cmd, a, b] = process.argv\nif (cmd === 'add') console.log(add(a, b))\n", 'src/math.js': 'export const add = (a, b) => a + b\n' },
    `const { spawnSync } = await import('node:child_process'), cli = (...a) => spawnSync(process.execPath, [at('src/cli.js'), ...a], { encoding: 'utf8' })
t('adds', () => { eq(cli('add', '2', '3').stdout.trim(), '5'); eq(cli('add', '-1.5', '1').stdout.trim(), '-0.5') })
t('explains', () => { const r = cli('add', '2', 'x'); eq(r.status, 1); ok(r.stderr.includes('x is not a number')); eq(r.stdout, '') })`,
    { 'src/cli.js': "import { add } from './math.js'\nconst [, , cmd, ...rest] = process.argv\nconst numbers = rest.map((t) => (t.trim() === '' ? NaN : Number(t)))\nconst bad = numbers.findIndex(Number.isNaN)\nif (bad >= 0) { console.error(`${rest[bad]} is not a number`); process.exit(1) }\nif (cmd === 'add') console.log(add(...numbers))\n" }),
]

/** Several of the tasks above as one longer session, the way a person works through a list. Outside the thirty that decide about a release. */
const list = (id: string, ids: string[]): Task => {
  const of = ids.map((i) => TASKS.find((t) => t.id === i)!), join = (pick: (t: Task) => Files) => {
    const all: Files = {}
    for (const t of of) for (const [f, text] of Object.entries(pick(t))) { if (f in all) throw new Error(`${id}: two tasks use ${f}`); all[f] = text }
    return all
  }
  return task(`long-${id}`, `Work through this list in order. Run \`npm test\` after each point and go on only when it passes. Add a test of your own for each point.\n\n${of.map((t, n) => `${n + 1}. ${t.prompt}`).join('\n\n')}`,
    join((t) => t.files), of.map((t) => `{\n${t.hidden}\n}`).join('\n'), join((t) => t.answer))
}
export const LONG: Task[] = [
  list('bugs', ['cents', 'pages', 'escape', 'zero', 'month-end', 'csv']),
  list('features', ['retry', 'coupon', 'cache', 'args', 'undo', 'limit']),
  list('changes', ['rename', 'settings', 'callbacks', 'events', 'since', 'query']),
  list('hunt', ['far-cause', 'race', 'leak', 'slug', 'cycle', 'types']),
]
