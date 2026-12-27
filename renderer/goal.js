// The goal: the manga chapter or volume whose words you're learning, a few a day (server/goal.js). It's set in an opened
// words list (words.js), and is on Home with today's words. Everywhere it shows is drawn again from the one answer.
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import { settle, viewCard, viewHtml } from './words.js'

let now = null // the goal, as /api/goal has it
let asked = null
let busy = '' // what was pressed and isn't done yet
export const partName = (part) => (String(part).startsWith('v') ? `Volume ${String(part).slice(1)}` : `Chapter ${part}`)
const isGoal = (id, part) => now?.id === Number(id) && String(now.part) === String(part)

function use(reply) { now = reply.goal; paint() }
export function load() {
  asked = api('/api/goal').then(use).catch(() => {})
  return asked
}
// The part of this manga that's the goal, if it is.
export async function partFor(id) {
  await (asked || load())
  return now?.id === Number(id) ? now.part : null
}

const button = (what, text, kind = '', more = '') => `<button class="btn small ${kind}" data-action="goal" data-goal="${what}" ${more} ${busy ? 'aria-disabled="true"' : ''}>${text}</button>`
function addButton() {
  const left = now.next.length
  if (busy === 'add') return '<button class="btn small primary" aria-disabled="true">Adding…</button>'
  const today = now.added.length ? `<span class="word-done">${icons.check}${now.added.length} added today</span>${now.undo ? button('undo', busy === 'undo' ? 'Undoing…' : 'Undo') : ''}` : ''
  return today + (left ? button('add', now.added.length ? `Add ${left} more` : `Add today's ${left}`, 'primary') : '')
}
const step = (by, icon, name) => `<button class="pbtn" data-action="goal" data-goal="step" data-by="${by}" aria-label="${name}" ${now.perDay + by < 1 || now.perDay + by > now.most ? 'disabled' : ''}>${icon}</button>`

// Under the count in an opened list. Empty until it's known whether this is the goal.
export const rowHtml = (id, part, title) => `<div class="goal-row" data-goal-row data-id="${id}" data-part="${part}" data-title="${esc(title)}"></div>`
function row({ id, part }) {
  if (!isGoal(id, part)) return button('set', 'Set as goal')
  return `<b>Goal</b><span class="goal-step">${step(-1, icons.minus, 'Fewer a day')}<span>${now.perDay} a day</span>${step(1, icons.plus, 'More a day')}</span>
    <span class="goal-do">${addButton()}</span>${button('stop', 'Stop goal')}`
}

// Home: which one it is, how far you are, and today's words.
export const homeHtml = () => `<section class="section goal-home" data-goal-home ${now ? '' : 'hidden'}>${now ? home() : ''}</section>`
function home() {
  const word = (w, added) => `<div class="word-row ${added ? 'done' : ''}"><div class="word-what"><div lang="ja"><b>${esc(w.word)}</b>${w.reading && w.reading !== w.word ? `<span>${esc(w.reading)}</span>` : ''}</div><small>${esc(w.meaning)}</small></div>${added ? viewHtml(w.word, 'data-action="goal" data-goal="view"') : ''}</div>`
  const today = [...now.added.map((w) => word(w, true)), ...now.next.map((w) => word(w, false))]
  return `<div class="section-head"><h2>Goal</h2></div><div class="words-box"><div class="words-head">
    <a href="#/manga/${now.id}${now.about ? '?lang=ja' : ''}"><b>${esc(now.title)}</b><span>${partName(now.part)}</span></a>
    <span>You know ${now.about ? 'about ' : ''}${now.known} of ${now.total} words</span><div class="words-bar"><i style="width:${(now.known / Math.max(now.total, 1)) * 100}%"></i></div>
    <span class="goal-do">${addButton()}</span></div>${today.length ? `<div class="goal-words">${today.join('')}</div>` : ''}</div>`
}

// Only what changed, so a button keeps the keyboard.
const put = (el, html) => { if (el.drawn !== html) el.innerHTML = el.drawn = html }
export function paint() {
  for (const el of document.querySelectorAll('[data-goal-row]')) put(el, row(el.dataset))
  for (const el of document.querySelectorAll('[data-goal-home]')) { el.hidden = !now; put(el, now ? home() : '') }
}

// Any of the buttons above, from app.js.
export async function press(b) {
  const what = b.dataset.goal
  if (what === 'view') return viewCard(now.id, now.part, b.dataset.word)
  if (busy || b.getAttribute('aria-disabled') === 'true') return
  const at = now
  const { id, part, title } = b.closest('[data-goal-row]')?.dataset || {} // before it's drawn again
  const body = what === 'set' ? { id, part, title } : what === 'step' ? { count: at.perDay + Number(b.dataset.by) } : {}
  busy = what
  paint()
  const reply = await api(`/api/goal/${what === 'step' ? 'per-day' : what}`, body, { wait: 300000 }).catch((error) => ({ error: error.message, goal: at }))
  busy = ''
  use(reply)
  if (reply.error) toast(reply.error, 'bad')
  // The same words in a list on screen.
  if (reply.did?.length) settle(at.id, at.part, what, reply.did, { total: reply.goal?.total, known: reply.goal?.known, about: reply.goal?.about }, reply.goal?.next || [])
}
