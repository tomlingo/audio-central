<p align="center">
  <img src="public/icons/icon-192.png" width="96" alt="">
</p>

<h1 align="center">Audio Central</h1>

<p align="center">
  Your own music library, played on every phone, tablet and computer in your home.<br>
  No accounts, no subscriptions, no cloud: it runs on your PC and stays on your home network.
</p>

<p align="center">
  <img src="docs/images/preview.gif" alt="Browsing albums in Audio Central with the keyboard: choosing Artists, an artist, an album, then its songs">
</p>

Audio Central turns a Windows PC with a music folder into a music server for the
whole household. Open it in any web browser at home and play your albums on that
device, through the PC's own speakers, or on another device that has Audio Central
open. Phones can download albums and playlists to play away from home.

> **Windows only for now.** The server runs on Windows 10 and 11. The web app works
> in any modern browser: Edge, Chrome, Firefox and Safari, on iPhone, iPad, Android,
> Windows and Mac.

## Features

### Browse your albums your way

![The carousel: an open album with its songs, and a song playing](docs/images/carousel.jpg)

- **Three layouts:** a list, a grid of covers, or a carousel. The carousel works on
  computers and tablets held sideways.
- **The carousel browses in levels.** Choose all albums, artists, genres, decades or
  favourites, then an artist, then an album, then its songs. The level above peeks in
  at the top, and tapping it goes back.
- **Keyboard and swipes:** ← → move along a level, Enter goes in, ↑ goes back. In an
  album, ↓ ↑ move through the songs and Enter plays one. On a tablet, swipe sideways
  to move and swipe up to go back.
- **Search** albums, artists, songs and playlists as you type (press /), and sort by
  artist, album, year or recently added. On phones, an A–Z bar jumps through long lists.

![The carousel's top level: all albums, artists, genres, decades and favourites](docs/images/browse.jpg)

### Home: what you've been playing

![Home: recently played, recently added and favourites](docs/images/home.jpg)

Home has shelves of recently played and recently added albums, your favourites (the ☆
on any album or playlist), and albums you haven't played in months. Favourites and
plays belong to the whole household, so everyone's devices show the same shelves.

### Play anywhere in the house

![The grid of albums, with an album playing](docs/images/grid.jpg)

- **This device, the PC's speakers, or another device.** The device picker
  sends music to any other phone, tablet or computer with Audio Central open, and
  controls it from where you are. Each device chooses whether others may play on it.
- **A full-screen player**, with the album's cover. On computers and tablets held
  sideways, its controls fade away when you're not using them.
- **Plays nearly anything:** MP3, AAC, FLAC, Ogg, Opus, WAV and Apple Lossless. Apple
  Lossless is converted for browsers that can't play it.
- **Playlists**, shared by everyone at home.

![The full-screen player](docs/images/player.jpg)

### On your phone, even away from home

![Audio Central on a phone: Home, an album, and the player](docs/images/phones.jpg)

Phones get a layout made for them, and can **download albums and playlists** to play
with no connection, on the bus or on a plane. Downloads need Audio Central's secure
address, which it sets up itself for your home network: no outside service is
involved (see [Phones and the secure address](#phones-and-the-secure-address)). On an
iPhone, add Audio Central to the home screen to use it like an app.

### Look after your collection (on the PC)

- **Rip CDs:** put an audio CD in the PC's drive and Audio Central identifies it with
  MusicBrainz and rips it to AAC or lossless FLAC, by itself if you like.
- **Album covers** come from the album folder, the music files themselves, or
  MusicBrainz (only when the album's title and artist match). **Change cover…** picks
  another cover from MusicBrainz, an image file, or none.
- **Edit album…** fixes titles, artists, track numbers, year and genre. Changes are
  saved into the music files' own tags, with the audio copied untouched, and the
  album's folder and files can be renamed to match ("Artist - Album (Year)\01
  Title.flac"), with a preview first.

## Install on Windows

1. Download `AudioCentral-Setup-<version>.exe` from the
   [Releases page](https://github.com/tomlingo/audio-central/releases).
2. Run it. Windows may warn that the publisher is unknown (the installer isn't
   code-signed yet): choose **More info**, then **Run anyway**.
3. Audio Central opens in your browser. The first time, it asks where your music is
   (your Music folder is suggested) and whether phones may download music.

Audio Central then runs in the background while you're signed in, with an icon by the
clock: right-click it to open Audio Central, start it with Windows, open its log
folder, or quit. Everything it needs is included: Node.js and ffmpeg come with it.

On other devices at home, open `http://<your-pc-name>:3000` in a browser. The
installer lets devices on private (home) networks through the Windows firewall, on
ports 3000 and 3443 only. Make sure Windows treats your home network as private.

### Phones and the secure address

Phones can only keep songs for offline listening on a secure (`https://`) address.
Audio Central makes its own certificate for this, for your home network only: no
outside service is involved, and nothing is exposed to the internet.

1. Turn it on in the welcome, or later with **Turn on phone access** in Settings on
   the PC. Audio Central then also answers at `https://<your-pc-name>.local:3443`.
2. On each phone, open **Settings › Set up this device**
   (`http://<your-pc-name>.local:3000/setup`) and follow the steps to trust Audio
   Central's home certificate. This is needed once per device, and there are steps
   for iPhone, iPad, Android, Windows, Mac and Firefox.
3. Use the secure address from then on. Albums and playlists get a **Download**
   button. Computers and tablets play from the PC and don't download.

The certificate is renewed by itself before it runs out (it lasts about two years),
and again if the PC is renamed. Phones don't need setting up again.

### Your music and your data

Audio Central reads your music folder and never changes it, except when you rip a CD
or use Edit album or Change cover. Its own files are kept in
`%LOCALAPPDATA%\Audio Central`:

| Folder | What's in it |
| --- | --- |
| `data\` | Playlists, favourites and plays, and the home certificates. **Back this up.** Keep `data\certs\ca.key` private: anyone with it could make certificates your phones trust. |
| `cache\` | Things that can be rebuilt, like converted songs. Safe to clear. |
| `logs\` | What the server has been doing, for when something goes wrong. |
| `settings.json` | The music folder and CD options. |

Uninstalling leaves these alone. Delete the folder to remove them too.

## Run it from source

You'll need [Node.js](https://nodejs.org) 22 or newer, and
[ffmpeg](https://www.gyan.dev/ffmpeg/builds/) on the PATH for playing on the PC's
speakers, Apple Lossless, CD ripping and editing tags.

```powershell
npm install
npm start
```

Then open http://localhost:3000.

- `npm run dev` restarts the server when files change. `npm test` runs the tests,
  which use throwaway folders and never your music.
- `npm run setup` sets up the secure address from the command line. Add another name
  for the PC with `npm run setup -- --name music.home`.
- Settings: `MUSIC_DIR` sets the music folder before one is chosen, `PORT` and
  `HTTPS_PORT` set the ports (3000 and 3443), and `AUDIO_CENTRAL_HOME` keeps all of
  Audio Central's files in a folder of your choosing (`DATA_DIR`, `CACHE_DIR` and
  `SETTINGS_FILE` set each one).
- Versions up to 0.1.0 kept their files next to the program. They're moved to
  `%LOCALAPPDATA%\Audio Central` the first time a newer version starts.

### Build the installer

```powershell
powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1 -FfmpegDir <folder with ffmpeg.exe>
```

This makes `dist\windows\AudioCentral-Setup-<version>.exe`. It needs Inno Setup 6
(`winget install JRSoftware.InnoSetup`). It bundles:
- Node.js, downloaded from nodejs.org and checked against its published checksums;
- the app;
- ffmpeg, ffplay and ffprobe. Use a GPL build with libcdio, for CD ripping, such as
  Gyan's "full shared" build, the smallest one that has it.

The tray app is compiled with the C# compiler that comes with Windows.

### Screenshots

`node docs/capture-screenshots.mjs http://localhost:3000` retakes the pictures in
this README using Microsoft Edge, with no window shown. Point it at a copy of your
data (`AUDIO_CENTRAL_HOME`) so the plays it makes aren't counted.

### How it's put together

```
server.js        Express server and API
library.js       Reads albums and songs from the music folder
transcode.js     Converts Apple Lossless to AAC for browsers (cached)
hostplayer.js    Plays music through the PC's speakers (ffplay)
devices.js       Open pages that can control each other (live events)
playlists.js     Playlists, one JSON file each in data\playlists
activity.js      Favourites and play history (data\activity.json)
art.js           Album covers (folder, embedded, or MusicBrainz) and Change cover
tags.js          Reads and writes songs' tags (Edit album)
names.js         Folder and file names for ripped and renamed albums
cdrip.js         Rips audio CDs to AAC or FLAC
settings.js      settings.json (music folder, CD options)
paths.js         Where Audio Central keeps its own files
security.js      Refuses changes sent from other websites
certs.js         Home certificates for the secure address (npm run setup: setup.js)
test/            Automated tests (npm test)
public/          The web app: index.html, style.css, and js/ with its code split by
                 feature, loaded in order (main.js starts it). sw.js (the service
                 worker: offline app and downloaded songs), manifest.webmanifest and
                 icons/ make it installable
packaging/       The Windows installer: build.ps1, installer.iss, and the tray app
docs/            The README's pictures and the script that takes them
TODO.md          Planned features
```

## Licence

Audio Central is free software: you can redistribute it and/or modify it under the
terms of the **GNU General Public License**, version 3 or (at your option) any later
version. See [LICENSE](LICENSE).

The Windows installer also includes:
- [Node.js](https://nodejs.org), under the MIT licence;
- [FFmpeg](https://ffmpeg.org), under the GPL version 3, run as separate programs.

Their licences, and where to get FFmpeg's source, are installed in the `licenses`
folder. The album covers in the screenshots belong to their artists and labels, and
are shown only to illustrate the app.
