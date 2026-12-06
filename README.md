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

## Kotatsu on your phone

The phone app (Android) is a whole Kotatsu of its own: it runs the same server as the PC inside the app, so it works anywhere, with or without your PC.

- **Watch and read anywhere.** Streaming, sources, manga and search all work on mobile data or any Wi-Fi. Videos play in Android's own player (MKV, hardware decoding), with Skip opening, Next episode, and Japanese subtitles: hold the screen to see the Japanese line. Double-tap the left or right side to jump 10 seconds.
- **Downloads go to the phone** and carry on in the background (a notification shows how they're going). Played from the Downloads tab or the show's page, with no internet needed.
- **Offline.** Anything you download keeps its pages on the phone, and with no internet the app answers straight away from what it has.
- **Cast to a TV.** The cast button in the player sends the video to a Chromecast or a TV with Chromecast built in; the phone's controls then work the TV.
- **Linked with your PC.** In Kotatsu on your PC, open Settings › Phone and switch it on. In the app, open Settings › Your PC and scan the code (or type the address and 6 digits). From then on, whenever the phone is on your home Wi-Fi and Kotatsu is open on the PC, the two swap where you are in everything; the phone uses the PC's AniList login and keys; lines saved with Save line and bubbles saved in the reader go to your PC, which turns them into Anki Card Miner lines; and the app updates itself from your PC.
- **Synced through your own cloud.** If the PC has a Supabase project set up (Settings › Cloud sync; it's picked up by itself from Kaizen when Kaizen sits next to Kotatsu), the PC hands it to the phone when they link. From then on the two keep in step through it, encrypted with a key only your devices have, even when only one of them is on and wherever you are. New versions of Kotatsu itself still come over home Wi-Fi.

To build the app, run `build-apk.cmd` once on the PC (it needs JDK 21 and the Android SDK, and downloads Node.js for Android the first time). It makes `mobile/kotatsu.apk`. Install it on the phone (or scan the PC's code with the phone's camera: the page that opens has a "Get the app" button). After that, changes to Kotatsu reach a linked phone by themselves; only changes to the app's own Android parts need `build-apk.cmd` again, and the app then offers "Update the app" in Settings.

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
