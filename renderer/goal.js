// The goal: the manga chapter or volume whose words you're learning, a few a day (server/goal.js). It's set in an opened
// words list (words.js), and is on Home with today's words. Everywhere it shows is drawn again from the one answer.
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import { settle, viewCard, viewHtml } from './words.js'

let now = null // the goal, as /api/goal has it
let asked = null
let busy = '' // what was pressed and isn't done yet
let checking = false // today's words are open in the words list, to tick the known ones before they're added
// Today's words not added yet, in the order shown. A ticked one stays where it is with its Undo, and the next new word
// goes on the end, so nothing moves under the pointer.
let today = []
let soon = null // asking again while Claude looks at them
const ticked = new Map() // word -> 'busy' until it's kept, then 'undo', or 'known' when it already was
export const partName = (part) => (String(part).startsWith('v') ? `Volume ${String(part).slice(1)}` : `Chapter ${part}`)
const at = (goal, id, part) => goal?.id === Number(id) && String(goal.part) === String(part)
const isGoal = (id, part) => at(now, id, part)

function use(reply) {
  if (!reply.goal || reply.goal.id !== now?.id || String(reply.goal.part) !== String(now.part)) { checking = false; ticked.clear(); today = [] }
  now = reply.goal
  const next = now?.next.filter((w) => !ticked.has(w.word)) || []
  const coming = new Set(next.map((w) => w.word))
  const there = new Set(today.map((w) => w.word))
  const latest = new Map(next.map((w) => [w.word, w])) // Claude can have put a reading or a meaning right since
  today = [...today.filter((w) => ticked.has(w.word) || coming.has(w.word)).map((w) => latest.get(w.word) || w), ...next.filter((w) => !there.has(w.word))]
  clearTimeout(soon)
  if (now?.checking) soon = setTimeout(() => { if (!busy && ticks === 0) api('/api/goal').then(use).catch(() => {}) }, 1500)
  paint()
}
const untick = () => { if (ticks === 0) ticked.clear() }
export function load() {
  untick()
  asked = api('/api/goal').then(use).catch(() => {})
  return asked
}
// The part of this manga that's the goal, if it is.
export async function partFor(id) {
  await (asked || load())
  return [now, now?.then].find((goal) => goal?.id === Number(id))?.part ?? null
}

// How many words there still are to learn, and for the goal how long that takes.
const leftText = (left, isIt) => (!left ? 'Ready to read' : `${left} to learn${isIt ? `, ${Math.ceil(left / now.perDay)} day${left > now.perDay ? 's' : ''}` : ''}`)
export const leftHtml = (id, part) => `<span data-goal-left data-id="${id}" data-part="${part}"></span>`
export function paintLeft(box, left) {
  const el = box.querySelector('[data-goal-left]')
  if (!el) return
  el.dataset.left = left
  put(el, leftText(left, isGoal(el.dataset.id, el.dataset.part)))
}

const button = (what, text, kind = '', more = '') => `<button class="btn small ${kind}" data-action="goal" data-goal="${what}" ${more} ${busy ? 'aria-disabled="true"' : ''}>${text}</button>`
// In a words list Add shows the words first (check); on Home they're there already.
function addButton(home) {
  const left = now.next.length
  if (busy === 'add') return '<button class="btn small primary" aria-disabled="true">Adding…</button>'
  if (checking && !home && now.checking) return button('cancel', 'Cancel')
  if (checking && !home) return left ? button('add', `Add ${left === 1 ? 'this one' : `these ${left}`}`, 'primary') + button('cancel', 'Cancel') : button('cancel', 'Done')
  const did = now.added.length ? `<span class="word-done">${icons.check}${now.added.length} added today</span>${now.undo ? button('undo', busy === 'undo' ? 'Undoing…' : 'Undo') : ''}` : ''
  return did + (left ? button(home ? 'add' : 'check', now.added.length ? `Add ${left} more` : `Add today's ${left}`, 'primary') : '')
}
const step = (by, icon, name) => `<button class="pbtn" data-action="goal" data-goal="step" data-by="${by}" aria-label="${name}" ${now.perDay + by < 1 || now.perDay + by > now.most ? 'disabled' : ''}>${icon}</button>`

// Under the count in an opened list. Empty until it's known whether this is the goal.
export const rowHtml = (id, part, title) => `<div class="goal-row" data-goal-row data-id="${id}" data-part="${part}" data-title="${esc(title)}"></div><div class="goal-check" data-goal-check data-id="${id}" data-part="${part}"></div>`
function row({ id, part }) {
  if (at(now?.then, id, part)) return `<b>Goal</b><span class="goal-after">${now.then.inside ? 'on' : 'after'} ${now.id === now.then.id ? '' : `${esc(now.title)} `}${partName(now.part)}</span>${button('stop', 'Stop goal')}`
  if (!isGoal(id, part)) return button('set', 'Set as goal')
  return `<b>Goal</b><span class="goal-step">${step(-1, icons.minus, 'Fewer a day')}<span>${now.perDay} a day</span>${step(1, icons.plus, 'More a day')}</span>
    <span class="goal-do">${addButton()}</span>${checking ? '' : button('stop', 'Stop goal')}`
}

// One of today's words, with the same tick and Undo as in the list. ruby: its reading is on top, as in the list. wide: there's
// room for Known beside Undo.
function word(w, added, ruby, wide) {
  const state = ticked.get(w.word)
  const read = w.reading && w.reading !== w.word
  const more = `data-word="${esc(w.word)}" ${busy || state === 'busy' ? 'aria-disabled="true"' : ''}`
  const end = added ? viewHtml(w.word, 'data-action="goal" data-goal="view"')
    : state ? `${wide ? `<span class="word-done">${icons.check}Known</span>` : ''}${state === 'known' ? '' : `<button class="btn small" data-action="goal" data-goal="forget" ${more}>Undo</button>`}`
    : `<button class="pbtn" data-action="goal" data-goal="know" ${more} aria-label="I know ${esc(w.word)}">${icons.check}</button>`
  return `<div class="word-row ${added || state ? 'done' : ''}"><div class="word-what"><div lang="ja">${ruby && read ? `<b><ruby>${esc(w.word)}<rt>${esc(w.reading)}</rt></ruby></b>` : `<b>${esc(w.word)}</b>${read ? `<span>${esc(w.reading)}</span>` : ''}`}</div><small>${esc(w.meaning)}</small></div>${end}</div>`
}
// Claude looks at them ahead of time (server/wordcheck.js), so it's rare to have to wait for it here.
function check({ id, part }, el) {
  if (!checking || !isGoal(id, part)) return ''
  if (now.checking) return '<p class="goal-note" role="status">Claude is checking these words…</p>'
  return (now.unchecked ? '<p class="goal-note">Claude couldn\'t check these, so look out for wrong readings.</p>' : '') + today.map((w) => word(w, false, el.closest('#episode-words'), true)).join('')
}

// Home: which one it is, how far you are, and today's words.
export const homeHtml = () => `<section class="section goal-home" data-goal-home ${now ? '' : 'hidden'}>${now ? home() : ''}</section>`
function home() {
  const all = [...now.added.map((w) => word(w, true)), ...today.map((w) => word(w, false))]
  return `<div class="section-head"><h2>Goal</h2></div><div class="words-box"><div class="words-head">
    <a href="#/manga/${now.id}${now.about ? '?lang=ja' : ''}"><b>${esc(now.title)}</b><span>${partName(now.part)}${now.then?.inside ? ` of ${partName(now.then.part)}` : now.then ? `, then ${now.then.id === now.id ? '' : `${esc(now.then.title)} `}${partName(now.then.part)}` : ''}</span></a>
    <span>You know ${now.about ? 'about ' : ''}${now.known} of ${now.total - now.own} ${now.own ? 'everyday ' : ''}words</span><div class="words-bar"><i style="width:${(now.known / Math.max(now.total - now.own, 1)) * 100}%"></i></div><span>${leftText(now.left, true)}</span>
    <span class="goal-do">${addButton(true)}</span></div>${all.length ? `<div class="goal-words">${all.join('')}</div>` : ''}</div>`
}

// Only what changed, so a button keeps the keyboard.
function put(el, html) {
  if (el.drawn === html) return
  const { word } = (el.contains(document.activeElement) && document.activeElement.dataset) || {}
  el.innerHTML = el.drawn = html
  if (word) el.querySelector(`[data-word="${CSS.escape(word)}"]`)?.focus({ preventScroll: true })
}
export function paint() {
  for (const el of document.querySelectorAll('[data-goal-row]')) put(el, row(el.dataset))
  for (const el of document.querySelectorAll('[data-goal-left][data-left]')) put(el, leftText(Number(el.dataset.left), isGoal(el.dataset.id, el.dataset.part)))
  for (const el of document.querySelectorAll('[data-goal-check]')) put(el, check(el.dataset, el))
  for (const el of document.querySelectorAll('[data-goal-home]')) { el.hidden = !now; put(el, now ? home() : '') }
}

// Ticks show at once and are kept one after another. Add waits for them.
let ticks = 0
let kept = Promise.resolve()
function tick(word, known) {
  const { id, part } = now
  ticks++
  ticked.set(word, 'busy')
  paint()
  kept = kept.then(async () => {
    const reply = await api('/api/goal/know', { word, known }).catch((error) => ({ error: error.message, goal: now }))
    ticks--
    if (reply.error ? known : !known) ticked.delete(word)
    else ticked.set(word, reply.error || reply.changed ? 'undo' : 'known')
    use(reply)
    if (reply.error) return toast(reply.error, 'bad')
    settle(id, part, known ? 'known' : 'undo', [word], { total: reply.goal?.total, known: reply.goal?.known, about: reply.goal?.about }, reply.goal?.next || [], reply.changed)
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
  if (what === 'view') return viewCard(now.id, now.part, b.dataset.word)
  if (busy || b.getAttribute('aria-disabled') === 'true') return
  if (what === 'know' || what === 'forget') return tick(b.dataset.word, what === 'know')
  if (what === 'check' || what === 'cancel') { untick(); checking = what === 'check'; return use({ goal: now }) }
  const was = now
  const { id, part, title } = b.closest('[data-goal-row]')?.dataset || {} // before it's drawn again
  const body = what === 'set' || what === 'stop' ? { id, part, title } : what === 'step' ? { count: was.perDay + Number(b.dataset.by) } : {}
  busy = what
  paint()
  await kept
  const reply = await api(`/api/goal/${what === 'step' ? 'per-day' : what}`, body, { wait: 300000 }).catch((error) => ({ error: error.message, goal: was }))
  busy = ''
  if (what === 'add') { checking = false; untick() }
  use(reply)
  if (reply.error) toast(reply.error, 'bad')
  // The same words in a list on screen.
  if (reply.did?.length) settle(was.id, was.part, what, reply.did, { total: reply.goal?.total, known: reply.goal?.known, about: reply.goal?.about }, reply.goal?.next || [])
}
