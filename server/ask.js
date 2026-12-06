// Ask for a movie or show in your own words ("a cosy mystery, nothing scary, under two hours") and Claude picks some.
// Claude gets your request plus what Kotatsu knows of your taste (Letterboxd ratings and recent watches, what you watch
// in Kotatsu), answers with titles as JSON, and each title is then found in Kotatsu's own catalogue (Cinemeta), so the
// picks are ordinary cards you can open and play. Movies you've seen and shows you've started are left out.
// Uses your Claude subscription through Claude Code on the PC (server/claudecode.js, like Kaizen and Anki Card Miner),
// so there's no key to add. A Claude API key in Settings is only a fallback, for when Claude Code isn't signed in.
// On the phone, the question goes to Kotatsu on the PC over the link (pcsync), which asks Claude there.
import Anthropic from '@anthropic-ai/sdk'
import { settings, progress } from './store.js'
import * as media from './media.js'
import * as seen from './seen.js'
import * as anilist from './anilist.js'
import * as claudeCode from './claudecode.js'
import * as pcsync from './pcsync.js'
import { note } from './log.js'

const MODEL = 'claude-opus-5-5'
const key = () => String(settings.claudeKey || '').trim()

// Whether asking works here, and how: { ready, via: 'plan' | 'key' | 'pc', plan, problem }.
export async function readiness() {
  if (pcsync.enabled) {
    if (!pcsync.status().linked) return { ready: false, problem: 'Link this phone with Kotatsu on your PC to ask.' }
    try { return { ...(await (await pcsync.ask('/api/ask/status', { wait: 4000 })).json()), via: 'pc' } } catch { return { ready: false, problem: 'Asking works when your PC is on and Kotatsu is open there.' } }
  }
  const cc = await claudeCode.status()
  if (cc.available) return { ready: true, via: 'plan', plan: cc.plan }
  if (key()) return { ready: true, via: 'key' }
  return { ready: false, problem: cc.problem || 'Sign in to Claude Code on this PC.' }
}

// For pages: the last answer straight away (checked again behind it after a minute), so nothing waits on Claude Code.
let known = null
export async function quickReadiness() {
  if (known && Date.now() - known.at < 60000) return known.value
  const fresh = readiness().then((value) => { known = { at: Date.now(), value }; return value })
  return known ? known.value : fresh
}
if (!pcsync.enabled) setTimeout(() => quickReadiness().catch(() => {}), 3000)

let client = null
let clientKey = ''
function claude() {
  if (!client || clientKey !== key()) { client = new Anthropic({ apiKey: key() }); clientKey = key() }
  return client
}

// Checked when the key is saved (a free call: it only looks up the model).
export async function checkKey() {
  try { await claude().models.retrieve(MODEL) } catch (error) { throw new Error(explain(error)) }
}

function explain(error) {
  if (error instanceof Anthropic.AuthenticationError) return 'Claude refused the key.'
  if (error instanceof Anthropic.PermissionDeniedError) return 'This key isn’t allowed to use Claude.'
  if (error instanceof Anthropic.RateLimitError) return 'Claude is busy right now. Try again in a minute.'
  if (error instanceof Anthropic.APIConnectionError) return 'Couldn’t reach Claude. Are you online?'
  if (error instanceof Anthropic.APIError) return `Claude answered ${error.status}.`
  return error.message
}

const PICKS = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'The title as IMDb lists it (movies and shows) or as AniList lists it (anime and manga)' },
          year: { type: 'integer', description: 'Release year (first year for a show, anime or manga)' },
          kind: { type: 'string', enum: ['movie', 'show', 'anime', 'manga'] },
          why: { type: 'string', description: 'One short sentence, under 15 words, on why it fits the request' },
        },
        required: ['title', 'year', 'kind', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['picks'],
  additionalProperties: false,
}

// Kept the same for every request (so it can be cached); the request and the taste go in the message.
const SYSTEM = `You pick things to watch or read for one person: movies, TV shows, anime (series and films) and manga,
based on what they ask for and their taste. Follow the request first: what kind (if they say "anime", only anime; if
they say "a movie", only movies), mood, genre, length, era, language and anything they rule out. When they don't say
what kind, pick whatever fits best, mixing kinds if that suits the request. Their taste decides between titles that
fit. Prefer well-reviewed titles over obscure ones unless they ask for hidden gems. Never pick a title from their
already-watched lists or what they're watching now. Pick 16 titles (the app drops ones they've seen, so a few spares
help). Use "anime" for Japanese animation and "show"/"movie" for everything else.`

function tasteText(animeList) {
  const t = seen.taste()
  const stars = (r) => `${r}★`
  const lines = []
  const rated = [...t.rated].sort((a, b) => b.r - a.r)
  if (t.favourites.length) lines.push(`Favourite films: ${t.favourites.map((f) => `${f.t} (${f.y})`).join('; ')}`)
  if (rated.length) lines.push(`Their Letterboxd ratings (out of 5): ${rated.map((f) => `${f.t} (${f.y}) ${stars(f.r)}`).join('; ')}`)
  if (t.recent.length) lines.push(`Recently watched films: ${t.recent.slice(0, 30).map((f) => `${f.t} (${f.y})`).join('; ')}`)
  const watching = Object.values(progress).filter((p) => (p.type === 'series' || p.type === 'movie') && p.name)
    .sort((a, b) => (b.updated || 0) - (a.updated || 0)).slice(0, 20).map((p) => p.name)
  if (watching.length) lines.push(`Shows and movies watched in the app lately: ${watching.join('; ')}`)
  // Their AniList: anime they've finished (best scores first) and what they're watching now.
  const done = animeList.filter((e) => e.list?.status === 'COMPLETED' || e.list?.status === 'REPEATING').sort((a, b) => (b.list.score || 0) - (a.list.score || 0))
  if (done.length) lines.push(`Anime they've finished (their score out of 10 where given): ${done.slice(0, 80).map((e) => `${e.english || e.name}${e.list.score ? ` ${e.list.score}` : ''}`).join('; ')}`)
  const now = animeList.filter((e) => e.list?.status === 'CURRENT')
  if (now.length) lines.push(`Anime they're watching now: ${now.slice(0, 40).map((e) => e.english || e.name).join('; ')}`)
  const dropped = animeList.filter((e) => e.list?.status === 'DROPPED')
  if (dropped.length) lines.push(`Anime they dropped: ${dropped.slice(0, 30).map((e) => e.english || e.name).join('; ')}`)
  return lines.join('\n') || 'Nothing known about their taste yet.'
}

const yearOf = (y) => Number(String(y || '').slice(0, 4)) || 0
const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '')

// One of Claude's picks, as Kotatsu's card (or null when it can't be found): movies and shows from Kotatsu's catalogue
// (Cinemeta), anime and manga from AniList, so each opens its own page as usual.
async function find(pick) {
  if (pick.kind === 'anime' || pick.kind === 'manga') {
    const list = await (pick.kind === 'anime' ? anilist.browse({ search: pick.title }) : anilist.browseManga({ search: pick.title })).catch(() => [])
    const near = list.filter((m) => !pick.year || !m.year || Math.abs(yearOf(m.year) - pick.year) <= 1)
    const names = (m) => [m.name, m.english, m.romaji].map(squash)
    const m = near.find((x) => names(x).includes(squash(pick.title))) || near[0]
    return m ? { ...m, why: pick.why } : null
  }
  const type = pick.kind === 'show' ? 'series' : 'movie'
  const list = await media.catalog(type, { search: pick.title }).catch(() => [])
  const near = list.filter((m) => !pick.year || Math.abs(yearOf(m.year) - pick.year) <= 1)
  const m = near.find((x) => squash(x.name) === squash(pick.title)) || near[0]
  return m ? { ...m, type, why: pick.why } : null
}

export async function ask(text, kind = '') {
  // The phone: Kotatsu on the PC asks Claude, and the picks come back as they'd show there.
  if (pcsync.enabled) {
    const r = await pcsync.ask('/api/ask', { body: { text, kind }, wait: 150000, allow: [400, 502] })
      .catch(() => { throw new Error('Asking works when your PC is on and Kotatsu is open there.') })
    const d = await r.json()
    if (!r.ok) throw new Error(d.error || 'Your PC couldn’t ask Claude.')
    return d
  }
  // Your AniList (when logged in): for your anime taste, and so anime you've seen or are watching are left out.
  const animeList = settings.anilist?.token ? await anilist.myList().catch(() => []) : []
  const message = `What the app knows of my taste:\n${tasteText(animeList)}\n\nWhat I want: ${text}`
  const started = Date.now()
  const how = await readiness()
  if (!how.ready) throw new Error(how.problem)
  let picks
  if (how.via === 'plan') {
    // Your subscription, through Claude Code.
    const r = await claudeCode.ask({ system: SYSTEM, prompt: message, model: 'opus', schema: PICKS, effort: 'low', timeoutMs: 120000 })
    picks = r.structured?.picks
    if (!Array.isArray(picks)) { try { picks = JSON.parse(r.text).picks } catch { throw new Error('Claude’s answer came back in a shape Kotatsu couldn’t read. Try again.') } }
  } else picks = await askWithKey(message)
  const found = (await Promise.all((picks || []).map(find))).filter(Boolean)
  const ids = new Set()
  const onList = new Set(animeList.filter((e) => e.list?.status && e.list.status !== 'PLANNING').map((e) => e.id))
  const begun = (m) => (m.type === 'anime' ? onList.has(m.id) || progress[`al${m.id}`] : m.type === 'manga' ? false : progress[m.id])
  const out = (await media.withRatings(found)).filter((m) => !ids.has(`${m.type}:${m.id}`) && ids.add(`${m.type}:${m.id}`) && !begun(m) && !seen.isSeen(m)).slice(0, 12)
  note(`ask: ${picks?.length || 0} picked, ${out.length} shown, ${Date.now() - started} ms (${how.via})`)
  return out
}

// The fallback: a Claude API key from Settings.
async function askWithKey(message) {
  let response
  try {
    response = await claude().beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: PICKS } },
      system: SYSTEM,
      messages: [{ role: 'user', content: message }],
    })
  } catch (error) {
    throw new Error(explain(error))
  }
  if (response.stop_reason === 'refusal') throw new Error('Claude wouldn’t pick for that request. Try describing it differently.')
  const reply = response.content.find((b) => b.type === 'text')?.text || ''
  try { return JSON.parse(reply).picks || [] } catch { throw new Error('Claude’s answer was cut off. Try again.') }
}
