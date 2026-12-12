# Changelog

All notable changes to Audio Central are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.10.0] - 2026-12-12

A storage bin for albums you want to keep but not see, and a tidier open album.

### Added

- A storage bin, for albums you want to keep but not see. **Dump into storage bin**, in
  an open album's ⋮ menu, takes it out of browsing, search, Home, collections and shuffle, on
  every device. Its files stay where they are, and playlists with its songs still play
  them. **Storage bin**, last in the row above the albums, shows what's in it, to play
  or to take out again. Backups include it.

### Changed

- An open album has two buttons, **Shuffle** and **⋮**, instead of a row of them. The
  ⋮ menu holds adding the album to a playlist, **Collections…**, **Edit album…** and the
  storage bin.

## [0.9.0] - 2026-12-12

Songs play with no gap between them in Safari and Chrome, and smaller CD rips are MP3
instead of AAC.

### Changed

- CDs are ripped to MP3 instead of AAC 256 kbps when you choose smaller files: LAME's
  best variable bitrate (V0, about 245 kbps), which nearly everything plays. If you had
  chosen AAC, it's now MP3. Albums already ripped to AAC stay as they are, and putting
  their CD in again doesn't rip them twice.
- Songs follow each other with no gap when playing in Safari (iPhones, iPads and
  Macs) and Chrome: the server joins them into one unbroken stream, decoded and sent
  as FLAC, so nothing is lost. Songs are joined while they share a sample rate and bit
  depth, up to a few hours at a time. In other browsers, such as Firefox, the next
  song loads before the one playing ends, which leaves only a very short gap.
- The lock screen and media controls show the song playing, its cover and its own
  length.

### Removed

- ffmpeg is no longer included or needed, nor is the `FFMPEG_PATH` setting.

## [0.8.1] - 2026-12-12

### Changed

- For developers: the scripts that make the README's pictures and the app icons are
  written in C# instead of JavaScript, so nothing needs Node.js any more.

### Removed

- Code, colours and a logo file that nothing used.

### Fixed

- In the list view, closing an album could leave it open as an empty space where its
  songs had been. It now always finishes closing, even if the page was busy.
- For developers: a CD ripping test no longer fails now and then.

## [0.8.0] - 2026-12-12

Audio Central can now update itself from Settings.

### Added

- Audio Central looks for new versions on GitHub shortly after starting and twice a
  day. When there's one, the Settings button on the computer running it gets a dot, and
  **Settings** has an **Update** button that downloads it, checks it and installs it.
  `UPDATES=off` turns this off. This works from this version on: install this one by
  hand.
- For developers: `dev.ps1` runs a test copy that's built and restarted when the server's
  code is saved, F5 in Visual Studio runs the same test copy, and tests use the API of
  the running program.

## [0.7.0] - 2026-12-05

Audio Central is now a Windows program written in C#, with no Node.js: music on the
computer plays through Windows audio and shows in Windows' media controls, CDs are
read straight from the drive, and Apple Lossless songs reach browsers as lossless
FLAC. ffmpeg is only used for AAC rips, from a small LGPL build.

### Changed

- Audio Central is now a Windows program written in C# (.NET 10) instead of a Node.js
  server. The web app, the API, the data folder and its files stay the same, so
  playlists, collections, favourites, plays and settings carry over.
- Apple Lossless songs reach browsers as FLAC instead of AAC 256 kbps, so nothing is
  lost. Windows decodes them and Audio Central's own FLAC encoder writes them; the
  first time, a song plays while it's converted. Songs converted to AAC before are
  removed from the cache and converted again when they're next played.
- CD rips to FLAC are encoded by Audio Central itself. Only AAC rips use ffmpeg, and
  the installer's ffmpeg is a small LGPL build that does only that, instead of the full
  GPL build. Tags and covers of rips are written with TagLib#. Without ffmpeg, CDs can
  still be ripped to FLAC.
- Music on the computer's speakers plays through Windows audio instead of ffplay.
  Pausing, seeking and changing the volume act on the playing song instead of
  restarting it, the volume follows a curve (equal steps sound equally louder), and
  the music follows the default speakers or headphones.
- CDs are read straight from the drive instead of through ffmpeg and libcdio, and each
  track is encoded as it's read, with no temporary copy of the disc. A part of the disc
  that won't read is tried again, then a sector at a time; if it still won't, the rip
  stops and says where.
- Edit album writes tags with TagLib# instead of ffmpeg, so only the tags change. Each
  song is written to a hidden copy and checked before it replaces the original. MP3
  tags are written as ID3v2.3.
- The icon by the clock is part of the same program; there's no separate tray app. A
  second copy started while one is running opens its page.
- Lossy songs no longer report a bit depth.
- The library index is `cache\library-index-windows.json`, so the first scan after
  updating reads every song once.

### Added

- Windows' media controls (media keys, the volume flyout, the lock screen) show the
  song playing on the computer and its cover, and can pause, skip, seek and stop it.
- A song playing on the computer's speakers can be renamed or have its tags saved.
- Apple Lossless songs show their bitrate, and 88.2 and 96 kHz ones their real sample
  rate. A year kept in an ID3v2.4 tag's `TYER` frame is found.
- `HOST_PLAYBACK` (`off`, or `silent` for trying things out), `TRAY=off` and
  `AUDIO_CENTRAL_PUBLIC` settings (see `docs\CONFIGURATION.md`).

### Removed

- Node.js, from the installer and from running from source (the .NET 10 SDK builds it
  now). The installer removes the old `node` and `app` folders when updating.
- `FFPLAY_PATH` and `AUDIO_CENTRAL_STDIN_STOP`.
- Playing songs on the computer's speakers that Windows can't decode, which ffmpeg
  used to do. Ogg Vorbis and Opus play there with Microsoft's Web Media Extensions.
- Moving data from next to the program (versions up to 0.1.0): update to 0.6.0 first.
- Running on macOS and Linux.

## [0.6.0] - 2026-11-29

Backups of your playlists, collections, favourites and plays, a simpler Home, and
two fixes.

### Added

- Clicking "Audio Central" in the header goes to Home, at the top of the page.
- Backups of playlists, collections, favourites and plays (and the CD options). One is
  saved each day in `data\backups`, and the last 14 are kept. Settings on the host
  downloads one, and restores one from a file or from those kept; restoring saves how
  things were first, so it can be undone.

### Changed

- Home no longer shows the list, grid and carousel buttons: Home looks the same in
  every layout, so they did nothing there.

### Removed

- Home's Rediscover shelf (albums not played for three months). Home now has
  Recently played, Recently added and Favourites.

### Fixed

- The Play on button is readable again while music plays on another device or the
  computer's speakers: its name was dark on dark.
- When the computer's speakers can't do what was asked ("Song not found", no ffplay),
  the answer says why again: the message was sent as `error: null`.

## [0.5.1] - 2026-11-28

Faster with big libraries, two small fixes, and technical documentation.

### Added

- Technical documentation in `docs`: how Audio Central is put together, the API
  (every endpoint, payload, live event and device command), configuration, and
  developing and releasing. A test keeps the API description in step with the server.

### Changed

- Faster with big libraries: the library loads without checking Apple Lossless songs
  one at a time, the play buttons no longer all redraw every second while another
  device is playing, and Home is redrawn only when it's showing.
- Audio Central names its real version to MusicBrainz (it said 0.1).

### Fixed

- Missing songs in a playlist keep their "–" mark; it used to turn into a ▶ that
  played nothing.
- Two quick changes to settings can no longer overlap while saving.

## [0.5.0] - 2026-11-28

Collections of albums, and shuffle.

### Added

- Collections: the household's own groups of albums. An open album's
  **Collections…** button ticks the collections it's in, makes new ones, and renames
  or deletes them; an album can be in any number. Browse them like artists or genres
  (a chip in the list and grid, a choice in the carousel). Kept on the server in
  `data\collections.json`, shared by every device, and they follow albums that Edit
  album renames.
- Shuffle: albums and playlists have a Shuffle button, and the Albums tab has one
  for whatever it's showing (all albums, a genre, artist, decade or collection,
  favourites, or search results). It plays on this device, the computer's speakers
  or another device; a shuffle is up to 500 songs.

### Fixed

- Covers on group cards and the carousel's choices vary: each card prefers a cover
  no earlier card shows, so an album tagged with several genres (or the album that
  sorts first) no longer stands for all of them.
- An open album that gets filtered out (by a group, a collection or a search), or
  hidden when the carousel shows its choices, closes instead of leaving its songs
  showing.

## [0.4.0] - 2026-11-28

New colours, simpler browsing in the carousel, and releases built by GitHub.

### Added

- Releases are built and published by GitHub when a version tag is pushed, and the
  tests run on every push. The installer build downloads a pinned, checked ffmpeg
  instead of using the one on the build machine.

### Changed

- New colours: a mid-grey "storm" background with a coral accent, instead of the
  near-black and amber that looked a lot like Plex. The logo (a record with a coral
  label) and app icons follow. Every colour now comes from a few named ones at the
  top of the stylesheet, so changing them (or adding a light theme later) is a
  small edit.
- Home keeps its rows of covers in the carousel layout too, instead of turning each
  shelf into a carousel: Home isn't one of the carousel's levels. It's also the same
  width in every layout (the grid's), and choosing the carousel while on Home goes
  to the albums.
- Home's play buttons match the grid's: dark over the cover, shown on hover on
  computers.
- The carousel has no search any more: its results didn't fit browsing in levels.
  Instead, typing jumps along the level showing to the first name starting with
  what's typed ("The" can be left off), or to a song in an open album; the same
  letter again goes to the next one. Search is unchanged in the list and grid.

## [0.3.0] - 2026-11-28

Audio Central is for use at home, over the home network.

### Removed

- Downloading albums and playlists to phones, the "Downloaded" filter and offline
  mode. Phones that downloaded music should remove the old home-screen app (or the
  site's data) to free the space: those songs can't be played any more.
- The secure address (`https://…:3443`), the home certificates, the phone setup
  page (`/setup`), **Turn on phone access** and `npm run setup`. The certificates
  already made are left in `data\certs` and can be deleted.
- The service worker. Browsers that had it clear its copies away by themselves.

### Changed

- The welcome on first start only asks where the music is.
- When Audio Central can't be reached, the page says so (the PC is off, or the
  device isn't on the home network).

## [0.2.0] - 2026-11-28

Runs as an installed Windows app.

### Added

- A Windows installer (`packaging\windows\build.ps1`, Inno Setup) with Node.js and
  ffmpeg included, a firewall rule for home networks, and a tray app that keeps the
  server running, restarts it if it stops, and offers Open, Start with Windows,
  Open log folder and Quit.
- A welcome the first time Audio Central is opened on the host: choose the music
  folder and whether phones may download music.
- **Turn on phone access** in Settings on the host sets up the secure address from
  the browser, with no restart (`npm run setup` still works).
- An ffmpeg installed with Audio Central (in an `ffmpeg` folder next to it) is
  used before one on the PATH.
- A README describing Audio Central and its features, with screenshots and a short
  preview, and `docs/capture-screenshots.mjs` to retake them.

### Changed

- Licensed under the GNU General Public License, version 3 or later (was
  unlicensed). The installer shows the licence.
- Settings, data and the cache live in the user's app data folder
  (`%LOCALAPPDATA%\Audio Central` on Windows) instead of next to the program, ready
  for installing it in Program Files. Older copies are moved across on first start.
- Before a music folder is chosen, the user's own Music folder is used (was
  `C:\Music`).

## [0.1.0] - 2026-11-28

The first version: a home music server played through a web app, run from source
(`npm install`, `npm start`).

### Added

- Music library read from a folder, with covers from the album folder, the files'
  own artwork or MusicBrainz, and conversion of formats browsers can't play.
- Playback in the browser or through the host computer's speakers, with a device
  picker to control playback on other devices, and a full-screen player.
- Home shelves (recently played, recently added, favourites, rediscover), with
  favourites and plays shared by the whole household.
- Browsing by artist, genre and decade, search by kind (albums, artists, songs,
  playlists), sorting, and an A–Z bar on phones.
- List, grid and carousel layouts; the carousel browses in levels, with keyboard
  and swipe controls.
- Playlists.
- CD ripping on the host, identified with MusicBrainz.
- Album editing on the host (titles, artists, numbers, year, genre, cover), saved
  into the files' tags, with optional renaming of folders and files.
- A home certificate authority (`npm run setup`) for a secure address on the home
  network, so phones can install the app and download albums and playlists to play
  offline.

[Unreleased]: https://github.com/tomlingo/audio-central/compare/v0.10.0...HEAD
[0.10.0]: https://github.com/tomlingo/audio-central/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/tomlingo/audio-central/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/tomlingo/audio-central/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/tomlingo/audio-central/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/tomlingo/audio-central/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/tomlingo/audio-central/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/tomlingo/audio-central/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/tomlingo/audio-central/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tomlingo/audio-central/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tomlingo/audio-central/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tomlingo/audio-central/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tomlingo/audio-central/releases/tag/v0.1.0
