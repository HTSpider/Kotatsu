// What an anime's page and a manga's page share: the banner with its name and buttons, the … menus, the Words pane on the
// right, and "31% known" under each episode or volume.
import { api, bg, current, esc, trailerFrame } from './app.js'
import { icons } from './icons.js'

// meta: short facts in one line. about: HTML shown under the description once it's opened. side: HTML on the right.
export function titleHero({ name, poster, background, meta, description, about, actions, side = '' }) {
  current.slides = null
  return `<section class="t-hero flat" ${bg(background || poster)}>
    <button class="back" data-action="back" aria-label="Back">${icons.back}</button>
    <div class="t-top"><div class="cover" ${bg(poster)}></div>
      <div class="t-name"><h1>${esc(name)}</h1>
        <div class="t-meta">${meta.filter(Boolean).join('')}</div>
        <div class="t-about">${description ? `<p>${esc(description)}</p>` : ''}${about}</div>${about || (description || '').length > 150 ? '<button class="more-btn" data-action="more">More</button>' : ''}
        <div class="buttons t-acts">${actions}</div></div>
      ${side ? `<div class="t-side">${side}</div>` : ''}</div>
  </section>`
}
export const fact = (text) => (text ? `<span>${esc(text)}</span>` : '')

// A … button and what it opens.
export const menu = (label, inside, kind = 'btn icon', id = '') => `<div class="pop-wrap" ${id ? `id="${id}"` : ''} ${inside ? '' : 'hidden'}><button class="${kind}" data-action="pop" aria-haspopup="true" aria-expanded="false" aria-label="${esc(label)}" title="${esc(label)}">${icons.more}</button><div class="pop" hidden>${inside}</div></div>`
const openPops = () => document.querySelectorAll('.pop:not([hidden])')
function close(pop) {
  pop.hidden = true
  pop.classList.remove('up', 'left')
  pop.previousElementSibling.setAttribute('aria-expanded', 'false')
}
export function togglePop(button) {
  const pop = button.nextElementSibling
  const opening = pop.hidden
  openPops().forEach(close)
  if (!opening) return
  pop.hidden = false
  button.setAttribute('aria-expanded', 'true')
  const at = pop.getBoundingClientRect()
  const page = document.getElementById('page').getBoundingClientRect()
  pop.classList.toggle('up', at.bottom > page.bottom && at.height < button.getBoundingClientRect().top)
  pop.classList.toggle('left', at.right > page.right - 8)
}
document.addEventListener('click', (e) => {
  // A choice between two (Audio, Filler) leaves the menu open, so you see it change.
  for (const pop of openPops()) if (!pop.parentElement.contains(e.target) || (pop.contains(e.target) && e.target.closest('[data-action], a') && !e.target.closest('.seasons'))) close(pop)
})
document.addEventListener('keydown', (e) => {
  const open = [...openPops()]
  if (e.key !== 'Escape' || !open.length) return
  e.stopImmediatePropagation()
  open.forEach((pop) => { close(pop); pop.previousElementSibling.focus() })
}, true)

export function showTrailer(id) {
  const box = document.createElement('div')
  box.className = 'trailer-box'
  box.innerHTML = `${trailerFrame(id)}<button class="pbtn" aria-label="Close">${icons.close}</button>`
  const gone = () => { box.remove(); document.removeEventListener('keydown', key, true); window.removeEventListener('hashchange', gone) }
  const key = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); gone() } }
  box.onclick = (e) => { if (!e.target.closest('.trailer')) gone() }
  document.addEventListener('keydown', key, true)
  window.addEventListener('hashchange', gone)
  document.body.append(box)
  box.querySelector('button').focus()
}

// The page under the banner: `left`, and beside it the words. head: what's picked, on the right of "Words".
export const titleBody = (left, words, head = '', name = '<h2>Words</h2>') => `<div class="t-body ${words ? '' : 'no-words'} ${words && !words.open ? 'words-shut' : ''}"><div class="t-left">${left}</div>
  ${words ? `<aside class="t-words" aria-label="Words"><div class="t-words-head">${name}${head}<button class="pbtn words-shut-btn" data-action="words-side" aria-label="Hide the words" title="Hide the words">${icons.close}</button></div>
    <section class="words-box" id="episode-words" hidden></section><section id="episode-grammar"></section></aside>` : ''}</div>`
export const showWordsButton = `<button class="btn small show-words" data-action="words-side">${icons.words}Words</button>`
export function toggleSide() {
  const shut = document.querySelector('.t-body').classList.toggle('words-shut')
  api('/api/settings', { wordsOpen: { side: !shut } }).catch(() => {})
}
// Whether this Kotatsu shows Japanese words at all, and whether the pane was left open.
export const wordsHere = (s) => (s?.japaneseWords && !s.phoneApp ? { open: s.wordsSide !== false } : null)

// "31% known" on everything on the page that has been counted.
let known = { id: null, counts: {} }
export async function loadKnown(id) {
  const counts = await api(`/api/words/${id}`).catch(() => ({}))
  known = { id, counts }
  paintKnown(id)
}
export function setKnown(id, part, count) {
  if (known.id !== id) known = { id, counts: {} }
  known.counts[part] = count
  paintKnown(id)
}
export function paintKnown(id) {
  if (known.id !== id) return
  for (const el of document.querySelectorAll('#page [data-known]')) {
    const c = known.counts[el.dataset.known]
    el.textContent = c?.total ? `${Math.round((c.known / c.total) * 100)}% known` : ''
  }
}
