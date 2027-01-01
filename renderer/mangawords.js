// "You know about 33 of 93 words" for a Japanese manga chapter: on the manga's page and beside the pages in the reader.
// Its pages are only read when you press Count words (server/mangawords.js). Once counted, it's the same line and list as
// an anime episode's (words.js).
import { api, esc, toast } from './app.js'
import { icons } from './icons.js'
import * as goals from './goal.js'
import { episodeWords, reasons, recall, steady } from './words.js'

// Counts under way. The page and the reader share one for the same chapter, so it holds one of the window's six connections,
// however many places show it. It ends when Stop is pressed, or once the chapter's pages have been left.
const jobs = new Map() // chapter -> { id, chapter, quiet, page, of, waiting, loading, part, parts, seen, title, left }
const wanted = new Set() // chapters to make the goal once they're counted, pressed before that
const views = new Set()
const isVolume = (part) => String(part).startsWith('v')
const showing = (key) => [...views].filter((v) => v.key === key)

// quiet: looking whether Anki is open yet, which asks nothing of the pages: the line saying it's closed stays meanwhile.
function start(key, id, chapter, title, quiet = false) {
  if (jobs.has(key)) {
    if (!quiet) jobs.get(key).quiet = false
    for (const v of showing(key)) v.draw()
    return
  }
  const job = { id, chapter, title, quiet, page: 0, of: 0, waiting: false, loading: false, seen: '', left: new AbortController() }
  jobs.set(key, job)
  follow(key, job)
  for (const v of showing(key)) v.draw()
}
// Asks again as soon as it's answered: each ask waits on the server for something new, 20 seconds at most, and the count
// goes on for as long as they come. No timers between them, which a minimised window runs only once a minute.
async function follow(key, job) {
  for (let failed = 0; ;) {
    let now
    try {
      now = await api(`/api/manga/${job.id}/words`, { chapter: job.chapter, lang: 'ja', seen: job.seen }, { until: job.left.signal })
      failed = 0
    } catch {
      if (jobs.get(key) !== job) return // stopped
      if (++failed < 3) { await new Promise((resolve) => setTimeout(resolve, 300)); continue }
      now = { reply: { unavailable: 'error' } }
    }
    if (jobs.get(key) !== job) return
    if (now.reply) {
      jobs.delete(key)
      const count = now.reply.count
      if (count?.total && !now.reply.unavailable && wanted.delete(key)) {
        await goals.set(job.id, job.chapter, job.title)
        if (!showing(key).length) toast(`${goals.partName(job.chapter)} of ${job.title} is your goal now`)
      } else if (isVolume(job.chapter) && count?.total && !showing(key).length) toast(`${job.title}, volume ${job.chapter.slice(1)}: you know about ${count.known} of ${count.total} words`)
      for (const v of showing(key)) v.done(now.reply)
      return
    }
    Object.assign(job, now)
    for (const v of showing(key)) v.draw()
  }
}
function stop(key) {
  const job = jobs.get(key)
  if (!job) return
  jobs.delete(key)
  wanted.delete(key)
  job.left.abort()
  api(`/api/manga/${job.id}/words/stop`, { chapter: job.chapter }).catch(() => {})
  for (const v of showing(key)) v.draw()
}
// No place shows it any more. Still on the manga's own address, with nothing drawn yet, it's only the reader being closed:
// the page is being drawn again, however long the site takes, and the count goes on there. Otherwise it was left.
function dropped(key, since = Date.now()) {
  const job = jobs.get(key)
  if (!job || showing(key).length) return
  if (isVolume(job.chapter) || wanted.has(key)) return // many minutes: it goes on while you do something else, until Stop
  if (views.size || location.hash.split('?')[0] !== `#/manga/${job.id}` || Date.now() - since > 60000) return stop(key)
  setTimeout(dropped, 250, key, since)
}

// Draws into `box`. folds: the manga's page, with one slim line and its own Count words button (`button`). Otherwise the
// reader's panel, which has the button in it. chapter: its number, or 'v3' for a volume. now: counted without waiting for a
// press, unless it was before. big, onCount: as in words.js. onChange(true) once it's known that Japanese words is on.
// Returns { stop }.
export function chapterWords(box, { id, chapter, title, label = '', folds = false, button = null, now = false, big = false, onChange = () => {}, onCount = () => {} }) {
  const key = `${id}:${chapter}`
  const name = isVolume(chapter) ? `volume ${chapter.slice(1)}` : `chapter ${chapter}`
  let on = false
  let why = null
  let list = null // the counted chapter's words, once there are any
  let stopped = false
  let drawn = null
  const put = (html) => { if (html !== drawn) box.innerHTML = drawn = html } // only when it changed, so its buttons keep the keyboard
  box.hidden = true
  box.innerHTML = ''
  box.classList.remove('folded')
  delete box.dataset.missed
  if (button) button.hidden = true

  const draw = () => steady(box, redraw)
  function redraw() {
    if (stopped || !on || list) return
    let job = jobs.get(key)
    if (job?.quiet && !job.of && why) job = null
    if (button) button.hidden = Boolean(job)
    const said = label ? `<span>${esc(label)}</span>` : ''
    if (job) {
      why = null
      const page = Math.min(job.page + 1, job.of)
      const text = `${job.waiting ? 'Waiting, something is full screen' : job.loading ? 'Anki Card Miner is getting ready' : 'Counting words'}${job.parts > 1 ? `, chapter ${job.part} of ${job.parts}` : ''}${job.of ? `, page ${page} of ${job.of}` : ''}`
      const bar = '<div class="words-bar"><i style="width:0"></i></div>'
      const end = '<button class="btn small" data-w="stop">Stop</button>'
      put(folds ? `<div class="words-head words-count"><b></b>${bar}${said}${end}</div>` : `<div class="words-head words-count"><b></b>${end}</div>${bar}`)
      box.querySelector('b').textContent = text
      box.querySelector('.words-bar i').style.width = `${job.of ? (((job.part || 1) - 1 + page / job.of) / (job.parts || 1)) * 100 : 0}%`
    } else {
      put(`${why ? reason.line(name, label) : ''}
        ${folds || why === 'none' ? '' : `<div class="count-do">${big ? '<button class="btn primary" data-w="goal">Set as goal</button>' : ''}<button class="btn" data-w="count">${icons.words}Count words</button></div>`}`)
      if (button) button.hidden = why === 'none'
    }
    box.hidden = folds && !job && !why
    box.onclick = (e) => {
      const what = e.target.closest('[data-w]')?.dataset.w
      if (what === 'stop') stop(key)
      else if (what === 'count') start(key, id, chapter, title)
      else if (what === 'goal') { wanted.add(key); start(key, id, chapter, title) }
      else if (what === 'open') reason.open()
    }
  }
  function switchedOff() {
    on = false
    why = null
    box.hidden = true
    if (button) button.hidden = true
  }
  // This chapter's count was asked for, so once Anki Card Miner or Anki is open it goes on by itself.
  const reason = reasons(box, { why: () => why, draw, retry: () => start(key, id, chapter, title, why === 'anki'), switchedOff })

  function showList({ missed = 0, from = '' }) {
    reason.stop() // the list looks by itself
    if (button) button.hidden = true
    // Pages it had to leave out: beside the chapter on the page's line, and under the count in the panel (style.css).
    const source = folds || big ? (from ? `Words from ${from}` : 'Read from its pages') : ''
    const less = missed ? `${missed} page${missed === 1 ? '' : 's'} couldn't be read` : ''
    if (less && !folds && !big) box.dataset.missed = less
    // Counted just now: its line stays until the count takes its place, so nothing under it jumps.
    const line = box.hidden ? '' : box.querySelector('b')?.textContent
    box.innerHTML = line ? `<div class="words-head"><b>${esc(line)}</b>${label ? `<span>${esc(label)}</span>` : ''}</div>` : ''
    box.hidden = !line
    list = episodeWords(box, { id, episode: chapter, title, name, label: [label, source, less].filter(Boolean).join(', '), folds, big, goal: true, onCount })
  }
  function done(reply) {
    if (stopped || list) return
    if (reply.off) return switchedOff() // meanwhile
    if (reply.count?.total) return showList(reply.count)
    why = reply.unavailable || (reply.count ? 'none' : 'error')
    reason.use(reply)
    draw()
    reason.again()
  }

  const mine = { key, draw, done }
  views.add(mine)
  if (button) button.onclick = () => start(key, id, chapter, title)
  api(`/api/words/${id}/${chapter}`).then((reply) => {
    if (stopped) return
    recall(reply.open)
    if (reply.off) return
    on = true
    if (reply.count?.total) showList(reply.count)
    else {
      if (reply.count) why = 'none'
      if (now && !why && !jobs.has(key)) start(key, id, chapter, title)
      draw()
    }
    onChange(true)
  }).catch(() => {})

  return {
    key,
    stop: () => {
      stopped = true
      views.delete(mine)
      reason.stop()
      list?.stop()
      setTimeout(dropped, 0, key) // once whatever takes its place has had its turn
    },
  }
}
