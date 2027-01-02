// Settings: six groups on the left, and the picked one beside them. Every group is on the page at once and only the picked
// one shows, so switching is instant and what other code draws again (Updates, Phone, Cloud…) is always there.
import { api, bg, cloudSection, esc, pcSection, phoneSection, runningSection, screenSection, traktSection } from './app.js'
import { icons } from './icons.js'
import { isPhone } from './phone.js'

let group = null // the one that's open; kept while the page is drawn again
let service = 'anilist'

const text = (name, more = '') => `<div class="label"><b>${name}</b>${more ? `<span>${more}</span>` : ''}</div>`
const row = (name, more, control) => `<div class="setting">${text(name, more)}${control}</div>`
const toggle = (name, on, action) => `<button class="switch" role="switch" aria-label="${name}" aria-checked="${Boolean(on)}" data-action="${action}"></button>`
const choice = (name, list, on, action, key) => `<div class="seasons" role="radiogroup" aria-label="${name}">${list.map(([v, label]) => `<button role="radio" aria-checked="${v === on}" class="${v === on ? 'on' : ''}" data-action="${action}" data-${key}="${v}">${label}</button>`).join('')}</div>`
const part = (name, inside) => `<section class="section"><div class="section-head"><h2>${name}</h2></div>${inside}</section>`
const site = (name, url, kind = '') => `<button class="btn ${kind}" data-action="external" data-url="${url}">${name}</button>`

export async function settingsPage() {
  const s = await api('/api/settings')
  // The phone app: its own Kotatsu, linked with the one on your PC. PC-only settings are left out.
  const app = s.phoneApp
  const [miner, al, phone, pc, update] = await Promise.all([app ? null : api('/api/miner'), api('/api/anilist/account'), app ? null : api('/api/phone').catch(() => null), app ? api('/api/pc').catch(() => null) : null, app ? null : api('/api/update').catch(() => null)])
  group ||= app ? 'sync' : 'accounts'
  const services = accounts(s, al, app)
  const groups = [
    ['accounts', 'Accounts', icons.user, split(services)],
    ['watching', 'Watching', icons.play, [
      part('Quality', row('What Play picks', '', choice('What Play picks', [['1080', '1080p'], ['4k', '4K'], ['720', '720p'], ['small', 'Smallest']], s.quality, 'quality', 'q')))
      + part('Titles', row('Show titles in English', 'Kimetsu no Yaiba shows as Demon Slayer.', toggle('Show titles in English', s.englishTitles, 'english-titles'))),
      isPhone ? '' : `<section class="section" id="screen-section">${screenSection(s)}</section>`]],
    ['downloads', 'Downloads', icons.download, [
      part(app ? 'On this phone' : 'Folders', [['anime', 'Anime'], ['movies', 'Films and shows'], ['manga', 'Manga']].map(([kind, name]) => row(name, `<bdi>${esc(s.folders[kind])}</bdi>`, app ? '' : `<button class="btn small" data-action="folder" data-kind="${kind}">Change</button>`)).join(''))
      + (app ? '' : part('Anime on your PC', row(`${al.libraryEpisodes} episode${al.libraryEpisodes === 1 ? '' : 's'}`, '', al.seanime ? '<button class="btn small" data-action="seanime-import">Bring in from Seanime</button>' : ''))),
      part('After you finish', row('Finished downloads', app ? 'Deleted from this phone: episodes and films when you close the player, chapters when you move on, volumes after their last chapter.' : 'They go to the Recycle Bin, from your own folders too: episodes and films when you close the player, chapters when you move on, volumes after their last chapter.', choice('After you finish a download', [['keep', 'Keep'], ['delete', app ? 'Delete' : 'Recycle Bin']], s.afterFinish, 'after-finish', 'v'))
        + row('Keep sharing torrents', '', toggle('Keep sharing finished downloads', s.keepSeeding, 'seeding')))
      + part('Space', `<div class="setting"><div class="label"><b>Cache</b><span id="cache-size">Working it out…</span></div><button class="btn small" data-action="clear-cache">Clear</button></div>`)]],
    ...(app ? [] : [['japanese', 'Japanese', icons.words, [
      part('Anki', (isPhone ? '' : row('Japanese learning with Anki', 'Shows the words and grammar to learn from what you watch and read, and adds them to Anki.', toggle('Japanese learning with Anki', s.japaneseWords, 'japanese-words')))
        + `<div id="miner-row" ${s.japaneseWords ? '' : 'hidden'}>${row('Anki Card Miner', miner.connected ? 'Connected' : 'Not open', miner.connected ? `<span class="ok">${icons.check}</span>` : '')}</div>`), '']]]),
    ['sync', app ? 'Your PC' : 'Phone and sync', icons.phone, app ? [`<section class="section" id="pc-section">${pcSection(pc)}</section>`, ''] : [
      phone && !isPhone ? `<section class="section" id="phone-section">${phoneSection(phone)}</section>` : '',
      `<section class="section" id="cloud-section">${cloudSection(s.cloud)}</section>`]],
    ['kotatsu', 'Kotatsu', icons.info, [
      (app ? '' : '<section class="section" id="update-section"><div class="section-head"><h2>Updates</h2></div></section>')
      + (isPhone ? '' : `<section class="section" id="running-section">${runningSection(s)}</section>`),
      part('Something not working?', `<div class="setting">${text('The log', 'What went wrong lately. Copy it and send it to whoever gave you Kotatsu.')}<div class="buttons"><button class="btn small" data-action="log-copy">Copy</button>${app ? '' : '<button class="btn small" data-action="log-show">Show the file</button>'}</div></div>`)]],
  ]
  if (!groups.some(([key]) => key === group)) group = 'accounts'
  const says = status(s, services, phone, update, app, pc)
  setTimeout(watchingNow, 0, al)
  return `<div class="set flat"><nav class="set-side" aria-label="Settings"><h1>Settings</h1>${groups.map(([key, name, icon]) => `<button data-action="settings-go" data-group="${key}" aria-current="${key === group}">${icon}<span><b>${name}</b><small data-says="${key}">${esc(says[key] || '')}</small></span></button>`).join('')}</nav>
    ${groups.map(([key, , , [a, b]]) => `<div class="set-group ${key === 'accounts' ? 'wide' : ''} ${b ? '' : 'one'}" data-set-group="${key}" ${key === group ? '' : 'hidden'}><div class="set-col">${a}</div>${b ? `<div class="set-col">${b}</div>` : ''}</div>`).join('')}</div>`
}

// The line under each group's name.
function status(s, services, phone, update, app, pc) {
  const missing = services && services.filter((x) => x.ok === false).length
  return {
    accounts: missing == null ? null : missing ? `${missing} to set up` : 'All connected',
    watching: `${{ '4k': '4K', small: 'Smallest file' }[s.quality] || `${s.quality}p`}${s.englishTitles ? ', English titles' : ''}`,
    downloads: s.afterFinish === 'delete' ? 'Deleted after you finish' : 'Kept after you finish',
    japanese: s.japaneseWords ? 'On' : 'Off',
    sync: app ? (pc?.linked ? 'Linked' : 'Not linked') : phone?.on ? 'Phone link on' : s.cloud?.on ? 'Cloud on' : 'Off',
    kotatsu: update ? `Version ${update.version}` : '',
  }
}
// After a switch or choice: the lines go by it at once.
export async function settingsChanged() {
  if (!document.querySelector('.set-side')) return
  const s = await api('/api/settings').catch(() => null)
  if (!s) return
  const says = status(s, null, null, null, s.phoneApp, null)
  for (const key of ['watching', 'downloads', 'japanese']) {
    const el = document.querySelector(`[data-says="${key}"]`)
    if (el) el.textContent = says[key]
  }
}

// Opens a group (and one of the accounts). From another page it's opened once Settings is drawn.
export function settingsGo(to, svc) {
  group = to || group
  if (svc) service = svc
  if (!document.querySelector('.set')) return void (location.hash = '#/settings')
  for (const b of document.querySelectorAll('.set-side button')) b.setAttribute('aria-current', String(b.dataset.group === group))
  for (const g of document.querySelectorAll('[data-set-group]')) g.hidden = g.dataset.setGroup !== group
  for (const b of document.querySelectorAll('.svc')) b.setAttribute('aria-pressed', String(b.dataset.svc === service))
  for (const p of document.querySelectorAll('.svc-pane')) p.hidden = p.dataset.pane !== service
  if (svc && isPhone) document.querySelector('.svc-pane:not([hidden])')?.scrollIntoView({ block: 'start' })
}

// ----- Accounts: the list, and the one you picked beside it -----

function split(services) {
  const line = (x) => `<button class="svc" data-action="settings-go" data-group="accounts" data-svc="${x.key}" aria-pressed="${x.key === service}"><i>${x.letter}</i><span><b>${x.name}</b><small>${x.what}</small></span>${x.ok === true ? `<em class="ok">${icons.check}Connected</em>` : x.ok === null ? '<em>No key needed</em>' : '<em class="btn small">Set up</em>'}</button>`
  const some = (kind) => services.filter((x) => x.kind === kind).map(line).join('')
  if (!services.some((x) => x.key === service)) service = services[0].key
  return [part('Your lists', `<div>${some('list')}</div>`) + part('Extras', `<div>${some('extra')}</div>`),
    services.map((x) => `<div class="svc-pane" data-pane="${x.key}" ${x.key === service ? '' : 'hidden'}>${x.pane}</div>`).join('')]
}

function accounts(s, al, app) {
  const pane = (name, says, ...rest) => `<h2>${name}</h2>${says ? `<p>${says}</p>` : ''}${rest.join('')}`
  // One box to paste into, with Save, and where to get what goes in it.
  const paste = (label, field, saved, action, get = '', more = '') => `<label class="paste"><span>${label}</span><span class="buttons"><input class="field" name="${field}" placeholder="${saved ? 'Saved. Paste a new one to change it' : ''}" ${more}><button class="btn primary" data-action="${action}">Save</button></span></label>${get ? `<div class="buttons">${get}</div>` : ''}`
  const lb = s.letterboxd || {}
  const t = s.trakt || {}
  const list = [
    { key: 'anilist', kind: 'list', letter: 'A', name: 'AniList', what: 'Anime and manga progress', ok: al.loggedIn,
      pane: al.loggedIn
        ? `<div class="svc-me">${al.avatar ? `<img src="${esc(al.avatar)}" alt="">` : ''}<div><h2>${esc(al.name)}</h2><span class="ok">${icons.check}Connected to AniList</span></div></div>
          <div id="watching-now"></div><div class="buttons apart">${site('Open AniList', `https://anilist.co/user/${encodeURIComponent(al.name)}`)}<button class="btn" data-action="anilist-logout">Log out</button></div>`
        : pane('AniList', 'Your anime and manga lists, kept in step with what you watch and read.',
          `<div class="buttons">${al.seanime ? '<button class="btn primary" data-action="anilist-seanime">Use my Seanime login</button>' : ''}<button class="btn ${al.seanime ? '' : 'primary'}" data-action="anilist-login">Log in with AniList</button></div>
          <div id="anilist-client" hidden><p>Kotatsu needs its own AniList app ID, once. On AniList: Settings, Developer, Create New Client. Name it Kotatsu, set the Redirect URL to <b>https://anilist.co/api/v2/oauth/pin</b>, save, then paste the Client ID here.</p>
          <label class="paste"><span>Client ID</span><span class="buttons"><input class="field" name="client-id" inputmode="numeric" value="${esc(al.clientId || '')}"><button class="btn primary" data-action="anilist-login-id">Log in</button></span></label>
          <div class="buttons">${site('Open AniList', 'https://anilist.co/settings/developer')}</div></div>`) },
    { key: 'letterboxd', kind: 'list', letter: 'L', name: 'Letterboxd', what: 'Films you\'ve seen', ok: Boolean(lb.user),
      pane: pane('Letterboxd', lb.problem ? esc(lb.problem) : lb.user ? `${lb.films || 0} films marked as seen, from ${esc(lb.user)}.` : 'Marks the films you\'ve already seen.',
        paste('Your Letterboxd name', 'letterboxd', false, 'letterboxd-save', '', `value="${esc(lb.user || '')}"`),
        `<h3>${lb.exported ? 'Your full export is in' : 'Every film you\'ve logged'}</h3><p>On Letterboxd: Settings, Data, Export your data. Kotatsu picks the file up from Downloads by itself, or add it here.</p>
        <div class="buttons"><button class="btn" data-action="letterboxd-file">Add export</button><input type="file" name="letterboxd-file" accept=".zip,.csv" hidden>${site('Open Letterboxd', 'https://letterboxd.com/settings/data/')}</div>`) },
    { key: 'trakt', kind: 'list', letter: 'T', name: 'Trakt', what: 'Films and shows you finish', ok: Boolean(t.connected), pane: traktSection(t) },
    ...(app ? [] : [{ key: 'discord', kind: 'list', letter: 'D', name: 'Discord', what: 'Shows what you\'re watching', ok: Boolean(s.discord.appId),
      pane: `<div id="discord-app">${pane('Discord', s.discord.appId ? (s.discord.on ? '<span id="discord-state">Checking Discord…</span>' : 'Off. Turn it on with the Discord button in the side bar.') : 'Shows what you\'re watching or reading. Once it\'s set up, the Discord button in the side bar turns it on and off.',
        `<h3>Application ID</h3><p>On Discord's developer site: New Application, name it Kotatsu, then copy the Application ID from General Information and paste it here.</p>
        <label class="paste"><span>Application ID</span><span class="buttons"><input class="field" name="discord-app" inputmode="numeric" value="${esc(s.discord.appId)}"><button class="btn primary" data-action="discord-save">Save</button></span></label>
        <div class="buttons">${site('Open Discord developers', 'https://discord.com/developers/applications')}</div>`)}</div>` }]),
    { key: 'subdl', kind: 'extra', letter: 'S', name: 'SubDL', what: 'More subtitles for films and shows', ok: s.subdlKey,
      pane: pane('SubDL', s.subdlKey ? 'Subtitles come from OpenSubtitles and SubDL. Kotatsu picks the one that fits best and lines it up with the dialogue.' : 'Subtitles come from OpenSubtitles. A free SubDL key adds many more: make an account at subdl.com, open API in your account, and paste the key here.',
        paste('SubDL key', 'subdl-key', s.subdlKey, 'subdl-save', s.subdlKey ? '' : site('Open SubDL', 'https://subdl.com/panel/api'))) },
    { key: 'jimaku', kind: 'extra', letter: 'J', name: 'Jimaku', what: 'Japanese subtitles for anime', ok: s.jimakuKey ? true : null,
      pane: pane('Jimaku', s.jimakuKey ? 'Japanese subtitles come from Jimaku with your key, and anime pages say which episodes have them.' : 'Works without a key. A free one also shows which episodes have Japanese subtitles: make an account at jimaku.cc and paste the API key from your account page.',
        paste('Jimaku key', 'jimaku-key', s.jimakuKey, 'jimaku-save', s.jimakuKey ? '' : site('Open Jimaku', 'https://jimaku.cc/login'))) },
    { key: 'tmdb', kind: 'extra', letter: 'TM', name: 'TMDB', what: 'Recommended films and shows', ok: s.tmdbKey,
      pane: pane('TMDB', s.tmdbKey ? 'Recommended films and shows are on.' : 'Films and shows picked for you. Make a free account at themoviedb.org, then Settings, API, create an API key, and paste it here.',
        paste('TMDB key', 'tmdb-key', s.tmdbKey, 'tmdb-save', s.tmdbKey ? '' : site('Get a key', 'https://www.themoviedb.org/settings/api'))) },
    { key: 'omdb', kind: 'extra', letter: 'OM', name: 'OMDb', what: 'Metacritic scores', ok: s.omdbKey,
      pane: pane('OMDb', s.omdbKey ? 'Metacritic scores are on.' : 'Shows Metacritic scores. Get a free key at omdbapi.com (it comes by email), then paste it here.',
        paste('OMDb key', 'omdb-key', s.omdbKey, 'omdb-save', s.omdbKey ? '' : site('Get a key', 'https://www.omdbapi.com/apikey.aspx'))) },
  ]
  return list
}

// What you're watching on AniList, on its pane.
async function watchingNow(al) {
  if (!al.loggedIn) return
  const home = await api('/api/anime/home').catch(() => null)
  const box = document.getElementById('watching-now')
  const now = (home?.list || []).filter((m) => ['CURRENT', 'REPEATING'].includes(m.list?.status)).slice(0, 6)
  if (!box || !now.length) return
  box.innerHTML = `<h3>Watching now</h3><div class="now">${now.map((m) => `<a href="#/anime/${m.id}"><i ${bg(m.poster)}></i><b>${esc(m.name)}</b><span>Episode ${m.list.progress || 0}${m.episodes ? ` of ${m.episodes}` : ''}</span></a>`).join('')}</div>`
}
