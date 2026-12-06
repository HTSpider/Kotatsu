// Lenient search: AniList and Cinemeta only find spellings they know ("kakeguri" finds nothing on AniList,
// "interstelar" doesn't find Interstellar). When a search finds little (or nothing named like the words typed), it's
// tried again with the words cut shorter (kakegur, kakegu, …, and each long word on its own), and only titles that look
// like what you typed are kept (letter pairs in common), most alike first. They go after what the search itself found.

const letters = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const pairs = (t) => { const out = new Map(); const w = t.replace(/ /g, ''); for (let i = 0; i < w.length - 1; i++) { const p = w.slice(i, i + 2); out.set(p, (out.get(p) || 0) + 1) } return out }
function alike(a, b) {
  const x = pairs(a), y = pairs(b)
  let both = 0, total = 0
  for (const [p, n] of x) { both += Math.min(n, y.get(p) || 0); total += n }
  for (const n of y.values()) total += n
  return total ? (2 * both) / total : 0
}

// How much a whole name looks like the words typed (no credit for only starting the same way).
export const wholeLikeness = (query, name) => alike(letters(query), letters(name))

// How much a title looks like the words typed: the best of its names, against the whole name or its start.
export function likeness(query, names) {
  const q = letters(query)
  let best = 0
  for (const name of names) {
    const n = letters(name)
    if (!n) continue
    best = Math.max(best, alike(q, n), alike(q, n.slice(0, q.length + 2)))
  }
  return best
}

function shorterTries(search) {
  const q = letters(search)
  const out = new Set()
  for (let cut = 1; cut <= 3; cut++) if (q.length - cut >= 4) out.add(q.slice(0, -cut).trim())
  const words = q.split(' ').filter((w) => w.length >= 4)
  if (words.length > 1) for (const w of words) out.add(w)
  out.delete(q)
  return [...out].slice(0, 5)
}

// More results for `search` (not already in `found`): run(words) searches, namesOf(item) lists an item's names.
export async function looseSearch(run, search, found, namesOf) {
  const tries = shorterTries(search)
  if (!tries.length) return []
  const had = new Set(found.map((m) => m.id))
  const lists = await Promise.all(tries.map((t) => run(t).catch(() => [])))
  const pool = new Map()
  for (const m of lists.flat()) if (!had.has(m.id) && !pool.has(m.id)) pool.set(m.id, { m, like: likeness(search, namesOf(m)) })
  return [...pool.values()].filter((x) => x.like >= 0.6).sort((a, b) => b.like - a.like).slice(0, 20).map((x) => x.m)
}

// The well-known title you probably meant: each shorter version of the words is searched, and of the top results
// (searches put popular titles first) the name most like what you typed wins. null when nothing is close enough.
export async function bestGuess(run, search, nameOf) {
  const tries = shorterTries(search)
  if (!tries.length) return null
  const lists = await Promise.all(tries.map((t) => run(t).catch(() => [])))
  let best = null
  lists.forEach((list, t) => list.slice(0, 3).forEach((m, rank) => {
    const like = wholeLikeness(search, nameOf(m))
    if (like >= 0.75 && (!best || like > best.like + 0.02 || (Math.abs(like - best.like) <= 0.02 && t + rank < best.at))) best = { name: nameOf(m), like, at: t + rank }
  }))
  return best?.name || null
}
