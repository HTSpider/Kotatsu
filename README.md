# Kotatsu

Watch anime, movies and shows, and read manga, in one desktop app.

## What it does

- **Movies and shows**: browse and search, see ratings, and play straight away or download.
- **Anime**: your AniList list, up-next episodes, seasonal and trending anime, and episode titles and pictures.
  Your progress goes back to AniList as you watch.
- **Manga**: read in English from several sources, or in Japanese from raw volumes. Japanese volumes are split into
  chapters to match the English ones. Your reading progress goes to AniList too.
- **Continue watching and reading** on the Home tab, across everything.
- **A built-in player** with subtitles, intro skipping and auto next episode. It can show English subtitles with the
  Japanese line when you hover over them.
- **Choose source**: every source for an episode or film, with its quality, size and how many people are sharing it.
- **Downloads** go into your own folders (set in Settings). Files you already have in those folders show up too.
- **Discord status** shows what you're watching (optional).
- **Japanese learning**: works with [Anki Card Miner](https://github.com/HTSpider/AnkiCardMiner) to make Anki cards
  from what you watch, and can fetch Japanese subtitles from [Jimaku](https://jimaku.cc) with your own Jimaku key.

Kotatsu streams over BitTorrent. Only watch and download what you have the right to where you live.

## Getting started

You need Windows and [Node.js](https://nodejs.org) 20 or newer.

```
npm install
npm start
```

Or double-click `Start Kotatsu.bat`.

`npm run make-app` makes `app\Kotatsu.exe`, a copy with Kotatsu's own name and icon that you can pin to the taskbar.
It still runs the code in this folder, so code changes show up without running it again.

## Your own integrations

Kotatsu works without any accounts. Each integration is optional, set up once in **Settings**, and each one has a
button there that opens the right website. Everything is saved in `user-data\` on your PC, which is never uploaded.

| What | What it adds | How to set it up |
|---|---|---|
| **AniList** | Your anime and manga lists, Up next, and progress saved as you watch and read | Settings > AniList > **Log in with AniList**. The first time, Kotatsu asks for your own AniList app: on AniList go to Settings > Developer > Create New Client, set the Redirect URL to `https://anilist.co/api/v2/oauth/pin`, and paste the Client ID. If you use Seanime, **Use my Seanime login** skips this. |
| **Jimaku** | Japanese subtitles for anime | Make a free account at [jimaku.cc](https://jimaku.cc) and paste the API key from your account page. |
| **OMDb** | Rotten Tomatoes and Metacritic scores | Get a free key at [omdbapi.com](https://www.omdbapi.com/apikey.aspx) (sent by email) and paste it. You can paste the whole link from the email. |
| **Discord** | What you're watching or reading, on your Discord profile | At [discord.com/developers](https://discord.com/developers/applications), make a New Application called Kotatsu and paste its Application ID. Then turn it on with the Discord button in the side bar. |
| **Download folders** | Where downloads go, and where Kotatsu looks for files you already have | Settings > Download folders > **Change**. By default they're in `Videos\Kotatsu`. |
| **Seanime** | Your existing anime files and AniList login | Settings > Anime on your PC > **Bring in episodes from Seanime**. |
| **Anki Card Miner** | Anki cards from what you watch and read | Open [Anki Card Miner](https://github.com/HTSpider/AnkiCardMiner) too. Kotatsu finds it by itself. |

## Folders

- `main.js`: opens the window and starts the local server.
- `server/`: the local server (sources, torrents, the player's video feed, AniList, manga).
- `renderer/`: the pages.
- `tools/`: making the app copy, and a small patch to WebTorrent applied by `npm install`.

## License

MIT
