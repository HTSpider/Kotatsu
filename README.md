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

## Settings

- **AniList**: log in from Settings to sync your anime and manga lists. If you use Seanime, Kotatsu can reuse its login.
- **Download folders**: by default `Videos\Kotatsu\Anime`, `Videos\Kotatsu\Movies and Shows` and `Videos\Kotatsu\Manga`.
- **OMDb key** (optional) adds Rotten Tomatoes and Metacritic scores.
- **Jimaku key** (optional) adds Japanese subtitles for anime.

Your settings, progress and caches are kept in `user-data\`, which is never uploaded.

## Folders

- `main.js`: opens the window and starts the local server.
- `server/`: the local server (sources, torrents, the player's video feed, AniList, manga).
- `renderer/`: the pages.
- `tools/`: making the app copy, and a small patch to WebTorrent applied by `npm install`.

## License

MIT
