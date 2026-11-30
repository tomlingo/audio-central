# Changelog

All notable changes to Audio Central are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/tomlingo/audio-central/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/tomlingo/audio-central/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/tomlingo/audio-central/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/tomlingo/audio-central/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tomlingo/audio-central/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tomlingo/audio-central/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tomlingo/audio-central/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tomlingo/audio-central/releases/tag/v0.1.0
