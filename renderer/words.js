// "You know 92 of 463 words" for an anime episode, with the new words to add to Anki or mark as known: on the anime's
// page and beside the picture in the player. The last count shows at once and is counted again behind it (server/words.js).
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import * as goals from './goal.js'

const CHUNK = 60 // words drawn at a time; the next ones long before you've scrolled to them
// + and ticks go three at a time. Ones pressed meanwhile wait their turn, and are still done after the page is left.
let running = 0
const waiting = []
async function inTurn(job) {
  if (running >= 3) await new Promise((resolve) => waiting.push(resolve))
  running++
  try { return await job() } finally { running--; waiting.shift()?.() }
}
const lists = new Set() // the ones on screen: with the mini player, the page and the player can both show an episode's
// Words the goal added or took back (goal.js), in whichever lists show them. next: today's words now. Ones taken back that a
// list doesn't have, because it was opened after they were added, go back on top.
export function settle(id, part, what, words, count, next, changed = false) {
  for (const each of lists) {
    if (each.key !== `${id}:${part}`) continue
    if (what === 'undo') each.back(next)
    for (const word of words) each.settled(what, word, { count, changed })
  }
}
// The goal changed (goal.js): which tabs there are goes by it.
export function retab() { for (const each of lists) each.tabs() }
// Which lists you last left open: page (the anime's) and player. Kept with the settings, because this window's own storage
// doesn't outlive Kotatsu being closed (its address changes).
const open = {}
export const isOpen = (where) => Boolean(open[where])
export function setOpen(where, on) {
  open[where] = on
  api('/api/settings', { wordsOpen: { [where]: on } }).catch(() => {})
}
export const recall = (kept) => Object.assign(open, { ...kept, ...open }) // as the server has them, unless changed since
// Why there's no count, in the line where it would be: `unavailable` from the server (words.js and mangawords.js), and
// three of this page's own.
const WHY = {
  counting: () => 'Counting…',
  opening: () => 'Opening Anki Card Miner…',
  reading: () => 'Waiting for the Japanese subtitles',
  closed: () => 'Open Anki Card Miner to count your words',
  anki: () => 'Open Anki to count your words',
  old: () => 'Update Anki Card Miner to count your words',
  empty: (name) => `No Japanese subtitles for ${name}`,
  none: (name) => `No Japanese words in ${name}`,
  site: () => "Jimaku didn't answer",
  error: () => "Anki Card Miner couldn't count the words",
  // Only when reading a manga chapter's pages:
  loading: () => 'Anki Card Miner is still getting ready',
  reader: () => 'Read one bubble in Anki Card Miner first, then count',
  windows: () => "Windows' Japanese text reader isn't working on this PC",
  missed: (name) => `Too many pages of ${name} couldn't be read`,
  lists: () => "Jiten, which has the word list, didn't answer",
  pages: (name) => `Couldn't open the pages of ${name}`,
}
let pointer = null // where it was last seen
window.addEventListener('mousemove', (e) => { pointer = { x: e.clientX, y: e.clientY } }, true)

// The box turning up just after the page pushes everything under it down. If that's where
// the pointer is, the page scrolls by as much, so what's under the pointer stays there. Not from :hover: just after a
// scroll that still names what was there before, and the words themselves would move.
export function steady(box, change) {
  const page = pointer && box.closest?.('#page')
  const under = page && document.elementFromPoint(pointer.x, pointer.y)
  if (!under || !page.contains(under) || box.contains(under)) return change()
  const top = under.getBoundingClientRect().top
  change()
  page.scrollTop += under.getBoundingClientRect().top - top
}

// The picker at the start of the line: which episode, chapter or volume it's about. Open, it has each one's last count too.
// groups: [{ name, parts: [{ part, text }] }]. Returns set(part, count), for one counted since.
export function picker(select, id, groups, picked) {
  let counts = {}
  const option = ({ part, text }) => {
    const c = String(part) !== String(picked) && counts[part]
    return `<option value="${part}" ${String(part) === String(picked) ? 'selected' : ''}>${esc(text)}${c?.total ? ` · ${c.known} of ${c.total}` : ''}</option>`
  }
  // Never while it's open: the list would jump under the pointer.
  const draw = () => { if (document.activeElement !== select) select.innerHTML = groups.map((g) => (g.name ? `<optgroup label="${g.name}">${g.parts.map(option).join('')}</optgroup>` : g.parts.map(option).join(''))).join('') }
  select.blur()
  draw()
  const ready = api(`/api/words/${id}`).then((found) => { counts = { ...found, ...counts }; draw() }).catch(() => {})
  select.onblur = draw
  return { ready, has: (part) => Boolean(counts[part]), set: (part, count) => { counts[part] = count; draw() } }
}

// The last word marked as known, which is gone from the list by then.
export const undoHtml = (word, more = 'data-w="undo"') => (word ? `<button class="btn small words-undo" ${more} data-word="${esc(word)}">Undo<span lang="ja">${esc(word)}</span></button>` : '')
// View in Anki, on a word that was added: Anki opens on its card.
export const viewHtml = (word, more = 'data-w="view"') => `<button class="pbtn" ${more} data-word="${esc(word)}" title="View in Anki" aria-label="View ${esc(word)} in Anki">${icons.out}</button>`
export async function viewCard(id, episode, word) {
  const reply = await api('/api/words/view', { id, episode, word }).catch((error) => ({ error: error.message }))
  if (reply.error) toast(reply.error, 'bad')
}

// The line saying why there's no count, with Open when Anki Card Miner is closed and was found on this PC. While that or
// Anki is closed it's looked for again by itself, so the count comes once it's open. Used for an episode here and for a
// manga chapter (mangawords.js).
// why(): the reason now, a key of WHY. draw(): what the line says has changed. retry(): count again. switchedOff():
// Japanese words has been switched off. Returns { line, use, open, again, stop }.
export function reasons(box, { why, draw, retry, switchedOff }) {
  const left = new AbortController()
  let canOpen = false // Anki Card Miner was found on this PC
  let opening = 0 // when Open was pressed
  let timer = null
  let checking = false
  const stop = () => { clearTimeout(timer); left.abort() }
  const waits = () => !left.signal.aborted && (why() === 'closed' || why() === 'anki')
  // Only while this is really on screen: not in a minimised window, a closed panel, or on the page behind the player or
  // the manga reader.
  const showing = () => !document.hidden && box.getClientRects().length > 0 && (Boolean(box.closest('.player, .reader')) || !document.querySelector('.player:not(.mini), .reader'))
  function again() {
    clearTimeout(timer)
    if (waits()) timer = setTimeout(check, why() === 'anki' ? 5000 : 2000)
  }
  async function check() {
    if (!waits() || checking) return
    if (!showing()) return again()
    checking = true
    try {
      if (why() === 'closed') {
        const reply = await api('/api/words/ready', undefined, { until: left.signal }).catch(() => ({}))
        if (!waits()) return
        if (reply.off) { stop(); return switchedOff() }
        if (!reply.open) {
          if (opening && Date.now() - opening > 60000) { opening = 0; draw() } // it never came up: the button again
          return again()
        }
        opening = 0
      }
      await retry()
    } finally { checking = false }
  }
  window.addEventListener('visibilitychange', check, { signal: left.signal })
  return {
    line(name, label) {
      const say = WHY[why() === 'closed' && opening ? 'opening' : why()] || WHY.error
      return `<div class="words-head words-why" role="status"><b>${esc(say(name))}</b>${why() === 'closed' && canOpen && !opening ? '<button class="btn small" data-w="open">Open</button>' : ''}${label ? `<span>${esc(label)}</span>` : ''}</div>`
    },
    // A new answer from the server, once why() goes by it.
    use(reply) {
      canOpen = Boolean(reply.canOpen)
      if (why() !== 'closed') opening = 0
    },
    async open() {
      opening = Date.now()
      draw()
      const reply = await api('/api/words/open-miner', {}).catch((error) => ({ error: error.message }))
      if (!reply.error) return
      toast(reply.error, 'bad')
      opening = 0
      if (!left.signal.aborted) draw()
    },
    again,
    stop,
  }
}

// Draws into `box`: the count, or the line saying why there isn't one. Hidden while Japanese words is off. onChange(there)
// is told when that changes. coming(): whether Japanese subtitles are still being read from the video.
// folds: the count is one slim line, and pressing it opens and closes the list under it.
// For a counted manga chapter (mangawords.js) `episode` is the chapter's number ('v3' for a volume), and `name` what a line
// calls it. goal: it can be set as the goal (goal.js), above its words.
// big: the pane on an anime's or a manga's page: large words with their reading on top, and `label` under the count.
// onCount({ total, known }): each time there's a new count. Returns { refresh, has, stop }.
export function episodeWords(box, { id, episode, title, name = `episode ${episode}`, label = '', folds = false, goal = false, big = false, onChange = () => {}, onCount = () => {}, coming = () => false }) {
  let count = null // { total, known, about }
  let list = [] // the words in the order shown. One marked as known isn't drawn any more, but keeps its place for Undo
  let can = { add: false, mark: false }
  let picked = null // the tab pressed: 'today' (the goal's words), 'every', or 'own' for the words only this manga has
  let shown = CHUNK // words asked for
  let rows = [] // the ones drawn, each as its HTML
  const left = new AbortController() // stops waiting for a count: each one waiting holds one of the page's six connections
  let stopped = false
  let tells = false // Japanese words is on, so there's always a count or a reason
  let why = null // a key of WHY
  let off = false // switched off in Settings: nothing more is asked
  const key = `${id}:${episode}`
  const done = new Map() // word -> { what: 'Added' | 'Known', undo }
  const busy = new Set()
  const going = new Set() // being marked as known: gone from the list already

  const grid = () => box.querySelector('.words-list')
  // A manga's own words are listed apart from the everyday ones, once there are any. The goal's own list has today's first.
  const shows = (w) => !going.has(w.word) && done.get(w.word)?.what !== 'Known'
  const open = (w) => shows(w) && !done.has(w.word)
  const owns = () => list.filter((w) => w.own && open(w)).length
  const split = () => list.some((w) => w.own)
  function tabs() {
    const today = goal && goals.isGoal(id, episode)
    return [...(today ? [['today', 'Today', goals.todays()]] : []),
      ...(today || split() ? [['every', split() ? 'Everyday' : 'All', list.filter((w) => !w.own && open(w)).length]] : []),
      ...(split() ? [['own', 'Only here', owns()]] : [])]
  }
  const tab = () => { const all = tabs(); return (all.find(([which]) => which === picked) || all[0])?.[0] }
  const inView = () => list.filter((w) => shows(w) && (!split() || Boolean(w.own) === (tab() === 'own')))
  function groups() {
    const at = box.querySelector('.word-groups')
    if (!at) return
    const now = tab()
    if (goal) box.dataset.tab = now
    const html = tabs().map(([which, text, n]) => `<button class="${which === now ? 'on' : ''}" aria-pressed="${which === now}" data-w="group" data-tab="${which}">${text} <small>${n}</small></button>`).join('')
    if ((at.drawn || '') === html) return
    const held = at.contains(document.activeElement) && document.activeElement.dataset.tab
    at.innerHTML = at.drawn = html
    if (held) at.querySelector(`[data-tab="${held}"]`)?.focus({ preventScroll: true })
  }
  function undo() {
    const at = box.querySelector('.undo-at')
    const last = can.mark && [...done].filter(([word, d]) => d.what === 'Known' && d.undo && !busy.has(word)).at(-1)?.[0]
    const html = undoHtml(last)
    if (at && (at.drawn || '') !== html) at.innerHTML = at.drawn = html
  }
  function row(w) {
    const state = done.get(w.word)
    const off = busy.has(w.word) ? 'aria-disabled="true"' : ''
    const buttons = state
      ? `<span class="word-done">${icons.check}${state.what}</span>${state.what === 'Added' ? viewHtml(w.word) : ''}${state.undo && can.mark ? `<button class="btn small" data-w="undo" data-word="${esc(w.word)}" ${off}>Undo</button>` : ''}`
      : `${can.add ? `<button class="pbtn" data-w="add" data-word="${esc(w.word)}" aria-label="Add ${esc(w.word)} to Anki" ${off}>${icons.plus}</button>` : ''}
        ${can.mark ? `<button class="pbtn" data-w="known" data-word="${esc(w.word)}" aria-label="I know ${esc(w.word)}" ${off}>${icons.check}</button>` : ''}`
    return `<div class="word-row ${state ? 'done' : ''}"><div class="word-what"><div lang="ja">${big && w.reading && w.reading !== w.word ? `<b><ruby>${esc(w.word)}<rt>${esc(w.reading)}</rt></ruby></b>` : `<b>${esc(w.word)}</b>${w.reading && w.reading !== w.word ? `<span>${esc(w.reading)}</span>` : ''}`}</div>
      <small>${esc(w.meaning)}</small></div>${buttons}</div>`
  }

  function redraw() {
    const counted = Boolean(count?.total)
    const there = counted || (tells && Boolean(why))
    if (box.hidden === there) { box.hidden = !there; onChange(there) }
    if (!there) { box.innerHTML = ''; return }
    if (!counted) {
      box.innerHTML = reason.line(name, label)
      rows = []
      return
    }
    if (folds) box.classList.toggle('folded', !isOpen('page'))
    // Made once. After that only what changed is drawn again: the list stays where it's scrolled to, the keyboard where it
    // is, and a press on one word isn't lost because another was just added.
    if (!box.querySelector('.words-bar') || Boolean(grid()) !== list.length > 0) {
      const head = '<b></b>'
      const bar = '<div class="words-bar"><i style="width:0"></i></div>'
      const line = `${head}${bar}<span>${esc(label)}</span>`
      box.innerHTML = `${!folds ? `<div class="words-head">${head}<span class="undo-at"></span></div>${bar}${big ? `<div class="words-from"><span>${esc(label)}</span>${goal ? goals.leftHtml(id, episode) : ''}</div>` : ''}`
        : list.length ? `<button class="words-head" data-w="fold" aria-expanded="${isOpen('page')}">${line}<i class="chev">${icons.back}</i></button>`
        : `<div class="words-head">${line}</div>`}
        <div class="seasons word-groups" role="group" aria-label="Which words"></div>${goal ? goals.checkHtml(id, episode) : ''}${list.length ? '<div class="words-list"></div>' : ''}${goal ? goals.rowHtml(id, episode, title) : ''}`
      rows = []
      if (goal) goals.paint()
      grid()?.addEventListener('scroll', more)
      grid()?.addEventListener('focusin', more) // Tab can run ahead of the scrolling
    }
    const said = box.querySelector('.words-head b')
    const total = count.total - owns()
    const what = split() ? 'everyday words' : 'words'
    if (big) said.innerHTML = `<strong>${count.about ? 'About ' : ''}${count.known}</strong> of ${total} words known`
    else said.textContent = `You know ${count.about ? 'about ' : ''}${count.known} of ${total} ${what}`
    box.querySelector('.words-bar i').style.width = `${(count.known / Math.max(total, 1)) * 100}%`
    if (goal) goals.paintLeft(box, list.filter((w) => !w.skip && open(w)).length)
    groups()
    undo()
    if (list.length) drawRows()
    onCount({ total: count.total, known: count.known })
  }

  function drawRows() {
    const at = grid()
    const want = inView().slice(0, shown).map(row)
    const elements = at.children
    let refocus = null
    want.forEach((html, i) => {
      if (i >= rows.length || html === rows[i]) return
      const focused = elements[i].contains(globalThis.document?.activeElement) ? document.activeElement.dataset.w : null
      elements[i].outerHTML = html
      if (focused) refocus = () => (at.children[i].querySelector(`[data-w="${focused}"]`) || at.children[i].querySelector('button'))?.focus({ preventScroll: true })
    })
    for (let i = rows.length - 1; i >= want.length; i--) at.children[i].remove()
    if (want.length > rows.length) at.insertAdjacentHTML('beforeend', want.slice(rows.length).join(''))
    rows = want
    refocus?.() // last: it sets off more(), which draws from `rows`
  }
  function more() {
    const at = grid()
    if (!at || rows.length >= inView().length || at.scrollHeight - at.scrollTop - at.clientHeight > 2000) return
    shown += CHUNK
    drawRows()
  }
  // How many words are on screen or above it. None while the list is folded or its panel closed.
  function seen() {
    const at = grid()
    if (!at || (folds && !isOpen('page'))) return 0
    const elements = [...at.children]
    const below = elements.findIndex((e) => e.offsetTop - elements[0].offsetTop >= at.scrollTop + at.clientHeight)
    return below < 0 ? elements.length : below
  }

  function use(reply) {
    if (stopped) return
    count = reply.count && { total: reply.count.total, known: reply.count.known, about: reply.count.about }
    can = { add: reply.add, mark: reply.mark }
    why = reply.unavailable || (reply.count && !reply.count.total ? 'none' : null)
    if ((why === 'empty' || why === 'site') && coming()) why = 'reading'
    reason.use(reply)
    const words = reply.count?.words || []
    // The rows on screen stay exactly where they are: + makes a card, so a new count must never put another word under
    // the pointer. One the new count doesn't have is known by now (its card was made elsewhere, say). The rest follow,
    // in the new order.
    const visible = new Set(inView().slice(0, seen()))
    const onScreen = list.filter((w) => visible.has(w) || done.has(w.word) || busy.has(w.word)) // and ones dealt with further down
    const known = new Set(words.map((w) => w.word))
    if (count) for (const w of onScreen) if (!known.has(w.word) && !done.has(w.word) && !busy.has(w.word)) done.set(w.word, { what: 'Known', undo: false })
    const kept = new Set(onScreen.map((w) => w.word))
    list = [...onScreen, ...words.filter((w) => !kept.has(w.word))]
    draw()
    reason.again()
  }

  const draw = () => steady(box, redraw)
  const reason = reasons(box, { why: () => why, draw, retry: refresh, switchedOff: () => { off = true; tells = false; draw() } })

  async function act(what, word) {
    if (busy.has(word)) return
    busy.add(word)
    if (what === 'known') going.add(word)
    draw()
    const reply = await inTurn(() => what === 'add' ? api('/api/words/add', { id, episode, word, title })
      : what === 'undo' && done.get(word)?.what === 'Added' ? api('/api/words/add-undo', { id, episode, word })
      : api('/api/words/known', { id, episode, word, known: what === 'known' }))
      .catch((error) => ({ error: error.message }))
    busy.delete(word)
    going.delete(word)
    if (reply.error) {
      // Closed with several waiting: said once.
      if (!reply.closed || can.add || can.mark) toast(reply.error, 'bad')
      if (reply.closed) {
        can = { add: false, mark: false }
        if (tells && !why) { why = 'closed'; reason.again() }
      }
      if (!stopped) draw()
      return
    }
    for (const each of lists) if (each.key === key) each.settled(what, word, reply)
    if (goal) goals.load()
  }
  function settled(what, word, reply) {
    if (what === 'add') done.set(word, { what: 'Added', undo: true })
    // Known already before this (changed is false): no Undo, which would make Anki Card Miner forget it.
    else if (what === 'known') { done.delete(word); done.set(word, { what: 'Known', undo: reply.changed }) } // the last one last
    else done.delete(word)
    if (reply.count) count = reply.count
    draw()
  }

  box.onclick = (e) => {
    const b = e.target.closest('[data-w]')
    if (!b) return
    if (b.dataset.w === 'open') reason.open()
    else if (b.dataset.w === 'view') viewCard(id, episode, b.dataset.word)
    else if (b.dataset.w === 'group') {
      picked = b.dataset.tab
      shown = CHUNK
      if (grid()) grid().scrollTop = 0
      draw()
    } else if (b.dataset.w === 'fold') {
      // Only shown or hidden, not drawn again: the line pressed stays put, and keeps the keyboard.
      setOpen('page', !isOpen('page'))
      box.classList.toggle('folded', !isOpen('page'))
      b.setAttribute('aria-expanded', String(isOpen('page')))
    } else act(b.dataset.w, b.dataset.word)
  }

  const from = `/api/words/${id}/${episode}`
  function refresh() {
    if (off) return
    if (!count?.total && why !== 'anki') { why = 'counting'; draw() }
    return api(`${from}/fresh`, undefined, { wait: 120000, until: left.signal }).then(use).catch(() => { if (!stopped) { why = 'error'; draw() } })
  }
  api(from).then((reply) => { off = Boolean(reply.off); tells = reply.off === false; recall(reply.open); if (reply.count) use(reply) }).catch(() => {}).then(() => { if (!stopped) refresh() })
  const back = (words) => { const have = new Set(list.map((w) => w.word)); list = [...words.filter((w) => !have.has(w.word)), ...list] }
  const mine = { key, settled, back, tabs: () => { if (goal && count?.total && !stopped) { groups(); if (grid()) drawRows() } } }
  lists.add(mine)
  return { refresh, has: () => Boolean(count?.total), stop: () => { stopped = true; reason.stop(); left.abort(); lists.delete(mine) } }
}
