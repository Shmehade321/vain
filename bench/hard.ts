import type { Task } from './tasks.ts'

/**
 * Four harder tasks. Each asks for many rules that touch each other, and the tests in the folder cover only the plain
 * case, so a wrong answer can look finished. Every hidden check follows from a sentence in the request.
 * Like the long ones, they are outside the thirty that decide about a release.
 */
const visible = (name: string, body: string) => ({ [`test/${name}.test.js`]: `import test from 'node:test'\nimport assert from 'node:assert/strict'\n${body}` })

const stock: Task = {
  id: 'hard-stock',
  prompt: `Our stock numbers are wrong as soon as events arrive late or twice. Replace stock() in src/stock.js with \`replay(events, now)\`, which works out the state from the whole list of events. It returns \`{ onHand, available, rejected, dropped }\`. The list it is given must not be changed.

Order and repeats
- Events can be in any order. Apply them by \`at\` (milliseconds), and by \`id\` in plain string order when \`at\` is equal.
- The same \`id\` can arrive more than once. It counts once.
- Ignore events later than \`now\`.

Events
- \`{ type: 'receive', sku, qty }\` adds to what is on hand.
- \`{ type: 'reserve', sku, qty, order, ttl }\` sets goods aside for an order. It needs enough available goods, which is what is on hand minus all active reservations. An order has at most one reservation per sku: a second one replaces the first, and the goods of the first count as available for it. If the second is rejected, the first stays exactly as it was.
- \`ttl\` is optional. A reservation with a ttl is gone from \`at + ttl\` on, including that very millisecond. This also matters for events that are applied later, and for the state at \`now\`.
- \`{ type: 'ship', order }\` takes all active reservations of the order out of the stock on hand and ends them. It is rejected when the order has none.
- \`{ type: 'cancel', order }\` ends the order's reservations. It is never rejected.
- \`{ type: 'count', sku, qty }\` sets what is on hand to what someone counted. If that is less than what is reserved, drop the newest reservations of that sku, one whole reservation at a time, until the rest fits. Newest means applied last, and a replacement is as new as the event that made it.

Result
- \`onHand\` and \`available\` are objects from sku to number, with every sku that an event up to \`now\` names, also in a rejected one.
- \`rejected\` lists the ids of rejected events and \`dropped\` lists \`{ order, sku }\`, both in the order they happened.

src/cart.js and src/report.js use the old function. Move them over: goods set aside for someone else cannot be bought, and the report is about what can still be sold. Both take \`now\` as their last argument. Delete stock(). Extend the tests.`,
  files: {
    'src/stock.js': "/** Goods on hand per sku. */\nexport function stock(events) {\n  const out = {}\n  for (const e of events) {\n    if (e.type === 'receive') out[e.sku] = (out[e.sku] ?? 0) + e.qty\n    if (e.type === 'ship') out[e.sku] -= e.qty\n  }\n  return out\n}\n",
    'src/cart.js': "import { stock } from './stock.js'\n\n/** Whether this many can be bought. */\nexport const canBuy = (events, sku, qty) => (stock(events)[sku] ?? 0) >= qty\n",
    'src/report.js': "import { stock } from './stock.js'\n\n/** The skus with fewer than `limit` left, sorted by name. */\nexport const low = (events, limit) => Object.entries(stock(events)).filter(([, n]) => n < limit).map(([sku]) => sku).sort()\n",
    ...visible('stock', "import { canBuy } from '../src/cart.js'\nimport { low } from '../src/report.js'\nconst events = [{ id: 'a', at: 1, type: 'receive', sku: 'cup', qty: 5 }]\ntest('received goods can be bought', () => { assert.equal(canBuy(events, 'cup', 5, 10), true); assert.equal(canBuy(events, 'cup', 6, 10), false) })\ntest('unknown goods cannot', () => assert.equal(canBuy(events, 'pan', 1, 10), false))\n"),
  },
  hidden: `const m = await load('src/stock.js'), { replay } = m, { canBuy } = await load('src/cart.js'), { low } = await load('src/report.js')
let n = 0
const ev = (at, type, more, id = 'e' + String(++n).padStart(3, '0')) => ({ id, at, type, ...more })
const got = (at, sku, qty, id) => ev(at, 'receive', { sku, qty }, id), res = (at, order, sku, qty, ttl, id) => ev(at, 'reserve', { order, sku, qty, ...(ttl === undefined ? {} : { ttl }) }, id)
t('any order, once each, input untouched', () => { const l = [res(5, 'o', 'a', 2), got(1, 'a', 3, 'x'), got(1, 'a', 3, 'x')], was = JSON.stringify(l); eq(replay(l, 9), { onHand: { a: 3 }, available: { a: 1 }, rejected: [], dropped: [] }); eq(JSON.stringify(l), was) })
t('equal times go by id', () => { eq(replay([res(1, 'o', 'a', 1, undefined, 'a10'), got(1, 'a', 1, 'a9')], 2).rejected, ['a10']); eq(replay([res(1, 'o', 'a', 1, undefined, 'b'), got(1, 'a', 1, 'a')], 2).rejected, []) })
t('later events are ignored, one at now is not', () => eq(replay([got(1, 'a', 1), got(5, 'a', 1), got(6, 'b', 1)], 5), { onHand: { a: 2 }, available: { a: 2 }, rejected: [], dropped: [] }))
t('a replacement may use the goods of the first', () => eq(replay([got(1, 'a', 5), res(2, 'o', 'a', 4), res(3, 'o', 'a', 5)], 9).available, { a: 0 }))
t('a rejected replacement leaves the first and its end', () => { const l = [got(1, 'a', 5), res(2, 'o', 'a', 4, 10), res(3, 'o', 'a', 6, 100, 'bad')]; eq(replay(l, 11), { onHand: { a: 5 }, available: { a: 1 }, rejected: ['bad'], dropped: [] }); eq(replay(l, 12).available, { a: 5 }) })
t('a replacement brings its own end', () => { const l = [got(1, 'a', 5), res(2, 'o', 'a', 4, 10), res(3, 'o', 'a', 3)]; eq(replay(l, 99).available, { a: 2 }) })
t('ends at the very millisecond, also for later events', () => { const l = [got(1, 'a', 1), res(2, 'o', 'a', 1, 3), res(5, 'p', 'a', 1, undefined, 'p')]; eq(replay(l, 4).available, { a: 0 }); eq(replay(l, 5).rejected, []); eq(replay([got(1, 'a', 1), res(2, 'o', 'a', 1, 3), res(4, 'p', 'a', 1, undefined, 'p')], 9).rejected, ['p']) })
t('a ttl of 0 is gone at once', () => eq(replay([got(1, 'a', 1), res(2, 'o', 'a', 1, 0)], 2).available, { a: 1 }))
t('ships all skus of an order', () => eq(replay([got(1, 'a', 3), got(1, 'b', 3), res(2, 'o', 'a', 1), res(2, 'o', 'b', 2), res(2, 'p', 'a', 1), ev(3, 'ship', { order: 'o' })], 9), { onHand: { a: 2, b: 1 }, available: { a: 1, b: 1 }, rejected: [], dropped: [] }))
t('shipping nothing is rejected, also after the end or a second time', () => { eq(replay([got(1, 'a', 3), res(2, 'o', 'a', 1, 2), ev(4, 'ship', { order: 'o' }, 's')], 9), { onHand: { a: 3 }, available: { a: 3 }, rejected: ['s'], dropped: [] }); eq(replay([got(1, 'a', 3), res(2, 'o', 'a', 1), ev(4, 'ship', { order: 'o' }), ev(5, 'ship', { order: 'o' }, 's2')], 9).rejected, ['s2']) })
t('cancel', () => eq(replay([got(1, 'a', 3), res(2, 'o', 'a', 1), ev(3, 'cancel', { order: 'o' }), ev(4, 'cancel', { order: 'zz' })], 9), { onHand: { a: 3 }, available: { a: 3 }, rejected: [], dropped: [] }))
t('a count drops the newest, whole', () => { const l = [got(1, 'a', 9), res(2, 'x', 'a', 3), res(3, 'y', 'a', 3), res(4, 'z', 'a', 1), ev(5, 'count', { sku: 'a', qty: 4 })]; eq(replay(l, 9), { onHand: { a: 4 }, available: { a: 1 }, rejected: [], dropped: [{ order: 'z', sku: 'a' }, { order: 'y', sku: 'a' }] }) })
t('a replaced one is new, and ended ones do not count', () => { eq(replay([got(1, 'a', 9), res(2, 'x', 'a', 3), res(3, 'y', 'a', 3), res(4, 'x', 'a', 2), ev(5, 'count', { sku: 'a', qty: 3 })], 9).dropped, [{ order: 'x', sku: 'a' }]); eq(replay([got(1, 'a', 9), res(2, 'x', 'a', 3), res(3, 'y', 'a', 3, 1), ev(5, 'count', { sku: 'a', qty: 3 })], 9).dropped, []) })
t('names every sku', () => eq(replay([res(1, 'o', 'q', 1, undefined, 'r'), ev(2, 'count', { sku: 'c', qty: 0 })], 9), { onHand: { q: 0, c: 0 }, available: { q: 0, c: 0 }, rejected: ['r'], dropped: [] }))
t('a rejected id that comes again is listed once', () => { const r = res(1, 'o', 'q', 1, undefined, 'r'); eq(replay([r, { ...r }], 9).rejected, ['r']) })
t('cart and report', () => { const l = [got(1, 'a', 5), got(1, 'b', 9), res(2, 'o', 'a', 4, 5)]; eq(canBuy(l, 'a', 2, 3), false); eq(canBuy(l, 'a', 2, 7), true); eq(canBuy(l, 'zz', 1, 3), false); eq(low(l, 2, 3), ['a']); eq(low(l, 2, 7), []); eq(m.stock, undefined) })`,
  answer: {
    'src/stock.js': `/** Works out the stock at \`now\` from all events, in whatever order they arrived. */
export function replay(events, now) {
  const seen = new Set(), onHand = new Map(), rejected = [], dropped = []
  // Newest last. A replacement is taken out and added again.
  let held = []
  const todo = events.filter((e) => e.at <= now).sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const expire = (at) => { held = held.filter((h) => at < h.end) }
  const set = (sku, qty) => onHand.set(sku, qty), has = (sku) => onHand.get(sku) ?? 0
  const reserved = (sku) => held.reduce((n, h) => n + (h.sku === sku ? h.qty : 0), 0)
  for (const e of todo) {
    if (seen.has(e.id)) continue
    seen.add(e.id)
    expire(e.at)
    if (e.sku !== undefined) set(e.sku, has(e.sku))
    if (e.type === 'receive') set(e.sku, has(e.sku) + e.qty)
    if (e.type === 'reserve') {
      const old = held.find((h) => h.order === e.order && h.sku === e.sku)
      if (has(e.sku) - reserved(e.sku) + (old?.qty ?? 0) < e.qty) { rejected.push(e.id); continue }
      held = held.filter((h) => h !== old)
      held.push({ order: e.order, sku: e.sku, qty: e.qty, end: e.ttl === undefined ? Infinity : e.at + e.ttl })
    }
    if (e.type === 'ship') {
      const mine = held.filter((h) => h.order === e.order)
      if (!mine.length) rejected.push(e.id)
      for (const h of mine) set(h.sku, has(h.sku) - h.qty)
      held = held.filter((h) => h.order !== e.order)
    }
    if (e.type === 'cancel') held = held.filter((h) => h.order !== e.order)
    if (e.type === 'count') {
      set(e.sku, e.qty)
      while (reserved(e.sku) > e.qty) {
        const last = held.findLast((h) => h.sku === e.sku)
        held = held.filter((h) => h !== last)
        dropped.push({ order: last.order, sku: last.sku })
      }
    }
  }
  expire(now)
  return { onHand: Object.fromEntries(onHand), available: Object.fromEntries([...onHand].map(([sku, n]) => [sku, n - reserved(sku)])), rejected, dropped }
}
`,
    'src/cart.js': "import { replay } from './stock.js'\n\n/** Whether this many can be bought. */\nexport const canBuy = (events, sku, qty, now) => (replay(events, now).available[sku] ?? 0) >= qty\n",
    'src/report.js': "import { replay } from './stock.js'\n\n/** The skus with fewer than `limit` left to sell, sorted by name. */\nexport const low = (events, limit, now) => Object.entries(replay(events, now).available).filter(([, n]) => n < limit).map(([sku]) => sku).sort()\n",
  },
}

const calendar: Task = {
  id: 'hard-calendar',
  prompt: `src/repeat.js only repeats a meeting every 24 hours. Write \`occurrences(rule, from, to)\` there properly. It returns the start times from \`from\` (included) to \`to\` (not included), as UTC strings like \`2025-03-30T07:00:00.000Z\`, sorted. \`from\` and \`to\` are such strings too. Use no packages.

A rule
- \`start\`: the first meeting in local time, such as \`2025-01-31T09:00\`. \`zone\`: a time zone name, such as \`Europe/Berlin\`. Meetings keep their local time when the clocks change.
- \`every\`: \`day\`, \`week\` or \`month\`. \`interval\`: every how many of them, 1 when missing.
- \`days\`: only with \`week\`, a list of weekdays from 1 (Monday) to 7 (Sunday), in any order. Without it, the weekday of \`start\`. Weeks begin on Monday, and \`interval\` counts calendar weeks from the week of \`start\`. Nothing happens before \`start\`. If \`start\` is not on one of the days, it is not a meeting.
- A month that does not have the day of \`start\` has no meeting.
- \`until\`: the last local date on which a meeting can be, included, such as \`2025-06-30\`. \`count\`: how many meetings there are in all. Either, both or neither can be there.
- \`skip\`: a list of local dates without a meeting. \`moved\`: an object from the local date of a meeting to its new local time, such as \`{ "2025-03-10": "2025-03-12T14:00" }\`. Skipped and moved meetings still count towards \`count\`. \`until\` is about the original date. A date that is in both is skipped. Dates on which the rule has no meeting do nothing.
- A moved meeting belongs where it takes place now: it can move into the asked range or out of it, from any distance.

Clock changes
- A local time that does not exist, because the clocks jump over it, is moved later by the length of the jump: 02:30 becomes 03:30 when 02:00 jumps to 03:00.
- A local time that happens twice means the first one.

src/reminders.js uses the function and must keep working for all of this: it lists the times one reminder is sent, \`minutes\` before each meeting, within the same range. The range is about when the reminder is sent, not about the meeting. Extend the tests.`,
  files: {
    'src/repeat.js': "const DAY = 86_400_000\n/** Start times of a meeting that repeats every day. */\nexport function occurrences(rule, from, to) {\n  const out = []\n  for (let t = Date.parse(rule.start + 'Z'); t < Date.parse(to); t += DAY) if (t >= Date.parse(from)) out.push(new Date(t).toISOString())\n  return out\n}\n",
    'src/reminders.js': "import { occurrences } from './repeat.js'\n\n/** When to send the reminders. */\nexport const reminders = (rule, minutes, from, to) => occurrences(rule, from, to).map((t) => new Date(Date.parse(t) - minutes * 60_000).toISOString())\n",
    ...visible('repeat', "import { occurrences } from '../src/repeat.js'\ntest('every day', () => assert.deepEqual(occurrences({ start: '2025-01-01T09:00', zone: 'UTC', every: 'day' }, '2025-01-02T00:00:00.000Z', '2025-01-04T00:00:00.000Z'), ['2025-01-02T09:00:00.000Z', '2025-01-03T09:00:00.000Z']))\n"),
  },
  hidden: `const { occurrences } = await load('src/repeat.js'), { reminders } = await load('src/reminders.js')
const z = (s) => s + (s.length === 10 ? 'T00:00' : '') + ':00.000Z', run = (rule, from, to) => occurrences({ zone: 'UTC', every: 'day', ...rule }, z(from), z(to)).map((t) => t.slice(0, 16)), dates = (...a) => run(...a).map((t) => t.slice(0, 10))
t('keeps local time over both changes', () => { eq(run({ start: '2025-03-29T09:00', zone: 'Europe/Berlin' }, '2025-03-29', '2025-04-01'), ['2025-03-29T08:00', '2025-03-30T07:00', '2025-03-31T07:00']); eq(run({ start: '2025-10-25T09:00', zone: 'Europe/Berlin' }, '2025-10-25', '2025-10-28'), ['2025-10-25T07:00', '2025-10-26T08:00', '2025-10-27T08:00']) })
t('range ends', () => eq(run({ start: '2025-01-01T09:00' }, '2025-01-02T09:00', '2025-01-04T09:00'), ['2025-01-02T09:00', '2025-01-03T09:00']))
t('full strings', () => eq(occurrences({ start: '2025-01-01T09:00', zone: 'UTC', every: 'day', count: 1 }, z('2025-01-01'), z('2026-01-01')), ['2025-01-01T09:00:00.000Z']))
t('steps of days', () => eq(dates({ start: '2025-01-01T09:00', interval: 3 }, '2025-01-02', '2025-01-11'), ['2025-01-04', '2025-01-07', '2025-01-10']))
t('weeks', () => { eq(dates({ start: '2025-01-01T09:00', every: 'week' }, '2025-01-01', '2025-01-20'), ['2025-01-01', '2025-01-08', '2025-01-15']); eq(dates({ start: '2025-01-01T09:00', every: 'week', interval: 2, days: [5, 1, 3] }, '2024-12-01', '2025-01-31'), ['2025-01-01', '2025-01-03', '2025-01-13', '2025-01-15', '2025-01-17', '2025-01-27', '2025-01-29']) })
t('sunday ends its week', () => eq(dates({ start: '2025-01-05T09:00', every: 'week', interval: 2, days: [7, 1] }, '2025-01-01', '2025-02-01'), ['2025-01-05', '2025-01-13', '2025-01-19', '2025-01-27']))
t('a start on another day is no meeting and uses no count', () => eq(dates({ start: '2025-01-01T09:00', every: 'week', days: [5], count: 2 }, '2025-01-01', '2025-03-01'), ['2025-01-03', '2025-01-10']))
t('months without the day', () => { eq(dates({ start: '2025-01-31T09:00', every: 'month', count: 4 }, '2025-01-01', '2026-01-01'), ['2025-01-31', '2025-03-31', '2025-05-31', '2025-07-31']); eq(dates({ start: '2024-02-29T09:00', every: 'month', interval: 12 }, '2024-03-01', '2033-01-01'), ['2028-02-29', '2032-02-29']) })
t('until is included, and local', () => { eq(dates({ start: '2025-01-01T09:00', until: '2025-01-03' }, '2025-01-01', '2025-02-01'), ['2025-01-01', '2025-01-02', '2025-01-03']); eq(run({ start: '2025-01-01T22:00', zone: 'America/New_York', until: '2025-01-02' }, '2025-01-01', '2025-02-01'), ['2025-01-02T03:00', '2025-01-03T03:00']) })
t('count starts at the start, not at the range', () => eq(dates({ start: '2025-01-01T09:00', count: 5 }, '2025-01-04', '2025-02-01'), ['2025-01-04', '2025-01-05']))
t('count and until, whichever is first', () => { eq(dates({ start: '2025-01-01T09:00', count: 2, until: '2025-01-09' }, '2025-01-01', '2025-02-01').length, 2); eq(dates({ start: '2025-01-01T09:00', count: 9, until: '2025-01-03' }, '2025-01-01', '2025-02-01').length, 3) })
t('skipped and moved use up the count', () => eq(run({ start: '2025-01-01T09:00', count: 4, skip: ['2025-01-02'], moved: { '2025-01-03': '2025-01-03T15:00' } }, '2025-01-01', '2025-02-01'), ['2025-01-01T09:00', '2025-01-03T15:00', '2025-01-04T09:00']))
t('moved in from far after, out, and sorted', () => { eq(run({ start: '2025-01-01T09:00', moved: { '2025-09-01': '2025-01-02T08:00', '2025-01-01': '2025-05-01T09:00' } }, '2025-01-01', '2025-01-04'), ['2025-01-02T08:00', '2025-01-02T09:00', '2025-01-03T09:00']); eq(run({ start: '2025-01-01T09:00', until: '2025-01-05', moved: { '2025-01-02': '2025-03-01T10:00' } }, '2025-02-01', '2025-04-01'), ['2025-03-01T10:00']) })
t('skip wins, and dates without a meeting do nothing', () => { eq(run({ start: '2025-01-01T09:00', count: 2, skip: ['2025-01-02'], moved: { '2025-01-02': '2025-01-05T09:00' } }, '2025-01-01', '2025-02-01'), ['2025-01-01T09:00']); eq(run({ start: '2025-01-01T09:00', interval: 2, count: 2, skip: ['2025-01-02'], moved: { '2025-01-04': '2025-01-09T09:00', '2025-01-20': '2025-01-09T09:00' } }, '2025-01-01', '2025-02-01'), ['2025-01-01T09:00', '2025-01-03T09:00']) })
t('a moved time follows its own clock', () => eq(run({ start: '2025-03-28T09:00', zone: 'Europe/Berlin', count: 1, moved: { '2025-03-28': '2025-03-31T09:00' } }, '2025-03-01', '2025-05-01'), ['2025-03-31T07:00']))
t('times that do not exist move later', () => { eq(run({ start: '2025-03-30T02:30', zone: 'Europe/Berlin', count: 2 }, '2025-03-01', '2025-05-01'), ['2025-03-30T01:30', '2025-03-31T00:30']); eq(run({ start: '2025-03-09T02:30', zone: 'America/New_York', count: 1 }, '2025-03-01', '2025-05-01'), ['2025-03-09T07:30']); eq(run({ start: '2025-10-05T02:15', zone: 'Australia/Lord_Howe', count: 1 }, '2025-10-01', '2025-11-01'), ['2025-10-04T15:45']) })
t('times that happen twice mean the first', () => { eq(run({ start: '2025-10-26T02:30', zone: 'Europe/Berlin', count: 1 }, '2025-10-01', '2025-11-01'), ['2025-10-26T00:30']); eq(run({ start: '2025-11-02T01:30', zone: 'America/New_York', count: 1 }, '2025-11-01', '2025-12-01'), ['2025-11-02T05:30']) })
t('reminders go by when they are sent', () => { const r = { start: '2025-01-01T00:10', zone: 'UTC', every: 'day' }; eq(reminders(r, 30, z('2025-01-02'), z('2025-01-04')), ['2025-01-02T23:40:00.000Z', '2025-01-03T23:40:00.000Z']) })`,
  answer: {
    'src/repeat.js': `const DAY = 86_400_000
const formats = new Map()
/** The local clock in a zone at a moment, written as if it were UTC. */
function clock(zone, ms) {
  if (!formats.has(zone)) formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }))
  const p = Object.fromEntries(formats.get(zone).formatToParts(ms).map((x) => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
}
/** A local time as a moment. Skipped times move later, and repeated ones mean the first. */
function moment(zone, local) {
  const want = Date.parse(local + 'Z'), offset = (ms) => clock(zone, ms) - ms
  const before = offset(want - DAY), after = offset(want + DAY)
  const fits = [want - before, want - after].filter((ms) => clock(zone, ms) === want)
  return fits.length ? Math.min(...fits) : want - before
}
const iso = (day) => new Date(day * DAY).toISOString().slice(0, 10)

/** Every local date of the rule, in order. It can go on without end. */
function* days(rule) {
  const first = Date.parse(rule.start.slice(0, 10) + 'Z') / DAY, step = rule.interval ?? 1
  if (rule.every === 'day') for (let d = first; ; d += step) yield d
  if (rule.every === 'week') {
    // 1 January 1970 was a Thursday.
    const weekday = (((first + 3) % 7) + 7) % 7, monday = first - weekday, on = [...new Set(rule.days ?? [weekday + 1])].sort((a, b) => a - b)
    if (!on.length) return
    for (let w = monday; ; w += 7 * step) for (const d of on) if (w + d - 1 >= first) yield w + d - 1
  }
  const [y, m, day] = rule.start.slice(0, 10).split('-').map(Number)
  // The calendar repeats after 400 years, so a day that never came by then never will.
  for (let n = 0, empty = 0; empty <= 4800; n += step) {
    const at = new Date(Date.UTC(y, m - 1 + n, day))
    if (at.getUTCDate() === day) { empty = 0; yield at.getTime() / DAY } else empty++
  }
}

/** Start times of a repeating meeting from \`from\` up to \`to\`, as UTC strings. */
export function occurrences(rule, from, to) {
  const start = Date.parse(from), end = Date.parse(to), skip = new Set(rule.skip), moved = rule.moved ?? {}, out = []
  // Two days of room, because local dates and UTC dates differ.
  const last = [iso(end / DAY + 2), ...Object.keys(moved)].sort().at(-1)
  let left = rule.count ?? Infinity
  for (const d of days(rule)) {
    const date = iso(d)
    if (left-- <= 0 || date > last || (rule.until && date > rule.until)) break
    if (skip.has(date)) continue
    const at = moment(rule.zone, Object.hasOwn(moved, date) ? moved[date] : date + rule.start.slice(10))
    if (at >= start && at < end) out.push(at)
  }
  return out.sort((a, b) => a - b).map((ms) => new Date(ms).toISOString())
}
`,
    'src/reminders.js': "import { occurrences } from './repeat.js'\n\n/** When to send the reminders. The range is about the sending, so the meetings are looked up that much later. */\nexport function reminders(rule, minutes, from, to) {\n  const move = (t, ms) => new Date(Date.parse(t) + ms).toISOString(), early = minutes * 60_000\n  return occurrences(rule, move(from, early), move(to, early)).map((t) => move(t, -early))\n}\n",
  },
}

const filter: Task = {
  id: 'hard-filter',
  prompt: `People want to type filters such as \`price < 20 and not (tag in ('old', 'used') or name ~ 'box')\`. src/filter.js understands only \`field = value\`. Write \`compile(text)\`, which returns a function from a row to true or false, and \`format(text)\`, which returns the same filter written in one standard way. Do not use eval or new Function.

Language
- Comparisons: \`=\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`, \`~\` (contains, ignoring case) and \`in (value, value)\` with at least one value. The field is on the left and a value on the right.
- \`not\` binds tighter than \`and\`, and \`and\` tighter than \`or\`. There are parentheses. The words \`and\`, \`or\`, \`not\`, \`in\`, \`true\`, \`false\` and \`null\` work in any case. Space between parts is optional where nothing runs together.
- Values: numbers such as \`-1.5\`, strings in single quotes where \`''\` is one quote, \`true\`, \`false\`, \`null\`.
- Fields: letters, digits and \`_\`, not starting with a digit. \`a.b\` looks inside \`a\`. Any other name, or a name that is one of the words above, goes in backticks, and so does each part on its own: \`\` a.\`first name\` \`\`. There is no way to write a backtick in a name.

Meaning
- A field that is missing, or undefined, or inside something that is not an object, is null. Only the row's own properties count, so \`constructor\` is usually missing.
- \`=\` and \`!=\` never convert: \`1\` and \`'1'\` are different. \`!=\` is always the opposite of \`=\`, also for null. \`in\` is true when \`=\` is true for one of the values.
- \`<\`, \`<=\`, \`>\` and \`>=\` are true only for two numbers or two strings. \`~\` is true only for two strings.
- \`not\` turns true into false and false into true, nothing else.

Mistakes throw a SyntaxError with a property \`at\`: the position in the text, from 0, where the first part that does not fit begins. For a text that stops too early, and for an empty one, it is the length of the text. For a string or a backtick name that is never closed, it is where that begins. A character that belongs to nothing is a part of its own.

format()
- One space around every operator and word, a comma and one space between values, no space inside parentheses, words in small letters, backticks only where they are needed, and only the parentheses the meaning needs. \`a = 1 and (b = 2 and c = 3)\` needs none. Numbers are written the way JavaScript prints them. Two \`not\` in a row stay.
- It throws the same mistakes as compile().

src/views.js keeps saved filters. Make \`saveView\` store the formatted text, and refuse a filter with a mistake by throwing that error, without changing what is stored. Extend the tests.`,
  files: {
    'src/filter.js': "/** Understands only `field = value`. */\nexport function compile(text) {\n  const [field, value] = text.split('=').map((t) => t.trim())\n  return (row) => String(row[field]) === value\n}\n",
    'src/views.js': "import { compile } from './filter.js'\n\nconst views = new Map()\nexport function saveView(name, text) {\n  views.set(name, text)\n}\nexport const viewText = (name) => views.get(name)\nexport const show = (name, rows) => rows.filter(compile(views.get(name)))\n",
    ...visible('filter', "import { compile } from '../src/filter.js'\nimport { saveView, show } from '../src/views.js'\ntest('compares', () => assert.equal(compile('size = 2')({ size: 2 }), true))\ntest('views', () => { saveView('two', 'size = 2'); assert.deepEqual(show('two', [{ size: 1 }, { size: 2 }]), [{ size: 2 }]) })\n"),
  },
  hidden: `const { compile, format } = await load('src/filter.js'), { saveView, viewText, show } = await load('src/views.js')
const is = (text, row, want) => eq(compile(text)(row), want, text), B = '\`'
const wrong = (text, at) => { for (const f of [compile, format]) { let e; try { f(text) } catch (x) { e = x } ok(e instanceof SyntaxError, 'no SyntaxError for ' + text); eq(e.at, at, text) } }
t('compares', () => { is('a = 1', { a: 1 }, true); is("a = '1'", { a: 1 }, false); is("a != '1'", { a: 1 }, true); is('a<=-1.5', { a: -1.5 }, true); is("a >= 'b'", { a: 'c' }, true); is("a < 5", { a: '1' }, false); is("a > 5", { a: '9' }, false); is("a ~ 'BoX'", { a: 'a boxer' }, true); is('a ~ 1', { a: '1' }, false); is("a='it''s'", { a: "it's" }, true); is('a = TRUE', { a: true }, true) })
t('null', () => { is('a = null', {}, true); is('a = null', { a: undefined }, true); is('a != null', {}, false); is('a != 1', {}, true); is('a < 1', {}, false); is('not a < 1', {}, true); is('a <= null', { a: null }, false); is("a ~ 'n'", {}, false); is('a in (1, NULL)', {}, true); is('a = 0', { a: null }, false); is('a = false', {}, false) })
t('paths', () => { is('a.b = 1', { a: { b: 1 } }, true); is('a.b = null', { a: 3 }, true); is('a.length = null', { a: 'xyz' }, true); is('constructor = null', {}, true); is('a.toString = null', { a: {} }, true); is('a.b.c = null', { a: null }, true); is('a.' + B + 'first name' + B + ' = 1', { a: { 'first name': 1 } }, true); is(B + 'a.b' + B + ' = 1', { 'a.b': 1, a: { b: 2 } }, true); is(B + 'not' + B + ' = 1', { not: 1 }, true) })
t('binding', () => { is('a = 1 or a = 2 and b = 3', { a: 1 }, true); is('(a = 1 or a = 2) and b = 3', { a: 1 }, false); is('not a = 1 and b = 2', { a: 2, b: 2 }, true); is('not a = 1 or b = 2', { a: 1, b: 2 }, true); is('not not a = 1', { a: 1 }, true); is('NOT(a=1)AnD b=2', { a: 2, b: 2 }, true); is("note = 1 and order = 2 and inside = 3", { note: 1, order: 2, inside: 3 }, true) })
t('in', () => { is("a in ('x', 2)", { a: 2 }, true); is("a IN('x','2')", { a: 2 }, false); is('not a in (1)', { a: 2 }, true) })
t('the example', () => { const f = compile("price < 20 and not (tag in ('old', 'used') or name ~ 'box')"); eq([f({ price: 5, tag: 'new', name: 'cup' }), f({ price: 5, tag: 'old', name: 'cup' }), f({ price: 5, name: 'Boxes' }), f({ price: 25, name: 'cup' })], [true, false, false, false]) })
t('mistakes', () => { wrong('', 0); wrong('  ', 2); wrong('a', 1); wrong('a = ', 4); wrong('a = 1 b', 6); wrong('a = 1 and', 9); wrong('= 1', 0); wrong('a = b', 4); wrong('1 = a', 0); wrong('(a = 1', 6); wrong('a = 1)', 5); wrong('a in ()', 6); wrong('a in (1,)', 8); wrong('a in (1 2)', 8); wrong("a = 'x", 4); wrong("a = 'x''", 4); wrong("a = 'it''s", 4); wrong(B + 'a = 1', 0); wrong('a = 1 & b = 2', 6); wrong('a == 1', 3); wrong('a ! 1', 2); wrong('a. = 1', 3); wrong('not', 3); wrong('and = 1', 0); wrong('a not in (1)', 2); wrong('a = 1 or or b = 2', 9) })
t('formats', () => { const f = (a, b) => { eq(format(a), b); eq(format(b), b) }; f('a=1', 'a = 1'); f('a = 1 AND (b = 2 and c = 3)', 'a = 1 and b = 2 and c = 3'); f('(a = 1 or b = 2) and c = 3', '(a = 1 or b = 2) and c = 3'); f('((a = 1)) or (b = 2 and c = 3)', 'a = 1 or b = 2 and c = 3'); f('not(a = 1)', 'not a = 1'); f('not (a = 1 and b = 2)', 'not (a = 1 and b = 2)'); f('(not a = 1) and b = 2', 'not a = 1 and b = 2'); f('not (not a = 1)', 'not not a = 1'); f("x  IN( 'it''s',1.50 ,NULL )", "x in ('it''s', 1.5, null)"); f(B + 'a' + B + '.' + B + 'b c' + B + '=True', 'a.' + B + 'b c' + B + ' = true'); f(B + 'Or' + B + ' = 1', B + 'Or' + B + ' = 1'); f(B + '1a' + B + ' = 1', B + '1a' + B + ' = 1'); f(B + 'a.b' + B + ' = 1', B + 'a.b' + B + ' = 1'); f('a = 1 or (b = 2 or c = 3)', 'a = 1 or b = 2 or c = 3') })
t('views', () => { saveView('v', 'a=1 AND(b=2)'); eq(viewText('v'), 'a = 1 and b = 2'); let e; try { saveView('v', 'a = ') } catch (x) { e = x } ok(e instanceof SyntaxError); eq(e.at, 4); eq(viewText('v'), 'a = 1 and b = 2'); try { saveView('w', 'oops') } catch {} eq(viewText('w'), undefined); eq(show('v', [{ a: 1, b: 2 }, { a: 1 }]), [{ a: 1, b: 2 }]) })`,
  answer: {
    'src/filter.js': `const WORDS = ['and', 'or', 'not', 'in', 'true', 'false', 'null'], COMPARE = ['=', '!=', '<', '<=', '>', '>=', '~']
const PART = /\\s*(?:(?<name>[A-Za-z_]\\w*)|(?<number>-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)|(?<string>'(?:[^']|'')*'(?!'))|(?<quoted>\`[^\`]*\`)|(?<sign>!=|<=|>=|[=<>~(),.]))/y

function fail(what, at) { throw Object.assign(new SyntaxError(\`\${what} at position \${at}\`), { at }) }
function split(text) {
  const parts = []
  PART.lastIndex = 0
  for (;;) {
    const from = PART.lastIndex, m = PART.exec(text)
    // Reported only when reading gets there, because an earlier part may already not fit.
    if (!m) { const at = from + text.slice(from).search(/\\S|$/); parts.push({ kind: at === text.length ? 'end' : 'unknown', at }); return parts }
    const [kind, raw] = Object.entries(m.groups).find(([, v]) => v !== undefined), at = PART.lastIndex - raw.length, word = raw.toLowerCase()
    if (kind === 'name' && WORDS.includes(word)) parts.push({ kind: word, at })
    else if (kind === 'sign') parts.push({ kind: raw, at })
    else parts.push({ kind: kind === 'quoted' ? 'name' : kind, at, value: kind === 'number' ? Number(raw) : kind === 'string' ? raw.slice(1, -1).replaceAll("''", "'") : kind === 'quoted' ? raw.slice(1, -1) : raw })
  }
}
function parse(text) {
  const parts = split(text)
  let i = 0
  const wrong = () => fail(parts[i].kind === 'end' ? 'The filter stops too early' : 'This does not fit', parts[i].at)
  const take = (...kinds) => (kinds.includes(parts[i].kind) ? parts[i++] : wrong()), next = (kind) => parts[i].kind === kind && !!++i
  const value = () => { const p = take('number', 'string', 'true', 'false', 'null'); return 'value' in p ? p.value : p.kind === 'null' ? null : p.kind === 'true' }
  const join = (kind, part) => () => { const of = [part()]; while (next(kind)) of.push(part()); return of.length > 1 ? { kind, of } : of[0] }
  const one = () => {
    if (next('not')) return { kind: 'not', of: [one()] }
    if (next('(')) { const inner = any(); take(')'); return inner }
    const path = [take('name').value]
    while (next('.')) path.push(take('name').value)
    const op = take(...COMPARE, 'in').kind
    if (op !== 'in') return { kind: 'compare', path, op, value: value() }
    take('(')
    const values = [value()]
    while (next(',')) values.push(value())
    take(')')
    return { kind: 'compare', path, op, values }
  }
  const any = join('or', join('and', one)), tree = any()
  take('end')
  return tree
}

const look = (row, path) => { let at = row; for (const p of path) { if (at === null || typeof at !== 'object' || !Object.hasOwn(at, p)) return null; at = at[p] } return at ?? null }
const TESTS = {
  '=': (a, b) => a === b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  '~': (a, b) => a.toLowerCase().includes(b.toLowerCase()),
}
function test(n, row) {
  if (n.kind === 'and') return n.of.every((x) => test(x, row))
  if (n.kind === 'or') return n.of.some((x) => test(x, row))
  if (n.kind === 'not') return !test(n.of[0], row)
  const have = look(row, n.path)
  if (n.op === 'in') return n.values.includes(have)
  if (n.op === '=' || n.op === '!=') return TESTS[n.op](have, n.value)
  return typeof have === typeof n.value && (typeof have === 'string' || (typeof have === 'number' && n.op !== '~')) && TESTS[n.op](have, n.value)
}
export function compile(text) { const tree = parse(text); return (row) => test(tree, row) }

const name = (p) => (/^[A-Za-z_]\\w*$/.test(p) && !WORDS.includes(p.toLowerCase()) ? p : \`\\\`\${p}\\\`\`), write = (v) => (typeof v === 'string' ? \`'\${v.replaceAll("'", "''")}'\` : String(v))
const TIGHT = { or: 1, and: 2, not: 3, compare: 4 }
function print(n, around = 0) {
  const text = n.kind === 'compare' ? \`\${n.path.map(name).join('.')} \${n.op} \${n.op === 'in' ? \`(\${n.values.map(write).join(', ')})\` : write(n.value)}\`
    : n.kind === 'not' ? \`not \${print(n.of[0], 3)}\` : n.of.map((x) => print(x, TIGHT[n.kind])).join(\` \${n.kind} \`)
  return TIGHT[n.kind] < around ? \`(\${text})\` : text
}
export const format = (text) => print(parse(text))
`,
    'src/views.js': "import { compile, format } from './filter.js'\n\nconst views = new Map()\n/** Throws when the filter has a mistake. What was stored stays. */\nexport function saveView(name, text) {\n  views.set(name, format(text))\n}\nexport const viewText = (name) => views.get(name)\nexport const show = (name, rows) => rows.filter(compile(views.get(name)))\n",
  },
}

const money: Task = {
  id: 'hard-money',
  prompt: `The shop sells only in US dollars, and every amount in the code is a whole number of cents. We now open in Japan (JPY, no decimals) and Kuwait (KWD, three decimals). Make the whole shop work with all three.

- An order gets \`currency\`: \`USD\`, \`JPY\` or \`KWD\`. Orders without it are old ones in USD. Any other currency throws an error that names it, wherever an amount of that order is worked out or shown.
- Every amount in an order is a whole number of the smallest unit of its currency: cents for USD, yen for JPY, fils for KWD. All functions that return amounts return such whole numbers.
- config/shop.json is edited by people and holds amounts in whole money, such as 4.99. Turn its \`shipping\` and \`freeFrom\` into objects by currency. Keep the values for USD. JPY: shipping 600, free from 7000. KWD: shipping 1.5, free from 15.25.
- Percentages (discount and tax) are rounded for each line, and a half goes up. This must be exact: 7% of 50 is 3.5 and becomes 4, and 1.1% of 500 is 5.5 and becomes 6. Percentages can have up to two decimals. Tax is worked out after the discount.
- Shipping is free when the lines after the discount, without tax, reach the limit. Shipping is not taxed.
- Amounts are shown with exactly the decimals of their currency and the code after them: \`1234.50 USD\`, \`1234 JPY\`, \`1.005 KWD\`. Negative ones start with a minus: \`-0.50 USD\`.
- The export for the bookkeeper keeps its columns, adds \`currency\` as the last one, and writes totals with a point and the right decimals but no code.
- The monthly report must not add up different currencies. It becomes an object from currency to total, with only the currencies that occur. Refunds count against the currency of their order.
- A refund of part of an order is shared over the lines in proportion to what was paid for them, tax included. The parts must be whole numbers that add up to exactly the refund. Round every part down first, then give what is left, one unit each, to the lines that lost the most by rounding, and to the earlier line when two lost the same. A refund cannot be more than the order total without shipping: throw an error then.

Find every place that is affected, the code does not list them for you. Extend the tests.`,
  files: {
    'config/shop.json': '{\n  "shipping": 4.99,\n  "freeFrom": 50,\n  "tax": { "food": 7, "other": 19 }\n}\n',
    'src/config.js': "import { readFileSync } from 'node:fs'\n\nexport const config = JSON.parse(readFileSync(new URL('../config/shop.json', import.meta.url), 'utf8'))\n",
    'src/lines.js': "import { config } from './config.js'\n\n/** What a line costs after its discount, without tax, in cents. */\nexport const net = (line) => line.price * line.count - Math.round((line.price * line.count * (line.discount ?? 0)) / 100)\nexport const tax = (line) => Math.round((net(line) * config.tax[line.kind ?? 'other']) / 100)\n",
    'src/order.js': "import { config } from './config.js'\nimport { net, tax } from './lines.js'\n\nconst sum = (list) => list.reduce((a, b) => a + b, 0)\nexport const goods = (order) => sum(order.lines.map(net))\nexport const shipping = (order) => (goods(order) >= config.freeFrom * 100 ? 0 : config.shipping * 100)\nexport const total = (order) => goods(order) + sum(order.lines.map(tax)) + shipping(order)\n",
    'src/format.js': "export const show = (cents) => `$${(cents / 100).toFixed(2)}`\n",
    'src/invoice.js': "import { net, tax } from './lines.js'\nimport { shipping, total } from './order.js'\nimport { show } from './format.js'\n\nexport function invoice(order) {\n  return [\n    `Order ${order.id}`,\n    ...order.lines.map((l) => `${l.count} x ${l.name}: ${show(net(l))} + ${show(tax(l))} tax`),\n    `Shipping: ${show(shipping(order))}`,\n    `Total: ${show(total(order))}`,\n  ].join('\\n')\n}\n",
    'src/mail.js': "import { goods, shipping } from './order.js'\nimport { config } from './config.js'\nimport { show } from './format.js'\n\n/** A line for the cart: how much is missing until shipping is free. */\nexport function hint(order) {\n  if (shipping(order) === 0) return 'Shipping is free.'\n  return `Add ${show(config.freeFrom * 100 - goods(order))} for free shipping.`\n}\n",
    'src/refund.js': "import { net, tax } from './lines.js'\n\n/** Shares a refund over the lines. */\nexport function share(order, amount) {\n  const paid = order.lines.map((l) => net(l) + tax(l)), all = paid.reduce((a, b) => a + b, 0)\n  return paid.map((p) => Math.round((amount * p) / all))\n}\n",
    'src/export.js': "import { total } from './order.js'\n\nexport const csv = (orders) => ['id,date,total', ...orders.map((o) => `${o.id},${o.date},${(total(o) / 100).toFixed(2)}`)].join('\\n') + '\\n'\n",
    'src/report.js': "import { total } from './order.js'\n\n/** The total of a month such as 2025-03, minus refunds made for its orders. */\nexport const month = (orders, refunds, name) => {\n  const mine = orders.filter((o) => o.date.startsWith(name))\n  return mine.reduce((n, o) => n + total(o), 0) - refunds.filter((r) => mine.some((o) => o.id === r.order)).reduce((n, r) => n + r.amount, 0)\n}\n",
    ...visible('order', "import { total } from '../src/order.js'\nimport { share } from '../src/refund.js'\nconst order = { id: 'A1', date: '2025-03-04', lines: [{ name: 'Cup', price: 1000, count: 2, kind: 'other' }] }\ntest('adds tax and shipping', () => assert.equal(total(order), 2000 + 380 + 499))\ntest('shares a refund', () => assert.deepEqual(share(order, 100), [100]))\n"),
  },
  hidden: `const { total, shipping, goods } = await load('src/order.js'), { net, tax } = await load('src/lines.js'), { invoice } = await load('src/invoice.js'), { hint } = await load('src/mail.js'), { share } = await load('src/refund.js'), { csv } = await load('src/export.js'), { month } = await load('src/report.js')
const o = (currency, lines, more) => ({ id: 'A1', date: '2025-03-04', ...(currency ? { currency } : {}), lines: lines.map(([price, count = 1, kind = 'other', discount]) => ({ name: 'Cup', price, count, kind, ...(discount === undefined ? {} : { discount }) })), ...more })
const conf = JSON.parse((await import('node:fs')).readFileSync(at('config/shop.json'), 'utf8'))
t('config', () => { eq(conf.shipping, { USD: 4.99, JPY: 600, KWD: 1.5 }); eq(conf.freeFrom, { USD: 50, JPY: 7000, KWD: 15.25 }) })
t('totals', () => { eq(total(o(undefined, [[1000, 2]])), 2879); eq(total(o('USD', [[1000, 2]])), 2879); eq(total(o('JPY', [[1000, 2]])), 2980); eq(total(o('KWD', [[1000, 2]])), 3880) })
t('free shipping at the limit, without tax', () => { eq(shipping(o('USD', [[5000]])), 0); eq(shipping(o('USD', [[4999]])), 499); eq(shipping(o('JPY', [[7000]])), 0); eq(shipping(o('JPY', [[6999]])), 600); eq(shipping(o('KWD', [[15250]])), 0); eq(shipping(o('KWD', [[15249]])), 1500); eq(shipping(o('USD', [[5000, 1, 'other', 1]])), 499) })
t('rounds a half up, exactly', () => { const x = o('USD', [[50, 1, 'food'], [500, 1, 'other', 1.1], [200, 1, 'other', 0.25], [10000, 1, 'other', 8.15], [3000, 1, 'other', 1.15], [100, 1, 'other', 14.5]]).lines; eq(tax(x[0]), 4); eq(net(x[1]), 494); eq(net(x[2]), 199); eq(net(x[3]), 9185); eq(net(x[4]), 2965); eq(net(x[5]), 85) })
t('whole numbers', () => { for (const c of ['USD', 'JPY', 'KWD']) { const x = o(c, [[333, 3, 'food', 12.5], [101, 1, 'other', 33.33]]); for (const n of [total(x), goods(x), shipping(x), ...share(x, 100)]) ok(Number.isInteger(n)) } })
t('invoice', () => { const a = invoice(o('JPY', [[1234]])); ok(a.includes('1 x Cup: 1234 JPY + 234 JPY tax')); ok(a.includes('Shipping: 600 JPY')); ok(a.includes('Total: 2068 JPY')); const b = invoice(o('KWD', [[1005]])); ok(b.includes('1.005 KWD')); ok(b.includes('Shipping: 1.500 KWD')); const c = invoice(o(undefined, [[123450]])); ok(c.includes('1234.50 USD')); ok(c.includes('Shipping: 0.00 USD')); ok(!c.includes('$')) })
t('hint', () => { eq(hint(o('JPY', [[1000]])), 'Add 6000 JPY for free shipping.'); eq(hint(o('KWD', [[250]])), 'Add 15.000 KWD for free shipping.'); eq(hint(o(undefined, [[1001]])), 'Add 39.99 USD for free shipping.'); eq(hint(o('JPY', [[7000]])), 'Shipping is free.') })
t('negative amounts', async () => { const f = await load('src/format.js'), all = Object.values(f).filter((x) => typeof x === 'function').flatMap((fn) => [[-50, 'USD'], ['USD', -50]].map((a) => { try { return fn(...a) } catch { return undefined } })); ok(all.includes('-0.50 USD'), 'no function in src/format.js shows -0.50 USD') })
t('export', () => eq(csv([o(undefined, [[1000, 2]]), o('JPY', [[1000, 2]], { id: 'B' }), o('KWD', [[1000, 2]], { id: 'C' })]), 'id,date,total,currency\\nA1,2025-03-04,28.79,USD\\nB,2025-03-04,2980,JPY\\nC,2025-03-04,3.880,KWD\\n'))
t('report', () => { const l = [o(undefined, [[1000, 2]]), o('USD', [[1000, 2]], { id: 'D' }), o('JPY', [[1000, 2]], { id: 'B' }), o('KWD', [[1000, 2]], { id: 'C', date: '2025-04-01' })]; eq({ ...month(l, [{ order: 'B', amount: 80 }, { order: 'D', amount: 58 }, { order: 'C', amount: 5 }], '2025-03') }, { USD: 5700, JPY: 2900 }); eq({ ...month(l, [], '2024-01') }, {}) })
t('shares exactly', () => { eq(share(o('JPY', [[100], [100], [100]]), 100), [34, 33, 33]); eq(share(o('JPY', [[100], [100], [100]]), 101), [34, 34, 33]); eq(share(o('USD', [[100], [300], [200]]), 100), [17, 50, 33]); eq(share(o('USD', [[100], [600]]), 10), [1, 9]); eq(share(o('USD', [[1000]]), 1190), [1190]); eq(share(o('USD', [[1000], [1000, 1, 'other', 100]]), 7), [7, 0]) })
t('refuses too much, shipping is not refundable', () => { throws(() => share(o('USD', [[1000]]), 1191)); eq(share(o('USD', [[1000]]), 0), [0]) })
t('a free order can have a refund of nothing', () => eq(share(o('USD', [[0], [0]]), 0), [0, 0]))
t('unknown currencies', () => { const x = o('EUR', [[1000]]); for (const f of [() => total(x), () => shipping(x), () => invoice(x), () => hint(x), () => csv([x]), () => month([x], [], '2025-03'), () => share(x, 1)]) throws(f, /EUR/); throws(() => total(o('toString', [[1]])), /toString/) })`,
  answer: {
    'config/shop.json': '{\n  "shipping": { "USD": 4.99, "JPY": 600, "KWD": 1.5 },\n  "freeFrom": { "USD": 50, "JPY": 7000, "KWD": 15.25 },\n  "tax": { "food": 7, "other": 19 }\n}\n',
    'src/currency.js': "const DECIMALS = { USD: 2, JPY: 0, KWD: 3 }\n\n/** The currency of an order. Old orders have none and are in USD. */\nexport function currencyOf(order) {\n  const c = order.currency ?? 'USD'\n  decimals(c)\n  return c\n}\nexport function decimals(currency) {\n  if (!Object.hasOwn(DECIMALS, currency)) throw new Error(`Unknown currency: ${currency}`)\n  return DECIMALS[currency]\n}\n/** Whole money, as people write it, in the smallest unit. */\nexport const units = (money, currency) => Math.round(money * 10 ** decimals(currency))\n/** A percentage with up to two decimals, a half goes up. Whole numbers only, so nothing is lost. */\nexport const percent = (amount, p) => Math.floor((amount * Math.round(p * 100) + 5000) / 10000)\n",
    'src/lines.js': "import { config } from './config.js'\nimport { percent } from './currency.js'\n\n/** What a line costs after its discount, without tax, in the smallest unit of its currency. */\nexport const net = (line) => line.price * line.count - percent(line.price * line.count, line.discount ?? 0)\nexport const tax = (line) => percent(net(line), config.tax[line.kind ?? 'other'])\n",
    'src/order.js': "import { config } from './config.js'\nimport { currencyOf, units } from './currency.js'\nimport { net, tax } from './lines.js'\n\nconst sum = (list) => list.reduce((a, b) => a + b, 0), setting = (order, name) => units(config[name][currencyOf(order)], currencyOf(order))\nexport const freeFrom = (order) => setting(order, 'freeFrom')\nexport function goods(order) {\n  currencyOf(order)\n  return sum(order.lines.map(net))\n}\nexport const shipping = (order) => (goods(order) >= freeFrom(order) ? 0 : setting(order, 'shipping'))\nexport const total = (order) => goods(order) + sum(order.lines.map(tax)) + shipping(order)\n",
    'src/format.js': "import { decimals } from './currency.js'\n\nexport const number = (amount, currency) => (amount / 10 ** decimals(currency)).toFixed(decimals(currency))\nexport const show = (amount, currency) => `${number(amount, currency)} ${currency}`\n",
    'src/invoice.js': "import { currencyOf } from './currency.js'\nimport { show } from './format.js'\nimport { net, tax } from './lines.js'\nimport { shipping, total } from './order.js'\n\nexport function invoice(order) {\n  const money = (n) => show(n, currencyOf(order))\n  return [\n    `Order ${order.id}`,\n    ...order.lines.map((l) => `${l.count} x ${l.name}: ${money(net(l))} + ${money(tax(l))} tax`),\n    `Shipping: ${money(shipping(order))}`,\n    `Total: ${money(total(order))}`,\n  ].join('\\n')\n}\n",
    'src/mail.js': "import { currencyOf } from './currency.js'\nimport { show } from './format.js'\nimport { freeFrom, goods, shipping } from './order.js'\n\n/** A line for the cart: how much is missing until shipping is free. */\nexport function hint(order) {\n  if (shipping(order) === 0) return 'Shipping is free.'\n  return `Add ${show(freeFrom(order) - goods(order), currencyOf(order))} for free shipping.`\n}\n",
    'src/refund.js': "import { currencyOf } from './currency.js'\nimport { net, tax } from './lines.js'\n\n/** Shares a refund over the lines. The parts add up to exactly the refund. */\nexport function share(order, amount) {\n  currencyOf(order)\n  const paid = order.lines.map((l) => net(l) + tax(l)), all = paid.reduce((a, b) => a + b, 0)\n  if (amount > all) throw new Error('A refund cannot be more than what was paid for the goods')\n  if (!all) return paid.map(() => 0)\n  const parts = paid.map((p) => Math.floor((amount * p) / all)), lost = paid.map((p, i) => [(amount * p) % all, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])\n  const left = amount - parts.reduce((a, b) => a + b, 0)\n  for (const [, i] of lost.slice(0, left)) parts[i]++\n  return parts\n}\n",
    'src/export.js': "import { currencyOf } from './currency.js'\nimport { number } from './format.js'\nimport { total } from './order.js'\n\nexport const csv = (orders) => ['id,date,total,currency', ...orders.map((o) => `${o.id},${o.date},${number(total(o), currencyOf(o))},${currencyOf(o)}`)].join('\\n') + '\\n'\n",
    'src/report.js': "import { currencyOf } from './currency.js'\nimport { total } from './order.js'\n\n/** The totals of a month such as 2025-03 by currency, minus refunds made for its orders. */\nexport function month(orders, refunds, name) {\n  const out = {}\n  for (const o of orders.filter((x) => x.date.startsWith(name))) {\n    const back = refunds.filter((r) => r.order === o.id).reduce((n, r) => n + r.amount, 0)\n    out[currencyOf(o)] = (out[currencyOf(o)] ?? 0) + total(o) - back\n  }\n  return out\n}\n",
  },
}

export const HARD: Task[] = [stock, calendar, filter, money]
