// Talks to Anki Card Miner the same way its Seanime plugin does: the same port and the same messages.
// /status every second while something plays, /save when Save line is pressed, /japanese for Japanese subtitles.
const MINER = 'http://127.0.0.1:8770'

async function post(route, body, timeout = 5000) {
  const response = await fetch(MINER + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  return response.json()
}

let port = 0
export const setPort = (p) => { port = p }

// What the miner needs to know. `path` is given for files that are fully on this PC. While streaming, the miner gets
// a link to the video here instead (its ffmpeg cuts the clip from that) and a link to the subtitle lines the player has.
export function playing(job, currentTime, paused) {
  const meta = job.meta || {}
  const onDisk = job.done && job.filePath
  return {
    currentTime,
    paused,
    seenAt: Date.now(),
    playbackType: 'kotatsu',
    path: onDisk ? job.filePath : null,
    streamUrl: !onDisk && port ? `http://127.0.0.1:${port}/raw/${job.key}` : null,
    // The Japanese and English lines Kotatsu is showing (for streams, and for files on your PC too, so cards get both).
    subsUrl: port ? `http://127.0.0.1:${port}/api/miner-subs/${job.key}` : null,
    hasJapanese: Boolean(job.cues?.ja?.length),
    subtitleShift: Number(job.subShift) || 0, // the timing set in Kotatsu's player, so saved lines match what you saw
    hasEnglish: Boolean(job.cues?.en?.length),
    mediaId: meta.anilistId || null,
    title: meta.name || job.title || null,
    episode: meta.episode ?? null,
  }
}

export async function status(payload) {
  try {
    const reply = await post('/status', payload)
    return { connected: true, messages: reply.messages || [] }
  } catch {
    return { connected: false, messages: [] }
  }
}

export async function saveLine(payload) {
  try {
    await post('/save', payload)
    return { ok: true }
  } catch {
    return { error: "Anki Card Miner isn't open." }
  }
}

// The Jimaku key saved in Kotatsu, shared so Anki Card Miner uses the same one.
export async function shareJimaku(key) {
  try {
    return (await post('/jimaku', { key })).ok === true
  } catch {
    return false
  }
}

export async function manga(payload) {
  try {
    return await post('/manga', payload, 15000)
  } catch {
    return { error: "Anki Card Miner isn't open." }
  }
}

export async function japanese(payload) {
  try {
    return await post('/japanese', payload, 60000)
  } catch {
    return { error: "Anki Card Miner isn't open." }
  }
}
