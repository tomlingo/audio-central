# How Audio Central is put together

Audio Central is one Node.js server and a web app with no build step. The server
reads a music folder, serves the web app and the songs, and keeps every open page in
step with live events. There's no database, no accounts and no cloud: everything
lives in files on the computer running it.

```
                 ┌──────────── computer running Audio Central ────────────┐
 phones,         │  server.js (Express)                                    │
 tablets,  ◀────▶│   ├─ library.js ── music folder (read; tags written     │
 computers  HTTP │   │                 only by Edit album and CD rips)     │
 (browsers) +SSE │   ├─ transcode.js ─ ffmpeg (Apple Lossless → AAC)       │
                 │   ├─ hostplayer.js ─ ffplay → the computer's speakers   │
                 │   ├─ cdrip.js ──── ffmpeg/libcdio → CD drive            │
                 │   ├─ art.js ────── MusicBrainz + Cover Art Archive      │
                 │   └─ data\ (playlists, collections, favourites, plays)  │
                 └─────────────────────────────────────────────────────────┘
```

## Principles

- **Home only.** It's served on the home network over plain HTTP. Nothing is exposed
  to the internet, and no outside service is needed, except MusicBrainz for covers
  and CD details when they're missing.
- **The household shares everything.** Playlists, collections, favourites and plays
  belong to the home, not to a person. Each device keeps only its own preferences
  (layout, name, "Play on").
- **The music folder is the user's.** Audio Central only reads it, except when asked
  to: ripping a CD, Edit album, Change cover. Anything it can rebuild goes in the
  cache folder.
- **The host is special.** The computer running Audio Central is the only device
  allowed to change settings, browse its folders, edit albums or clear converted
  songs (`isFromHost` in `settings.js`).
- **No build step.** The web app is plain HTML, CSS and JavaScript files, loaded in
  order. What you read is what runs.

## The server

| File | What it does |
| --- | --- |
| `server.js` | Express app: every route (see [API.md](API.md)), start-up, watching the music folder, shutting down cleanly. |
| `paths.js` | Where Audio Central keeps its own files (`%LOCALAPPDATA%\Audio Central` on Windows) and moving files from older versions there. |
| `settings.js` | `settings.json`, the host check, and listing folders for the folder picker. |
| `library.js` | Scans the music folder: reads tags with music-metadata, groups songs into albums (a `Disc N` folder joins the album above it), and keeps an index in the cache so rescans only read changed files. |
| `transcode.js` | Converts Apple Lossless to AAC 256 kbps with ffmpeg, once, into the cache; streams while converting the first time. Finds ffmpeg. |
| `hostplayer.js` | Plays a queue through the computer's speakers with ffplay. ffplay can't pause or seek from outside, so those restart it at the right position. |
| `devices.js` | The device hub: keeps each open page's event stream, the device list and each device's state, and passes commands between devices. |
| `art.js` | Album covers (folder image, embedded artwork, or MusicBrainz), the cover candidates for Change cover, and saving a chosen cover. |
| `tags.js` | Reads tags, and writes them with ffmpeg (`-c copy`, so the audio is untouched). |
| `names.js` | Folder and file names for ripped and renamed albums, and renaming them safely. |
| `cdrip.js` | Watches the CD drive, identifies discs on MusicBrainz, and rips them to AAC or FLAC. Windows only. |
| `playlists.js` | Playlists, one JSON file each. |
| `collections.js` | Collections, in one JSON file. |
| `activity.js` | Favourites and plays, in one JSON file. |
| `backup.js` | Backups of the playlists, collections, favourites and plays (and the CD options) in one JSON file: one a day in `data\backups`, downloading one, and restoring, which saves how things were first. |
| `security.js` | Refuses changes that a browser says come from another website. |
| `jsonfile.js` | Saving JSON files safely, one save at a time (used by every store). |
| `version.js` | Audio Central's version, and how it names itself to MusicBrainz. |

Every store that writes JSON (`playlists.js`, `collections.js`, `activity.js`,
`settings.js`, and the library index) does it through `jsonfile.js`: a temporary file
renamed over the old one, one save at a time, so a crash never leaves half a file.
`backup.js` reads those same stores for a backup, and restoring replaces what each
store holds (`replaceAll` and `replace`), so every page sees the change at once.

### Keeping pages in step

Each open page holds `GET /api/events` open, a Server-Sent Events stream. When
something changes, the server broadcasts an event (`playlists-changed`,
`collections`, `activity`, `library-updated`, `host-state`, `cd`...) and every page
updates itself. Pages send their own changes with ordinary requests. SSE was chosen
over WebSockets because it needs nothing extra, reconnects by itself, and only the
server needs to push.

The music folder is watched (`fs.watch`, recursive). An audio file added, removed or
changed triggers a rescan two seconds later, and pages get `library-updated`.

### Playing somewhere else ("Play on")

Every open page is a **device**, named by the user ("Kitchen tablet").
- **This device:** the page plays songs itself with an `<audio>` element, from
  `/music/...` (or `/stream/...` for converted songs).
- **The computer's speakers:** the page sends the whole queue to `/api/host/play`;
  the server plays it with ffplay and reports progress as `host-state` events. The
  queue lives on the server, so music keeps playing with every page closed.
- **Another device:** the page sends a command (`/api/devices/:id/command`), which
  the server passes to that device's event stream. That device plays the song from
  its own copy of the library (within the album or playlist it belongs to, or the
  exact list sent for a shuffle) and reports its state back, which the controlling
  page shows in its player bar. Each device chooses whether others may play on it
  (always, ask, never).

Browsers only allow sound after someone has touched the page, so a device that hasn't
been touched yet reports "needs a tap" in its state.

### Counting plays

A song counts as played after 30 seconds. A page counts its own plays and reports
them (`/api/activity/played`); the server counts music on the computer's speakers
itself, every 5 seconds. Plays and favourites are keyed by album folder or playlist
id, and Edit album moves them when it renames a folder.

## The web app

`public\index.html` holds the page's markup, including every dialog; `style.css` holds
all the styles. The scripts in `public\js\` are classic scripts (not modules) sharing
one global scope, loaded in this order:

| File | What it does |
| --- | --- |
| `core.js` | Shared state and small helpers: page elements, this device (`me`), the player, icons, `fetchQuick`, `postJson`. |
| `cache.js` | Conversion status badges for Apple Lossless songs. |
| `playback.js` | Play buttons, playing on this page, reporting this device's state, and obeying commands from other devices. |
| `remote.js` | Controlling the host or another device, the player bar, skipping; `playAll`. |
| `device-picker.js` | The "Play on" picker. |
| `full-player.js` | The full-screen player and its slide animations. |
| `connection.js` | Choosing where to play, the event stream, and the "can't reach Audio Central" notice. |
| `cd.js` | The CD panel and ripping. |
| `settings.js` | Settings, short messages (toasts), the converted-songs summary, backups (download, restore, the list kept), confirmations. |
| `library.js` | Drawing albums and songs, the now-playing highlight, colours taken from covers. |
| `playlists.js` | Playlists. |
| `browse.js` | Search, sorting, browsing by artist, genre, decade or collection, the carousel's levels and trail, the A–Z bar. |
| `collections.js` | Collections: state, the dialog, and the album's button. |
| `shuffle.js` | Shuffle buttons and what they play. |
| `home.js` | Home's shelves, favourites, counting plays. |
| `covers.js` | Change cover (host only). |
| `edit-album.js` | Edit album (host, computers only). |
| `layouts.js` | Opening albums, the list, grid and carousel layouts, the tabs, the layout switch. |
| `grid-panel.js` | The panel that shows an open album's songs in the grid and carousel. |
| `keys.js` | Keyboard and swipe controls in the carousel. |
| `welcome.js` | The welcome on first start. |
| `main.js` | Start-up: loads everything and connects. |

A function in one script can call one in another, as long as it's only called after
everything has loaded. Start-up work that needs several scripts runs in `main.js`,
last.

### Large libraries

- **Songs are drawn when their album first opens.** Every song is known straight away
  (`songsByPath`), but its row only exists once its album has been opened.
- **The server compresses responses** (except the event stream), so the library list
  shrinks to about a tenth.
- **Rescans are cheap.** The library index remembers each file's size and modified
  time, so a rescan only reads the tags of files that changed.

### Layouts

The list, grid and carousel layouts are the same elements styled differently (classes
on `<html>`: `layout-grid`, `layout-carousel`). The carousel browses in levels: a top
level of choices, then groups (artists, genres...), then albums, then songs. The
level above peeks in at the top, and a trail shows the way back. Narrow screens (phones)
get a layout of their own (`mobile-ui`) and never the carousel.

### Colours

Every colour comes from about twenty named colours (`--page`, `--card`, `--text`,
`--accent`...) in `style.css` (the "Colours" block). The full-screen player sets them to dark
values for itself, as it sits over the blurred cover. Changing the theme means
changing those values.

## Windows packaging

`packaging\windows\build.ps1` puts together:
- Node.js, downloaded and checked;
- the app;
- a pinned GPL ffmpeg;
- the tray app, `tray\AudioCentral.cs`, compiled with the C# compiler built into
  Windows.

Then `installer.iss` (Inno Setup) makes the installer. The tray app runs the server
hidden while the user is signed in, writes its log, and restarts it if it stops. It
asks the server to stop by closing its input (`AUDIO_CENTRAL_STDIN_STOP`), so the
server also stops if the tray app dies. GitHub builds and publishes the installer
when a version tag is pushed: see [DEVELOPING.md](DEVELOPING.md).

## Things that were removed

Up to 0.2.0, phones could download albums to play away from home. That needed a home
certificate authority, an `https` address and a service worker. It was removed in
0.3.0 to keep Audio Central simple. The code is in the `v0.2.0` tag, and `TODO.md`
notes what to rethink before bringing it back.
