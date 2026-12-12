# How Audio Central is put together

Audio Central is one Windows program and a web app with no build step. The program
(C# on .NET 10, in `server\AudioCentral.Server`) reads a music folder, serves the web
app and the songs, and keeps every open page in step with live events. It also puts
an icon by the clock, plays on the computer's speakers and rips CDs. There's no
database, no accounts and no cloud: everything lives in files on the computer running
it.

```
                 ┌──────────── computer running Audio Central ─────────────┐
 phones,         │  Audio Central.exe (ASP.NET Core)                         │
 tablets,  ◀────▶│   ├─ Library ──── music folder (read; tags written only   │
 computers  HTTP │   │                by Edit album and CD rips, TagLib#)    │
 (browsers) +SSE │   ├─ Transcoder ─ Apple Lossless → FLAC (own encoder)     │
                 │   ├─ Playback ─── Windows audio (NAudio) → speakers,      │
                 │   │                media keys and lock screen             │
                 │   ├─ Cd ───────── the CD drive (read directly) → FLAC     │
                 │   │                (own encoder) or MP3 (LAME)            │
                 │   ├─ CoverArt ─── MusicBrainz + Cover Art Archive         │
                 │   ├─ Tray ─────── the icon by the clock, the log          │
                 │   └─ data\ (playlists, collections, favourites, plays)    │
                 └───────────────────────────────────────────────────────────┘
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
  songs (`Settings.IsFromHost`).
- **Windows-first.** The program uses what Windows offers: Windows audio and its
  media controls, the CD drive's own requests, Media Foundation to decode songs.
- **No build step for the web app.** It's plain HTML, CSS and JavaScript files,
  loaded in order. What you read is what runs.

## The server

| File | What it does |
| --- | --- |
| `Program.cs` | Start-up, every route (see [API.md](API.md)), watching the music folder, counting plays on the speakers, shutting down cleanly. |
| `AppPaths.cs` | Where Audio Central keeps its own files (`%LOCALAPPDATA%\Audio Central`) and where the web app is. |
| `Settings.cs` | `settings.json`, the host check, and listing folders for the folder picker. |
| `Json.cs` | Saving JSON files safely, one save at a time (used by every store), and the JSON helpers. |
| `Library\MusicLibrary.cs` | Scans the music folder: reads tags, groups songs into albums (a `Disc N` folder joins the album above it), and keeps an index in the cache so rescans only read changed files. |
| `Library\SongInfo.cs` | Reads one song's tags and details with TagLib#. |
| `Library\Mp4Header.cs` | What TagLib# reads differently in `.m4a` files: Apple Lossless's real sample rate and bit depth, and bitrates from the size of the audio. |
| `Library\SongTags.cs` | Reads and writes the tags Edit album shows, checking each file before it replaces the original. |
| `Library\AlbumNames.cs` | Folder and file names for ripped and renamed albums, and renaming them safely. |
| `MusicWatcher.cs` | Watches the music folder; a change triggers a rescan two seconds later. |
| `Transcoder.cs` | Converts Apple Lossless to FLAC once, into the cache (Windows decodes, `FlacEncoder` encodes); the first time, plays the cache file as it's written. |
| `Audio\FlacEncoder.cs` | Audio Central's own FLAC encoder, for converted songs and CD rips. It writes a frame at a time, so its output plays while it's written. |
| `Audio\Mp3Encoder.cs` | Encodes CD rips to MP3 with LAME (`libmp3lame.dll`, from the NAudio.Lame package), at variable bitrate quality V0. |
| `CoverArt.cs` | Album covers (folder image, embedded artwork, or MusicBrainz), the cover candidates for Change cover, and saving a chosen cover. |
| `Playback\HostPlayer.cs` | Plays a queue through the computer's speakers with Windows audio (WASAPI, through NAudio), following the default speakers or headphones. |
| `Playback\JoinedSongs.cs` | Songs joined into one unbroken stream (HLS) for Safari, made a piece at a time. The page asks for it with `POST /api/joined`. |
| `Audio\SongLength.cs` | Exactly where the music starts and ends in a song, leaving out the silence MP3 encoders add. |
| `Audio\Mp4Flac.cs` | Wraps FLAC frames in MP4 pieces for the joined stream. |
| `Playback\SongDecoder.cs` | Opens a song for Media Foundation to decode, so it can still be renamed or tagged while it plays. |
| `Playback\MediaControls.cs` | Windows' media controls: the media keys, the volume flyout and the lock screen. |
| `Playback\SilentOutput.cs` | An output that plays to nowhere, for tests and test copies (`HOST_PLAYBACK=silent`). |
| `Cd\CdDrive.cs` | The CD drive through Windows' own CD requests: the table of contents, raw audio, disc changes, eject. |
| `Cd\CdRipper.cs` | Watches the drive, identifies discs on MusicBrainz, and rips them, encoding each track as it's read (FLAC with `FlacEncoder`, MP3 with `Mp3Encoder`) and then tagging it with TagLib#. |
| `DeviceHub.cs` | Keeps each open page's event stream, the device list and each device's state, and passes commands between devices. |
| `Stores\Playlists.cs` | Playlists, one JSON file each. |
| `Stores\Collections.cs` | Collections, in one JSON file. |
| `Stores\Activity.cs` | Favourites and plays, in one JSON file. |
| `Stores\StorageBin.cs` | The storage bin (albums kept but not listed), in one JSON file. |
| `Stores\Backups.cs` | Backups of the playlists, collections, favourites and plays, the storage bin and the CD options: one a day in `data\backups`, downloading one, and restoring, which saves how things were first. |
| `Updater.cs` | Looks for new releases on GitHub, and when asked, downloads the installer, checks its SHA-256 and runs it. |
| `Security.cs` | Refuses changes that a browser says come from another website. |
| `Tray\TrayApp.cs` | The icon by the clock and its menu; a second copy just opens the page. |
| `Tray\ServerLog.cs` | The log (`logs\server.log`) when running from the tray. |
| `AppVersion.cs` | Audio Central's version, and how it names itself to MusicBrainz and GitHub. |

Every store that writes JSON (playlists, collections, favourites and plays, settings,
the library index) does it through `Json.WriteFileAsync`: a temporary file renamed
over the old one, one save at a time, so a crash never leaves half a file. Backups
read those same stores, and restoring replaces what each store holds, so every page
sees the change at once.

### Updating itself

`Updater` downloads a release's installer into `cache\updates` and runs it silently
with `/UPDATE=1`. Windows asks for permission, so the server stays open until the
installer sets a named event (`Local\AudioCentralUpdate`) just before it replaces the
program; if the installer ends without setting it, the update wasn't allowed and
nothing has changed. The installer starts the new version when it's done, and the page
that asked reloads itself. The event's name and `/UPDATE` are in both `Updater.cs` and
`packaging\windows\installer.iss`. An old version always runs the new version's
installer, so keep both working there.

### Keeping pages in step

Each open page holds `GET /api/events` open, a Server-Sent Events stream. When
something changes, the server broadcasts an event (`playlists-changed`,
`collections`, `activity`, `storage`, `library-updated`, `host-state`, `cd`...) and every page
updates itself. Pages send their own changes with ordinary requests. SSE was chosen
over WebSockets because it needs nothing extra, reconnects by itself, and only the
server needs to push.

The music folder is watched (recursively, by `MusicWatcher`). An audio file added, removed or
changed triggers a rescan two seconds later, and pages get `library-updated`.

### Playing somewhere else ("Play on")

Every open page is a **device**, named by the user ("Kitchen tablet").
- **This device:** the page plays songs itself with an `<audio>` element, from
  `/music/...` (or `/stream/...` for converted songs). Browsers that play HLS (Safari,
  Chrome) are sent the queue joined into one stream instead (`JoinedSongs.cs`), so
  there's no gap: `player.joined` says where each song starts in it, `songTime()`,
  `songLength()` and `seekSong()` work within the song playing, and skipping inside
  the stream is a seek. Songs that can't be joined, and other browsers, play one at a
  time with two `<audio>` elements: in a song's last 30 seconds the other one loads
  the next song, and they swap when it ends. `audio` is always the one playing;
  listen to it with `onAudio`, not `addEventListener`.
- **The computer's speakers:** the page sends the whole queue to `/api/host/play`;
  the server plays it with Windows audio and reports progress as `host-state` events.
  The queue lives on the server, so music keeps playing with every page closed, and
  the media keys and lock screen control it too.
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
| `update.js` | New versions: the Updates part of Settings and the dot on the Settings button. |
| `library.js` | Drawing albums and songs, the now-playing highlight, colours taken from covers. |
| `playlists.js` | Playlists. |
| `browse.js` | Search, sorting, browsing by artist, genre, decade or collection, the carousel's levels and trail, the A–Z bar. |
| `collections.js` | Collections: state and the dialog. |
| `storage-bin.js` | The storage bin: what's in it, and `listedAlbums` (everything else). |
| `album-menu.js` | An open album's ⋮ menu. |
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

`packaging\windows\build.ps1` publishes the program self-contained (.NET comes with
it) as `Audio Central.exe`, with the web app (`public\`). Then `installer.iss` (Inno Setup) makes the installer. The program runs in the background
while the user is signed in, with its icon by the clock and its log in `logs\`.
GitHub builds and publishes the installer when a version tag is pushed: see
[DEVELOPING.md](DEVELOPING.md).

Up to 0.6.0, Audio Central ran on Node.js (Express), with a separate tray program,
ffplay for the speakers and libcdio for CDs. That code is in the `v0.6.0` tag.

## Things that were removed

Up to 0.2.0, phones could download albums to play away from home. That needed a home
certificate authority, an `https` address and a service worker. It was removed in
0.3.0 to keep Audio Central simple. The code is in the `v0.2.0` tag, and `TODO.md`
notes what to rethink before bringing it back.
