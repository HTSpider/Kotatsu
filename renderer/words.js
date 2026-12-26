// "You know 92 of 463 words" for an anime episode, with the new words to add to Anki or mark as known: on the anime's
// page and beside the picture in the player. The last count shows at once and is counted again behind it (server/words.js).
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'

const STEP = 5 // rows of new words shown at a time
const lists = new Set() // the ones on screen: with the mini player, the page and the player can both show an episode's
// Which lists you last left open: page (the anime's) and player. Kept with the settings, because this window's own storage
// doesn't outlive Kotatsu being closed (its address changes).
const open = {}
export const isOpen = (where) => Boolean(open[where])
export function setOpen(where, on) {
  open[where] = on
  api('/api/settings', { wordsOpen: { [where]: on } }).catch(() => {})
}
// Why there's no count, in the line where it would be: `unavailable` from the server (words.js), and three of this page's own.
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
}
let pointer = null // where it was last seen
window.addEventListener('mousemove', (e) => { pointer = { x: e.clientX, y: e.clientY } }, true)

// Draws into `box`: the count, or the line saying why there isn't one. Hidden while Japanese words is off. onChange(there)
// is told when that changes. coming(): whether Japanese subtitles are still being read from the video.
// folds: the count is one slim line, and pressing it opens and closes the list under it.
// Returns { refresh, has, stop }.
export function episodeWords(box, { id, episode, title, label = '', folds = false, onChange = () => {}, coming = () => false }) {
  let count = null // { total, known }
  let list = [] // the words in the order shown; ones you've dealt with keep their place, so nothing moves under the pointer
  let can = { add: false, mark: false }
  let shown = STEP // rows asked for
  let extra = 0 // words to do on top of those (see settled)
  let columns = 1
  let drawn = 0 // words on screen
  const left = new AbortController() // stops waiting for a count: each one waiting holds one of the page's six connections
  let stopped = false
  let tells = false // Japanese words is on, so there's always a count or a reason
  let why = null // a key of WHY
  let canOpen = false // Anki Card Miner was found on this PC
  let opening = 0 // when Open was pressed
  let timer = null
  let checking = false
  const key = `${id}:${episode}`
  const done = new Map() // word -> { what: 'Added' | 'Known', undo }
  const busy = new Set()

  // Words side by side, as the stylesheet has room for: up to three on the page, one in the player. Hidden: as before.
  function across() {
    const grid = box.querySelector('.words-list')
    return grid?.clientWidth ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : columns
  }

  function row(w, first) {
    const state = done.get(w.word)
    const off = busy.has(w.word) ? 'disabled' : ''
    const buttons = state
      ? `<span class="word-done">${icons.check}${state.what}</span>${state.undo && can.mark ? `<button class="btn small" data-w="undo" data-word="${esc(w.word)}" ${off}>Undo</button>` : ''}`
      : `${can.add ? `<button class="pbtn" data-w="add" data-word="${esc(w.word)}" aria-label="Add ${esc(w.word)} to Anki" ${off}>${icons.plus}</button>` : ''}
        ${can.mark ? `<button class="pbtn" data-w="known" data-word="${esc(w.word)}" aria-label="I know ${esc(w.word)}" ${off}>${icons.check}</button>` : ''}`
    return `<div class="word-row ${state ? 'done' : ''} ${first ? 'word-first' : ''}"><div class="word-what"><div lang="ja"><b>${esc(w.word)}</b>${w.reading && w.reading !== w.word ? `<span>${esc(w.reading)}</span>` : ''}</div>
      <small>${esc(w.meaning)}</small></div>${buttons}</div>`
  }

  function redraw() {
    const counted = Boolean(count?.total)
    const there = counted || (tells && Boolean(why))
    if (box.hidden === there) { box.hidden = !there; onChange(there) }
    if (!there) { box.innerHTML = ''; return }
    if (!counted) {
      const say = WHY[why === 'closed' && opening ? 'opening' : why] || WHY.error
      box.innerHTML = `<div class="words-head words-why" role="status"><b>${esc(say(`episode ${episode}`))}</b>${why === 'closed' && canOpen && !opening ? '<button class="btn small" data-w="open">Open</button>' : ''}${label ? `<span>${esc(label)}</span>` : ''}</div>`
      drawn = 0
      return
    }
    if (!box.querySelector('.words-list')) box.innerHTML = '<div class="words-list"></div>'
    columns = across()
    // Whole rows, and never fewer words than there were: none leaves the screen on Undo or in a narrower window.
    let left = shown * columns + extra
    const rows = []
    for (const w of list) {
      if (!done.has(w.word) && left-- <= 0 && rows.length >= drawn && rows.length % columns === 0) break
      rows.push(row(w, rows.length < columns))
    }
    drawn = rows.length
    if (folds) box.classList.toggle('folded', !isOpen('page'))
    const head = `<b>You know ${count.known} of ${count.total} words</b>`
    const bar = `<div class="words-bar"><i style="width:${(count.known / count.total) * 100}%"></i></div>`
    const line = `${head}${bar}<span>${esc(label)}</span>`
    box.innerHTML = `${!folds ? `<div class="words-head">${head}</div>${bar}`
      : rows.length ? `<button class="words-head" data-w="fold" aria-expanded="${isOpen('page')}">${line}<i class="chev">${icons.back}</i></button>`
      : `<div class="words-head">${line}</div>`}
      ${rows.length ? `<div class="words-list">${rows.join('')}</div>` : ''}
      ${rows.length < list.length ? '<button class="more-btn" data-w="more">More</button>' : ''}`
  }

  function use(reply) {
    if (stopped) return
    count = reply.count && { total: reply.count.total, known: reply.count.known }
    can = { add: reply.add, mark: reply.mark }
    why = reply.unavailable || (reply.count && !reply.count.total ? 'none' : null)
    if ((why === 'empty' || why === 'site') && coming()) why = 'reading'
    canOpen = Boolean(reply.canOpen)
    if (why !== 'closed') opening = 0
    const words = reply.count?.words || []
    // The rows on screen stay exactly where they are: + makes a card, so a new count must never put another word under
    // the pointer. One the new count doesn't have is known by now (its card was made elsewhere, say). The rest follow,
    // in the new order.
    const onScreen = list.slice(0, drawn)
    const known = new Set(words.map((w) => w.word))
    if (count) for (const w of onScreen) if (!known.has(w.word) && !done.has(w.word) && !busy.has(w.word)) done.set(w.word, { what: 'Known', undo: false })
    const kept = new Set(onScreen.map((w) => w.word))
    list = [...onScreen, ...words.filter((w) => !kept.has(w.word))]
    draw()
    again()
  }

  // Anki Card Miner or Anki closed: looked for again by itself, so the count comes once it's open. Only while this is
  // really on screen: not in a minimised window, a closed panel, or on the page behind the player.
  const showing = () => !document.hidden && box.getClientRects().length > 0 && (Boolean(box.closest('.player')) || !document.querySelector('.player:not(.mini)'))
  function again() {
    clearTimeout(timer)
    if (!stopped && !off && (why === 'closed' || why === 'anki')) timer = setTimeout(check, why === 'anki' ? 5000 : 2000)
  }
  async function check() {
    if (stopped || off || checking || (why !== 'closed' && why !== 'anki')) return
    if (!showing()) return again()
    checking = true
    try {
      if (why === 'closed') {
        const reply = await api('/api/words/ready', undefined, { until: left.signal }).catch(() => ({}))
        if (stopped) return
        if (reply.off) { off = true; tells = false; return draw() }
        if (!reply.open) {
          if (opening && Date.now() - opening > 60000) { opening = 0; draw() } // it never came up: the button again
          return again()
        }
        opening = 0
      }
      await refresh()
    } finally { checking = false }
  }
  window.addEventListener('visibilitychange', check, { signal: left.signal })
  async function openMiner() {
    opening = Date.now()
    draw()
    const reply = await api('/api/words/open-miner', {}).catch((error) => ({ error: error.message }))
    if (!reply.error) return
    toast(reply.error, 'bad')
    opening = 0
    if (!stopped) draw()
  }

  // The box turning up a few seconds after the page, or growing by a row, pushes everything under it down. If that's where
  // the pointer is, the page scrolls by as much, so what's under the pointer stays there. Not from :hover: just after a
  // scroll that still names what was there before, and the words themselves would move.
  function draw() {
    const page = pointer && box.closest?.('#page')
    const under = page && document.elementFromPoint(pointer.x, pointer.y)
    if (!under || !page.contains(under) || box.contains(under)) return redraw()
    const top = under.getBoundingClientRect().top
    redraw()
    page.scrollTop += under.getBoundingClientRect().top - top
  }

  async function act(what, word) {
    if (busy.has(word)) return
    busy.add(word)
    draw()
    const reply = await (what === 'add' ? api('/api/words/add', { id, episode, word, title })
      : what === 'undo' && done.get(word)?.what === 'Added' ? api('/api/words/add-undo', { id, episode, word })
      : api('/api/words/known', { id, episode, word, known: what === 'known' }))
      .catch((error) => ({ error: error.message }))
    busy.delete(word)
    if (reply.error) {
      toast(reply.error, 'bad')
      if (reply.closed) can = { add: false, mark: false }
      if (!stopped) draw()
    } else for (const each of lists) if (each.key === key) each.settled(what, word, reply)
  }
  function settled(what, word, reply) {
    if (what === 'add') done.set(word, { what: 'Added', undo: true })
    // Known already before this (changed is false): no Undo, which would make Anki Card Miner forget it.
    else if (what === 'known') done.set(word, { what: 'Known', undo: reply.changed })
    // One more to do: the last row stays, or a list scrolled to its end would slide down under the pointer.
    else if (done.delete(word)) extra++
    if (reply.count) count = reply.count
    draw()
  }

  box.onclick = (e) => {
    const b = e.target.closest('[data-w]')
    if (!b) return
    if (b.dataset.w === 'open') openMiner()
    else if (b.dataset.w === 'fold') {
      // Only shown or hidden, not drawn again: the line pressed stays put, and keeps the keyboard.
      setOpen('page', !isOpen('page'))
      box.classList.toggle('folded', !isOpen('page'))
      b.setAttribute('aria-expanded', String(isOpen('page')))
    } else if (b.dataset.w === 'more') { shown += STEP; draw() } else act(b.dataset.w, b.dataset.word)
  }

  window.addEventListener('resize', () => { if (across() !== columns) draw() }, { signal: left.signal })

  const from = `/api/words/${id}/${episode}`
  let off = false // switched off in Settings: nothing more is asked
  function refresh() {
    if (off) return
    if (!count?.total && why !== 'anki') { why = 'counting'; draw() }
    return api(`${from}/fresh`, undefined, { wait: 120000, until: left.signal }).then(use).catch(() => { if (!stopped) { why = 'error'; draw() } })
  }
  api(from).then((reply) => { off = Boolean(reply.off); tells = reply.off === false; Object.assign(open, { ...reply.open, ...open }); if (reply.count) use(reply) }).catch(() => {}).then(() => { if (!stopped) refresh() })
  const mine = { key, settled }
  lists.add(mine)
  return { refresh, has: () => Boolean(count?.total), stop: () => { stopped = true; clearTimeout(timer); left.abort(); lists.delete(mine) } }
}
