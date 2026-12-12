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
open. It's made for your home network: nothing is exposed to the internet.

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
  album, ↓ ↑ move through the songs and Enter plays one. Type a name to jump to it
  ("kh" for Khruangbin; the same letter again goes to the next one). On a tablet,
  swipe sideways to move and swipe up to go back.
- **Collections** are your own groups of albums: "Sunday morning", "Road trip",
  "Christmas". Open an album and choose **⋮**, then **Collections…**, to tick the ones it belongs
  in or start a new one; an album can be in any number. Browse them like artists or
  genres. They're shared by everyone at home.
- **Search** albums, artists, songs and playlists as you type (press /) in the list
  and grid, and sort by artist, album, year or recently added. On phones, an A–Z bar
  jumps through long lists.

![The carousel's top level: all albums, artists, genres, decades and favourites](docs/images/browse.jpg)

### Home: what you've been playing

![Home: recently played, recently added and favourites](docs/images/home.jpg)

Home has shelves of recently played and recently added albums, and your favourites
(the ☆ on any album or playlist). Favourites and plays belong to the whole household,
so everyone's devices show the same shelves. Each shelf is a row of covers that
scrolls sideways, whichever layout you use.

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
- **A storage bin** for albums you'd rather not see but can't part with: they're out of
  the way everywhere until you take them out again. Their files aren't touched.
- **Shuffle** an album or a playlist, or everything you're looking at: all albums, a
  genre, artist, decade or collection, your favourites, or a search's results (the
  shuffle button beside the layout buttons). It works wherever you're playing.

![The full-screen player](docs/images/player.jpg)

### Made for phones too

![Audio Central on a phone: Home, an album, and the player](docs/images/phones.jpg)

Phones get a layout made for them, with an A–Z bar for long lists and a full-screen
player. Add Audio Central to the home screen to open it like an app.

### Look after your collection (on the PC)

- **Rip CDs:** put an audio CD in the PC's drive and Audio Central identifies it with
  MusicBrainz and rips it to MP3 or lossless FLAC, by itself if you like.
- **Album covers** come from the album folder, the music files themselves, or
  MusicBrainz (only when the album's title and artist match). **Change cover…** picks
  another cover from MusicBrainz, an image file, or none.
- **Edit album…**, in an open album's ⋮ menu, fixes titles, artists, track numbers, year and genre. Changes are
  saved into the music files' own tags, with the audio copied untouched, and the
  album's folder and files can be renamed to match ("Artist - Album (Year)\01
  Title.flac"), with a preview first.
- **Backups** of your playlists, collections, favourites, plays and storage bin are
  saved every day. **Settings** downloads one to keep somewhere safe and restores any of them;
  see [Your music and your data](#your-music-and-your-data).

## Install on Windows

1. Download `AudioCentral-Setup-<version>.exe` from the
   [Releases page](https://github.com/tomlingo/audio-central/releases).
2. Run it. Windows may warn that the publisher is unknown (the installer isn't
   code-signed yet): choose **More info**, then **Run anyway**.
3. Audio Central opens in your browser. The first time, it asks where your music is
   (your Music folder is suggested).

Audio Central then runs in the background while you're signed in, with an icon by the
clock: right-click it to open Audio Central, start it with Windows, open its log
folder, or quit. Everything it needs is included.

**Updates.** Audio Central looks for new versions on GitHub twice a day, and shows a dot
on its Settings button when there's one. On the PC, open **Settings** and choose
**Update**: it downloads the new version and installs it, once you've said Yes to
Windows. Versions up to 0.7.0 don't have this; download the installer again to update
them.

On other devices at home, open `http://<your-pc-name>:3000` in a browser. The
installer lets devices on private (home) networks through the Windows firewall, on
port 3000 only. Make sure Windows treats your home network as private.

### Your music and your data

Audio Central reads your music folder and never changes it, except when you rip a CD
or use Edit album or Change cover. Its own files are kept in
`%LOCALAPPDATA%\Audio Central`:

| Folder | What's in it |
| --- | --- |
| `data\` | Playlists, collections, favourites and plays, the storage bin, and `backups\` of them. |
| `cache\` | Things that can be rebuilt, like converted songs. Safe to clear. |
| `logs\` | What the server has been doing, for when something goes wrong. |
| `settings.json` | The music folder and CD options. |

Uninstalling leaves these alone. Delete the folder to remove them too.

**Backups.** Once a day Audio Central saves a backup of your playlists, collections,
favourites, plays and storage bin in `data\backups`, and keeps the last 14. In **Settings** on the
PC, **Download a backup** saves one wherever you like (another drive or computer is
safest), and you can restore any backup from there too. Restoring saves how things
were first, so it can be undone.

## Run it from source

You'll need Windows 10 or 11, the [.NET 10 SDK](https://dotnet.microsoft.com/download),
and [ffmpeg](https://www.gyan.dev/ffmpeg/builds/) on the PATH for the tests.

```powershell
dotnet build server
server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe
```

Then open http://localhost:3000, and run the tests with `dotnet test server`.

## Documentation

- [How it's put together](docs/ARCHITECTURE.md): the server's modules and the web
  app's scripts, keeping devices in step, playing on other devices.
- [API](docs/API.md): every endpoint with its payloads, the live events, and the
  commands devices send each other.
- [Configuration](docs/CONFIGURATION.md): environment variables, `settings.json`, and
  what's kept where.
- [Developing](docs/DEVELOPING.md): tests, screenshots and icons, building the
  installer, and releasing.
- [Changelog](CHANGELOG.md)

## Licence

Audio Central is free software: you can redistribute it and/or modify it under the
terms of the **GNU General Public License**, version 3 or (at your option) any later
version. See [LICENSE](LICENSE).

The Windows installer also includes:
- [.NET](https://dotnet.microsoft.com), under the MIT licence;
- [NAudio](https://github.com/naudio/NAudio), under the MIT licence;
- [TagLib#](https://github.com/mono/taglib-sharp), under the GNU Lesser General Public
  License 2.1;
- [LAME](https://lame.sourceforge.io), under the GNU Library General Public License 2,
  to encode MP3 when ripping CDs.

Their licences, and where to get their source, are installed in the `licenses`
folder. The album covers in the screenshots belong to their artists and labels, and
are shown only to illustrate the app.
