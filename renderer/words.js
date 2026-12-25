// "You know 92 of 463 words" for an anime episode, with the new words to add to Anki or mark as known: on the anime's
// page and beside the picture in the player. The last count shows at once and is counted again behind it (server/words.js).
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'

const STEP = 5 // new words shown at a time
const lists = new Set() // the ones on screen: with the mini player, the page and the player can both show an episode's

// Draws into `box`, which stays hidden until there's a count. onChange(there) is told when that changes.
// Returns { refresh, has, stop }.
export function episodeWords(box, { id, episode, title, label = '', onChange = () => {} }) {
  let count = null // { total, known }
  let list = [] // the words in the order shown; ones you've dealt with keep their place, so nothing moves under the pointer
  let can = { add: false, mark: false }
  let shown = STEP
  let stopped = false
  const key = `${id}:${episode}`
  const done = new Map() // word -> { what: 'Added' | 'Known', undo }
  const busy = new Set()

  function row(w) {
    const state = done.get(w.word)
    const off = busy.has(w.word) ? 'disabled' : ''
    const buttons = state
      ? `<span class="word-done">${icons.check}${state.what}</span>${state.undo && can.mark ? `<button class="btn small" data-w="undo" data-word="${esc(w.word)}" ${off}>Undo</button>` : ''}`
      : `${can.add ? `<button class="pbtn" data-w="add" data-word="${esc(w.word)}" aria-label="Add ${esc(w.word)} to Anki" ${off}>${icons.plus}</button>` : ''}
        ${can.mark ? `<button class="pbtn" data-w="known" data-word="${esc(w.word)}" aria-label="I know ${esc(w.word)}" ${off}>${icons.check}</button>` : ''}`
    return `<div class="word-row ${state ? 'done' : ''}"><div class="word-what"><div lang="ja"><b>${esc(w.word)}</b>${w.reading && w.reading !== w.word ? `<span>${esc(w.reading)}</span>` : ''}</div>
      <small>${esc(w.meaning)}</small></div>${buttons}</div>`
  }

  function draw() {
    const there = Boolean(count?.total)
    if (box.hidden === there) { box.hidden = !there; onChange(there) }
    if (!there) { box.innerHTML = ''; return }
    let left = shown
    const rows = []
    for (const w of list) {
      if (!done.has(w.word) && left-- <= 0) break
      rows.push(row(w))
    }
    box.innerHTML = `<div class="words-head"><b>You know ${count.known} of ${count.total} words</b>${label ? `<span>${esc(label)}</span>` : ''}</div>
      <div class="words-bar"><i style="width:${(count.known / count.total) * 100}%"></i></div>
      ${rows.length ? `<div class="words-list">${rows.join('')}</div>` : ''}
      ${rows.length < list.length ? '<button class="more-btn" data-w="more">More</button>' : ''}`
  }

  function use(reply) {
    if (stopped) return
    count = reply.count && { total: reply.count.total, known: reply.count.known }
    can = { add: reply.add, mark: reply.mark }
    const words = reply.count?.words || []
    list = [...list.filter((w) => done.has(w.word)), ...words.filter((w) => !done.has(w.word))]
    draw()
  }

  async function act(what, word) {
    if (busy.has(word)) return
    busy.add(word)
    draw()
    const reply = await (what === 'add' ? api('/api/words/add', { id, episode, word, title }) : api('/api/words/known', { id, episode, word, known: what === 'known' }))
      .catch((error) => ({ error: error.message }))
    busy.delete(word)
    if (reply.error) {
      toast(reply.error, 'bad')
      if (reply.closed) can = { add: false, mark: false }
      if (!stopped) draw()
    } else for (const each of lists) if (each.key === key) each.settled(what, word, reply)
  }
  function settled(what, word, reply) {
    if (what === 'add') done.set(word, { what: 'Added', undo: false }) // Anki Card Miner can't take a card out again
    // Known already before this (changed is false): no Undo, which would make Anki Card Miner forget it.
    else if (what === 'known') done.set(word, { what: 'Known', undo: reply.changed })
    else done.delete(word)
    if (reply.count) count = reply.count
    draw()
  }

  box.onclick = (e) => {
    const b = e.target.closest('[data-w]')
    if (!b) return
    if (b.dataset.w === 'more') { shown += STEP; draw() } else act(b.dataset.w, b.dataset.word)
  }

  const from = `/api/words/${id}/${episode}`
  const refresh = () => api(`${from}/fresh`, undefined, { wait: 120000 }).then(use).catch(() => {})
  api(from).then((reply) => { if (reply.count) use(reply) }).catch(() => {}).then(() => { if (!stopped) refresh() })
  const mine = { key, settled }
  lists.add(mine)
  return { refresh, has: () => Boolean(count?.total), stop: () => { stopped = true; lists.delete(mine) } }
}
