// A manga chapter's grammar, in the same pane as its words (server/grammar.js). Press a point to see the speech bubble it's in and how
// it works there.
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import { undoHtml } from './words.js'

let side = 'words' // which of the two is open, whichever manga you go to
let view = null // the chapter on screen: { box, id, chapter, title, now, tab, open, busy, last, timer }
const aside = () => document.querySelector('.t-words')

// Which of Words and Grammar shows. Grammar is only there for a chapter whose pages have been read.
function paintSide() {
  const el = aside()
  if (!el) return
  const has = Boolean(view?.now && view.now.state !== 'none')
  el.dataset.side = has ? side : 'words'
  for (const b of el.querySelectorAll('[data-side-tab]')) {
    b.hidden = b.dataset.sideTab === 'grammar' && !has
    b.setAttribute('aria-pressed', String(b.dataset.sideTab === el.dataset.side))
  }
}
export function pickSide(which) { side = which; paintSide(); draw() }
export const sideTabs = '<h2 class="side-tabs"><button data-action="words-tab" data-side-tab="words" aria-pressed="true">Words</button><button data-action="words-tab" data-side-tab="grammar" aria-pressed="false" hidden>Grammar</button></h2>'

// chapter: its number, or 'v3' for a volume, which has no grammar of its own.
export function show(box, id, chapter, title) {
  if (view && view.box === box && view.id === id && view.chapter === chapter) return load()
  leave()
  if (!box) return
  box.innerHTML = ''
  view = { box, id, chapter, title, now: null, tab: 'next', open: null, busy: '', last: null, timer: null, more: false }
  box.onclick = press
  if (String(chapter).startsWith('v')) return paintSide()
  load()
}
export function leave() {
  clearTimeout(view?.timer)
  view = null
}
window.addEventListener('hashchange', leave)
const path = (v, more = '') => `/api/manga/${v.id}/grammar/${v.chapter}${more}`
async function load() {
  const v = view
  const now = await api(path(v)).catch(() => null)
  if (now && view === v && !v.busy) use(now)
}
function use(now) {
  const v = view
  v.now = now
  clearTimeout(v.timer)
  // While it's being looked for, and once the next ones can be added.
  const wait = now.state === 'working' ? 4000 : now.state === 'none' || now.state === 'find' ? 15000 : now.again ? Math.max(now.again - Date.now(), 0) + 1000 : 0
  if (wait) v.timer = setTimeout(load, wait)
  paintSide()
  draw()
}

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const button = (what, text, kind = '') => `<button class="btn small ${kind}" data-g="${what}" ${view.busy ? 'aria-disabled="true"' : ''}>${text}</button>`
const mark = (line, part) => { const at = line.indexOf(part); return at < 0 ? esc(line) : `${esc(line.slice(0, at))}<mark>${esc(part)}</mark>${esc(line.slice(at + part.length))}` }
// 〜とる（〜ておる）: the pattern, and what's in the brackets small under it.
function pattern(text) {
  const [, name, rest] = text.match(/^(.+?)\s*[（(](.+)[）)]$/) || [null, text, '']
  const bend = (t) => esc(t).replace(/[〜～]/g, '$&\u2060').replace(/[／/→]/g, '$&<wbr>')
  return `<b lang="ja">${bend(name)}${rest ? `<small>${bend(rest)}</small>` : ''}</b>`
}
function row(p) {
  const { tab, open, busy } = view
  const off = busy ? 'aria-disabled="true"' : ''
  const isOpen = open === p.key
  const act = (what, icon, name) => `<button class="pbtn" data-g="${what}" data-key="${esc(p.key)}" aria-label="${name} ${esc(p.pattern)}" ${off}>${icon}</button>`
  const buttons = p.added ? `<span class="word-done">${icons.check}Added</span>${p.undo && tab !== 'have' ? `<button class="btn small" data-g="take-back" data-key="${esc(p.key)}" ${off}>Undo</button>` : ''}`
    : p.known ? (p.ticked && tab === 'have' ? `<button class="btn small" data-g="forget" data-key="${esc(p.key)}" ${off}>Undo</button>` : '') : `${tab === 'all' ? act('add-one', icons.plus, 'Add') : ''}${act('know', icons.check, 'I know')}`
  return `<div class="g-row ${isOpen ? 'open' : ''}"><div class="g-top"><button class="g-open" data-g="open" data-key="${esc(p.key)}" aria-expanded="${isOpen}">${pattern(p.pattern)}<span>${esc(p.meaning)}${p.near && !p.added && !p.known ? '<i>You may already have this</i>' : ''}</span></button>${buttons}</div>${isOpen ? `
    <div class="g-in"><img src="${path(view, `/picture/${p.bubble}`)}" alt=""><div><p class="g-line" lang="ja">${mark(p.printed, p.in_line)}</p><p>“${esc(p.english.replace(/^["“]|["”]$/g, ''))}”</p><p>${esc(p.explanation)}</p><p class="g-how">${esc(p.how)}</p><p class="g-how">${p.page ? `Page ${p.page}, ` : ''}${p.uses > 1 ? `${p.uses} times in this chapter` : 'once in this chapter'}</p></div></div>
    ${p.near && !p.added && !p.known ? `<div class="g-card"><p class="g-how">Your card</p><p class="g-line" lang="ja">${esc(p.near.front)}</p><p>${esc(p.near.back)}</p></div>` : ''}` : ''}</div>`
}
function put(el, html) {
  if (!el || el.drawn === html) return
  const held = el.contains(document.activeElement) && document.activeElement
  const at = held && `[data-g="${held.dataset.g}"]${held.dataset.key ? `[data-key="${CSS.escape(held.dataset.key)}"]` : ''}${held.dataset.tab ? `[data-tab="${held.dataset.tab}"]` : ''}`
  el.innerHTML = el.drawn = html
  if (at) el.querySelector(at)?.focus({ preventScroll: true })
}
function draw() {
  if (!view?.now || side !== 'grammar') return
  const { box, now, tab, busy, last } = view
  if (now.state === 'none') return
  if (!box.querySelector('.g-list')) box.innerHTML = '<div class="g-head"></div><div class="g-list"></div><div class="goal-row"></div>'
  const says = now.state === 'working' ? (now.at || now.total ? `Claude has checked ${now.at} of ${now.of}` : "Claude is finding this chapter's grammar…") : ''
  const main = now.learn.filter((p) => p.main)
  const others = now.learn.filter((p) => !p.main)
  const head = now.total ? `<div class="words-head"><b><strong>${now.main - main.length}</strong> of ${now.main} main points known</b><span class="undo-at">${last ? undoHtml(last.pattern, `data-g="forget" data-key="${esc(last.key)}"`) : ''}</span></div>
    <div class="words-bar"><i style="width:${(1 - main.length / now.main) * 100}%"></i></div>
    <div class="words-from"><span>${says}</span><span>${[main.length ? `${main.length} to learn` : now.state === 'ready' ? 'Ready to read' : '', now.again ? `next ${now.next.length} at ${clock(now.again)}` : ''].filter(Boolean).join(', ')}</span></div>
    <div class="seasons word-groups" role="group" aria-label="Which grammar">${[['next', 'Goal', now.next.length], ['all', 'Main', main.length], ['have', 'You know', '']].map(([which, text, n]) => `<button class="${which === tab ? 'on' : ''}" aria-pressed="${which === tab}" data-g="tab" data-tab="${which}">${text}${n === '' ? '' : ` <small>${n}</small>`}</button>`).join('')}</div>` : ''
  put(box.querySelector('.g-head'), head)
  const list = tab === 'next' ? now.learn.filter((p) => now.next.includes(p.key)) : tab === 'all' ? main : [...now.have].sort((a, b) => b.main - a.main)
  const more = tab === 'all' && others.length ? `<button class="btn small g-more" data-g="more" aria-expanded="${view.more}">${view.more ? 'Hide' : 'Show'} ${others.length} that come up once or twice</button>${view.more ? others.map(row).join('') : ''}` : ''
  put(box.querySelector('.g-list'), list.length || more ? list.map(row).join('') + more
    : now.state === 'find' ? `<div class="g-find">${button('find', "Find this chapter's grammar", 'primary')}${now.off || now.problem ? `<p class="goal-note" role="status">${now.off ? 'Claude is off in Anki Card Miner' : esc(now.problem)}</p>` : ''}</div>`
      : !now.total && says ? `<p class="goal-note" role="status">${says}</p>` : '')
  const left = now.next.length
  const did = now.today ? `<span class="word-done">${icons.check}${now.today} added</span>${now.undo ? button('undo', busy === 'undo' ? 'Undoing…' : 'Undo') : ''}` : ''
  put(box.querySelector('.goal-row'), busy === 'add' ? '<button class="btn small primary" aria-disabled="true">Adding…</button>'
    : tab === 'next' ? `${did}${left && !now.again ? button('add', `Add ${left === 1 ? 'this one' : `these ${left}`}`, 'primary') : ''}` : '')
}

async function press(e) {
  const b = e.target.closest('[data-g]')
  const v = view
  if (!b || !v || b.getAttribute('aria-disabled') === 'true') return
  const { g: what, key, tab } = b.dataset
  if (what === 'tab') { v.tab = tab; v.open = null; draw(); v.box.querySelector('.g-list').scrollTop = 0; return }
  if (what === 'more') { v.more = !v.more; return draw() }
  if (what === 'open') { v.open = v.open === key ? null : key; return draw() }
  const point = v.now.learn.find((p) => p.key === key)
  v.busy = what
  if (what === 'know') { // gone from the list at once
    v.now = { ...v.now, learn: v.now.learn.filter((p) => p.key !== key), have: [...v.now.have, { ...point, known: true }] }
    v.last = { key, pattern: point.pattern }
  }
  if (what === 'forget') v.last = null
  draw()
  const reply = await api(path(v, `/${what}`), { title: v.title, key, keys: what === 'add' ? v.now.next : undefined }, { wait: 300000 }).catch((error) => ({ error: error.message }))
  v.busy = ''
  if (reply.error) toast(reply.error, 'bad')
  if (view === v) { if (reply.now) use(reply.now); else load() }
}
