// The goal: the manga chapter or volume whose words you're learning, a few at a time (server/goal.js). It's set in an opened
// words list (words.js), and is on Home with today's words. Everywhere it shows is drawn again from the one answer.
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import { retab, settle, undoHtml } from './words.js'

let now = null // the goal, as /api/goal has it
let asked = null
let busy = '' // what was pressed and isn't done yet
// Today's words not added yet, in the order shown. A ticked one goes at once and the first spare one takes its place, so
// nothing else moves.
let today = []
let spare = []
const places = new Map() // ticked word -> where it was, and which word took its place, for Undo
let marked = [] // ticked ones that can be undone, the last one last
const tickedIn = new Map() // ticked word -> its chapter, as the goal moves on with the last one
let soon = null // asking again while Claude looks at them
export const partName = (part) => (String(part).startsWith('v') ? `Volume ${String(part).slice(1)}` : `Chapter ${part}`)
const at = (goal, id, part) => goal?.id === Number(id) && String(goal.part) === String(part)
export const isGoal = (id, part) => at(now, id, part)
export const todays = () => (now ? today.length : 0)

function use(reply) {
  const other = reply.goal?.id !== now?.id
  if (other || String(reply.goal?.part) !== String(now?.part)) { today = []; places.clear() }
  if (other) { marked = []; tickedIn.clear() }
  now = reply.goal
  const next = now?.next || []
  const all = new Map([...next, ...(now?.spare || [])].map((w) => [w.word, w])) // Claude can have put a reading or a meaning right since
  today = today.filter((w) => all.has(w.word)).map((w) => all.get(w.word))
  for (const [word, { i, by }] of places) {
    if (!all.has(word)) continue // still known
    places.delete(word)
    marked = marked.filter((w) => w !== word)
    if (today.some((w) => w.word === word)) continue
    const taken = today.findIndex((w) => w.word === by)
    today.splice(taken < 0 ? i : taken, taken < 0 ? 0 : 1, all.get(word))
  }
  const there = new Set(today.map((w) => w.word))
  today = [...today, ...next.filter((w) => !there.has(w.word))].slice(0, next.length)
  spare = [...all.values()].filter((w) => !today.includes(w))
  clearTimeout(soon)
  if (now?.checking) soon = setTimeout(() => { if (!busy) load() }, 1500)
  else if (now?.again) soon = setTimeout(() => { if (!busy) load() }, Math.max(now.again - Date.now(), 0) + 1000)
  paint()
}
export function load() {
  asked = api('/api/goal').then((reply) => { if (ticks === 0) use(reply) }).catch(() => {})
  return asked
}
// A word put right meanwhile shows at once, while the goal is on screen.
let changed = null
setInterval(async () => {
  if (!now || busy || ticks || document.hidden || !document.querySelector('[data-goal-check], .goal-words')) return
  look()
}, 3000).unref?.() // in tests it doesn't hold Node open
async function look(back = '') {
  const reply = await api(`/api/goal/changed${back}`).catch(() => null)
  if (!reply || !now) return
  if (((changed !== null && reply.changed !== changed) || reply.goal !== `${now.id} ${now.part}`) && !busy) load()
  changed = reply.changed
}
// Back from AniList, where a chapter may just have been marked as read.
globalThis.addEventListener?.('focus', () => { if (now) look('?back=1') })
// The part of this manga that's the goal, if it is.
export async function partFor(id) {
  await (asked || load())
  return [now, now?.then].find((goal) => goal?.id === Number(id))?.part ?? null
}

// How many words there still are to learn, and for the goal when the next ones can be added.
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const leftText = (left, isIt) => (!left ? 'Ready to read' : `${left} to learn${isIt && now.again ? `, next ${Math.min(left, now.perDay)} at ${clock(now.again)}` : ''}`)
export const leftHtml = (id, part) => `<span data-goal-left data-id="${id}" data-part="${part}"></span>`
export function paintLeft(box, left) {
  const el = box.querySelector('[data-goal-left]')
  if (!el) return
  el.dataset.left = left
  put(el, leftText(left, isGoal(el.dataset.id, el.dataset.part)))
}

const button = (what, text, kind = '', more = '') => `<button class="btn small ${kind}" data-action="goal" data-goal="${what}" ${more} ${busy ? 'aria-disabled="true"' : ''}>${text}</button>`
function addButton() {
  const left = today.length
  if (busy === 'add') return '<button class="btn small primary" aria-disabled="true">Adding…</button>'
  const did = now.added.length ? `<span class="word-done">${icons.check}${now.added.length} added</span>${now.undo ? button('undo', busy === 'undo' ? 'Undoing…' : 'Undo') : ''}` : ''
  return did + (left && !now.again ? button('add', `Add ${left === 1 ? 'this one' : `these ${left}`}`, 'primary') : '')
}
const step = (by, icon, name) => `<button class="pbtn" data-action="goal" data-goal="step" data-by="${by}" aria-label="${name}" ${now.perDay + by < 1 || now.perDay + by > now.most ? 'disabled' : ''}>${icon}</button>`

// In an opened list: today's words, in place of the list while that's the tab picked, and the buttons under them. Empty until
// it's known whether this is the goal.
export const checkHtml = (id, part) => `<div class="goal-check" data-goal-check data-id="${id}" data-part="${part}"></div>`
export const rowHtml = (id, part, title) => `<div class="goal-row" data-goal-row data-id="${id}" data-part="${part}" data-title="${esc(title)}"></div>`
function row({ id, part }) {
  if (at(now?.then, id, part)) return `<b>Goal</b><span class="goal-after">${now.then.inside ? 'on' : 'after'} ${now.id === now.then.id ? '' : `${esc(now.title)} `}${partName(now.part)}</span>${button('stop', 'Stop goal')}`
  if (!isGoal(id, part)) return button('set', 'Set as goal')
  return `<span class="goal-do">${addButton()}</span><span class="goal-step">${step(-1, icons.minus, 'Fewer at a time')}<span>${now.perDay} at a time</span>${step(1, icons.plus, 'More at a time')}</span>${button('stop', 'Stop goal')}`
}

// One of the words to add. ruby: its reading is on top, as in the list.
function word(w, ruby) {
  const read = w.reading && w.reading !== w.word
  const end = `<button class="pbtn" data-action="goal" data-goal="know" data-word="${esc(w.word)}" ${busy ? 'aria-disabled="true"' : ''} aria-label="I know ${esc(w.word)}">${icons.check}</button>`
  return `<div class="word-row"><div class="word-what"><div lang="ja">${ruby && read ? `<b><ruby>${esc(w.word)}<rt>${esc(w.reading)}</rt></ruby></b>` : `<b>${esc(w.word)}</b>${read ? `<span>${esc(w.reading)}</span>` : ''}`}</div><small>${esc(w.meaning)}</small></div>${end}</div>`
}
const words = (ruby) => today.map((w) => word(w, ruby)).join('')
// Claude looks at them ahead of time (server/wordcheck.js), so it's rare to have to wait for it here.
function note() {
  const says = now.checking ? 'Claude is checking more words…' : now.unchecked ? "Claude couldn't check more words yet" : !now.sure && today.length ? "Claude hasn't checked these, so look out for wrong ones" : ''
  return says ? `<p class="goal-note" role="status">${says}</p>` : ''
}
const check = ({ id, part }, el) => (isGoal(id, part) ? words(el.closest('#episode-words')) + note() : '')

// Home: which one it is, how far you are, and today's words.
export const homeHtml = () => `<section class="section goal-home" data-goal-home ${now ? '' : 'hidden'}>${now ? home() : ''}</section>`
function home() {
  const all = words() + note()
  return `<div class="section-head"><h2>Goal</h2></div><div class="words-box"><div class="words-head">
    <a href="#/manga/${now.id}${now.about ? '?lang=ja' : ''}"><b>${esc(now.title)}</b><span>${partName(now.part)}${now.then?.inside ? ` of ${partName(now.then.part)}` : now.then ? `, then ${now.then.id === now.id ? '' : `${esc(now.then.title)} `}${partName(now.then.part)}` : ''}</span></a>
    <span>You know ${now.about ? 'about ' : ''}${now.known} of ${now.total - now.own} ${now.own ? 'everyday ' : ''}words</span><div class="words-bar"><i style="width:${(now.known / Math.max(now.total - now.own, 1)) * 100}%"></i></div><span>${leftText(now.left, true)}</span>
    <span class="goal-do">${undoHtml(marked.at(-1), 'data-action="goal" data-goal="forget"')}${addButton()}</span></div>${all ? `<div class="goal-words">${all}</div>` : ''}</div>`
}

// Only what changed, so a button keeps the keyboard.
function put(el, html) {
  if (el.drawn === html) return
  const i = [...el.querySelectorAll('.word-row')].findIndex((r) => r.contains(document.activeElement))
  el.innerHTML = el.drawn = html
  if (i >= 0) el.querySelectorAll('.word-row')[i]?.querySelector('button')?.focus({ preventScroll: true })
}
export function paint() {
  retab()
  for (const el of document.querySelectorAll('[data-goal-row]')) put(el, row(el.dataset))
  for (const el of document.querySelectorAll('[data-goal-left][data-left]')) put(el, leftText(Number(el.dataset.left), isGoal(el.dataset.id, el.dataset.part)))
  for (const el of document.querySelectorAll('[data-goal-check]')) put(el, check(el.dataset, el))
  for (const el of document.querySelectorAll('[data-goal-home]')) { el.hidden = !now; put(el, now ? home() : '') }
}

// Ticks show at once and are kept one after another. Add waits for them.
let ticks = 0
let kept = Promise.resolve()
function tick(word, known) {
  const { id } = now
  const part = known ? now.part : tickedIn.get(word) ?? now.part
  if (known) tickedIn.set(word, part)
  ticks++
  if (known) {
    const i = today.findIndex((w) => w.word === word)
    const by = spare.shift()
    today.splice(i, 1, ...(by ? [by] : []))
    places.set(word, { i, by: by?.word })
  } else marked = marked.filter((w) => w !== word)
  paint()
  kept = kept.then(async () => {
    const reply = await api('/api/goal/know', { word, known, part }).catch((error) => ({ error: error.message }))
    ticks--
    if (known && reply.changed) marked.push(word)
    if (reply.error) toast(reply.error, 'bad')
    else settle(id, part, known ? 'known' : 'undo', [word], reply.counts?.[part], nextIn(reply, part), reply.changed)
    if (ticks) return
    if (reply.error) load()
    else use(reply)
  })
}

// Set from outside a counted list (mangawords.js).
export async function set(id, part, title) {
  const reply = await api('/api/goal/set', { id, part, title }).catch((error) => ({ error: error.message, goal: now }))
  use(reply)
  if (reply.error) toast(reply.error, 'bad')
}

// Any of the buttons above, from app.js.
export async function press(b) {
  const what = b.dataset.goal
  if (busy || b.getAttribute('aria-disabled') === 'true') return
  if (what === 'know' || what === 'forget') return tick(b.dataset.word, what === 'know')
  const was = now
  const { id, part, title } = b.closest('[data-goal-row]')?.dataset || {} // before it's drawn again
  const body = what === 'add' ? { words: today.map((w) => w.word) } : what === 'set' || what === 'stop' ? { id, part, title } : what === 'step' ? { count: was.perDay + Number(b.dataset.by) } : {}
  busy = what
  paint()
  await kept
  const reply = await api(`/api/goal/${what === 'step' ? 'per-day' : what}`, body, { wait: 300000 }).catch((error) => ({ error: error.message, goal: was }))
  busy = ''
  if (what === 'undo') today = [] // the ones taken back are the next ones again
  use(reply)
  if (reply.error) toast(reply.error, 'bad')
  // The same words in a list on screen.
  const parts = new Map()
  for (const w of reply.did || []) { const from = reply.from?.[w] ?? was.part; parts.set(from, [...(parts.get(from) || []), w]) }
  for (const [from, list] of parts) settle(was.id, from, what, list, reply.counts?.[from], nextIn(reply, from))
}
// Today's words, for the list of the goal's own chapter.
const nextIn = (reply, part) => (String(reply.goal?.part) === String(part) ? reply.goal.next : [])
