# Audio Central API

Everything the web app does goes through this HTTP API, served by Audio Central's
server (`server\AudioCentral.Server`) on the same port as the app (3000 by default).
Other apps on the home network (a phone app, a script) can use it too.

> **Not stable yet.** Until 1.0, endpoints and payloads may change between versions.
> The changelog notes changes that affect them.

- [Conventions](#conventions)
- [Live events](#live-events) · [Devices and remote control](#devices-and-remote-control)
- [Library and songs](#library-and-songs) · [Covers](#covers) · [Edit album](#edit-album)
- [Converted songs](#converted-songs) · [Playlists](#playlists) · [Collections](#collections)
- [Favourites and plays](#favourites-and-plays) · [Storage bin](#storage-bin) · [Backups](#backups) · [Settings](#settings) · [Updates](#updates) · [CD ripping](#cd-ripping)
- [The computer's speakers](#the-computers-speakers)

## Conventions

- **JSON in, JSON out.** Requests with a body send `Content-Type: application/json`
  (except uploading a cover image). Responses are JSON unless noted.
- **Errors** come as `{ "error": "A sentence for people" }` with a 4xx or 5xx status.
  The messages are written to be shown as they are.
- **Who may call.** Anything on the home network can read and play. Some changes are
  **host only**: they're accepted only from the computer running Audio Central itself
  (`127.0.0.1` / `::1`), and answer `403` from anywhere else. They're marked below.
- **Other websites can't make changes.** Any request other than GET, HEAD or OPTIONS
  is refused (`403`) if the browser says it comes from another site (`Sec-Fetch-Site`
  other than `same-origin` or `none`, or an `Origin` for another host). Tools such as
  curl or a phone app send neither header and are allowed. See `Security.cs`.
- **Albums are known by their folder**, relative to the music folder, and **songs by
  their path**, relative to the music folder. Both use the separator of the computer
  running Audio Central (`\` on Windows): send them back exactly as received.
- **Album keys** for favourites and plays are `album:<folder>`; playlist keys are
  `playlist:<id>`.
- **Times** are ISO 8601 strings (`"2026-11-28T10:15:00.000Z"`) or, where noted,
  milliseconds since 1970.

## Live events

`GET /api/events?id=<device id>&name=<name>&kind=phone|tablet|computer`

A [Server-Sent Events](https://developer.mozilla.org/docs/Web/API/Server-sent_events)
stream. Holding it open makes the caller a **device** others can see in "Play on",
and is how every change reaches open pages without them asking. `id` is any
6–64 characters of `[A-Za-z0-9_-]` (one is made up if it's missing); `name` is up to
40 characters. A comment line is sent every 25 seconds to keep the connection open.

| Event | Data | When |
| --- | --- | --- |
| `hello` | `{ id }` | First, on connecting. Pages catch up on anything missed. |
| `devices` | `[{ id, name, kind }]` | A device connects, leaves or is renamed. |
| `state` | `{ id, state }` | A device reports what it's playing ([device state](#device-state)). On connecting, one per device that has a state. |
| `command` | [a command](#commands) | Another device controls this one. |
| `host-state` | [host state](#host-state) | The computer's speakers start, stop, skip... |
| `library-updated` | `{}` | Songs added, removed or changed, a cover changed, or converted songs cleared. Refresh without stopping playback. |
| `library-changed` | `{ root }` | The music folder itself changed. Reload the library. |
| `cache-status` | `{ path, status }` | A song started or finished converting ([statuses](#converted-songs)). |
| `playlists-changed` | `{}` | Any playlist changed. Fetch them again. |
| `collections` | `[collection]` | Any collection changed: the whole list ([shape](#collections)). |
| `activity` | `{ favourites, played }` | A favourite or a play ([shape](#favourites-and-plays)). |
| `storage` | `[folder]` | An album went into or came out of the storage bin: the whole list ([shape](#storage-bin)). |
| `cd` | [CD state](#cd-ripping) | Anything about the CD drive or a rip. |
| `update` | [update state](#updates) | A check for a new version, or progress installing one. |

## Devices and remote control

Each open page is a device. To play on another device, a page sends it a command;
the other device reports back what it's playing.

### `POST /api/devices/:id/command`

Sends a [command](#commands) to device `:id`, delivered as its `command` event.

- Body: `{ "action": "...", ...arguments, "from": { "id": "<sender id>", "name": "<sender name>" } }`
- `200 { "ok": true }`, or `404` if the device isn't connected.

The receiving device decides whether to obey: each device's "Other devices playing
here" setting is `always`, `ask` (a prompt on that device; the sender is told through
the device's state `error`) or `never`.

### `POST /api/devices/:id/state`

A device reports its own [state](#device-state); everyone gets a `state` event.

- Body: `{ "state": { ... } }` · `200 { "ok": true | false }`

### `POST /api/devices/:id/name`

Renames a device. Body: `{ "name": "Kitchen tablet" }` · `200 { "ok": true | false }`

### Commands

| `action` | Arguments | Does |
| --- | --- | --- |
| `play` | `path`, `index`, `playlist` (an id or `null`), optionally `paths` | Plays the song at `path`: within playlist `playlist` if given, else within its album. With `paths` (a shuffle), plays exactly those songs in that order, starting at `path`, skipping any it doesn't know. |
| `pause` / `resume` / `stop` | | |
| `next` / `previous` | | `previous` goes to the start of the song if it's more than 3 seconds in. |
| `seek` | `position` (seconds) | |
| `volume` | `volume` (0–100) | |

### Device state

```json
{
  "track": { "path": "CAKE\\Pressure Chief\\01 Wheels.mp3", "title": "Wheels", "artist": "CAKE", "duration": 198.06 },
  "index": 0,
  "queueLength": 11,
  "playlist": null,
  "playing": true,
  "paused": false,
  "position": 42.3,
  "volume": 80,
  "error": null,
  "accepts": "always",
  "volumeFixed": false
}
```

`error` is a message for whoever is controlling the device ("needs a tap on its
screen to start playing", "said not now"); `accepts` is the device's "Other devices
playing here" setting; `volumeFixed` is true where the page can't set the volume
(iPhones). `track` is `null` when nothing is loaded.

## Library and songs

### `GET /api/library`

Every album in the music folder. The first call after starting may take a while on a
big library; later ones come from an index kept in the cache folder.

```json
{
  "albums": [
    {
      "artist": "CAKE",
      "album": "Pressure Chief",
      "year": 2004,
      "folder": "CAKE\\Pressure Chief",
      "added": 1795710708753,
      "genres": ["Indie / Alternative"],
      "format": { "label": "MP3 · 320 kbps", "lossless": false, "hiRes": false },
      "art": "/api/art?folder=CAKE%5CPressure%20Chief",
      "tracks": [
        {
          "title": "Wheels",
          "artist": "CAKE",
          "track": 1,
          "disc": null,
          "duration": 198.06,
          "path": "CAKE\\Pressure Chief\\01 Wheels.mp3",
          "quality": { "codec": "MP3", "lossless": false, "bitrate": 320, "bitsPerSample": null, "sampleRate": 44100, "vbr": false },
          "transcode": false,
          "url": "/music/CAKE/Pressure%20Chief/01%20Wheels.mp3"
        }
      ]
    }
  ]
}
```

- `artist` is the album artist (from the tags, else the folder name); a song's own
  `artist` can differ. `year`, `track` and `disc` may be `null`; `genres` may be empty.
- `added` is when the album first appeared (ms since 1970).
- Songs in a `Disc 1`, `CD 2`... subfolder belong to the album in the folder above.
- `art` is the album's cover address (it gains `&v=` after Change cover, so it's
  fetched again).
- `url` is where to play the song: `/music/...` for files browsers can play, or
  `/stream/...` for Apple Lossless, which is converted (`transcode: true`). Songs that
  need converting also have `cacheStatus` ([statuses](#converted-songs)).

### `POST /api/library/rescan` · host only

Scans the music folder again now (changes are normally noticed by themselves).
`200 { "changed": true, "albums": 13, "songs": 121 }`

### `GET /music/<path>`

A song file, as it is, with range requests (for seeking). Only audio files inside
the music folder are served (`.mp3 .m4a .flac .wav .ogg .opus .aac .wma`).

### `GET /stream/<path>`

An Apple Lossless song converted to FLAC (`audio/flac`), which is lossless too. The
first time, it streams while converting, with the length and checksum in its header
left as unknown; afterwards it's served from the cache, with seeking.

### `POST /api/joined`

Joins songs into one unbroken stream, so a page can play them with no gaps between
them. Body: `{ "paths": ["…"] }`, in playing order. As many as can be joined are, from
the first: they must share a sample rate, bit depth and number of channels, and there's
a limit of a few hours (or less when songs have to be decoded to find their length).
`songs` lists those joined; ask again from the next for the rest. `422` means the
first song can't be joined to others: play it on its own.

`200 { "url": "/joined/<id>/songs.m3u8", "duration": 2717.3, "songs": [{ "path": "…", "start": 0, "duration": 681.2 }] }`

`start` is where each song begins in the stream, in seconds.

### `GET /joined/:id/:file`

The stream (HLS): `songs.m3u8` lists the pieces, `header.mp4` is their shared header,
and `0.m4s`, `1.m4s`… are about six seconds each of FLAC in MP4, made when asked for.
The server keeps the last few streams; `404` means to ask for it again.

## Covers

### `GET /api/art?folder=<folder>`

The album's cover image, from (in order):
1. an image in the album folder (or its `Disc N` subfolders): one named like `cover`,
   `folder` or `front` first, otherwise the largest;
2. the music files' own artwork;
3. MusicBrainz, only when the title and artist match or the files carry MusicBrainz
   IDs. It's then saved as `cover.jpg` in the folder.

`404` when there's none. Sent with `Cache-Control: no-cache`.

### `GET /api/art/candidates?folder=<folder>[&artist=…&album=…]` · host only

Covers to choose from on MusicBrainz, for Change cover. `artist` and `album` search
for something other than the album's own tags.

```json
{ "candidates": [{ "id": "<release group id>", "title": "…", "artist": "…", "year": 2004, "thumb": "https://coverartarchive.org/…" }], "current": { "none": false, "source": "musicbrainz", "id": "…" } }
```

`502` if MusicBrainz can't be reached.

### `POST /api/art/cover?folder=<folder>` · host only

Sets the cover. Body: `{ "id": "<candidate id>" }`, `{ "none": true }`, or an image
file sent as the body with its `Content-Type` (`image/jpeg`, `image/png`...; up to
25 MB). A `cover.*` Audio Central didn't save itself is moved to
`cache\replaced-covers\` rather than deleted. `200 { "ok": true }`; pages get
`library-updated`.

## Edit album

### `GET /api/albums/tags?folder=<folder>[&album=…&artist=…]` · host only

The album's tags as they are in its files (`album` and `artist` pick one album when a
folder holds several).

```json
{
  "album": { "album": "Vol 4", "albumArtist": "Black Sabbath", "year": 2016, "genre": "" },
  "tracks": [{ "path": "Black Sabbath - Vol 4 (2016)/01 Wheels of Confusion.flac", "file": "01 Wheels of Confusion.flac", "title": "Wheels of Confusion", "artist": "Black Sabbath", "track": 1, "disc": null, "editable": true }],
  "canSave": true,
  "renameByDefault": true
}
```

Here `path` uses `/`. `editable` is false for files that can't hold tags (WAV, plain
AAC); `canSave` is always true (kept for older pages); `renameByDefault` is true when the folder and
files are already named the way Audio Central names them.

### `POST /api/albums/tags` · host only

Saves tags into the music files (with TagLib#; only the tags change, never the
audio). Each file is written to a hidden copy and checked before it replaces the
original.

```json
{
  "folder": "Black Sabbath - Vol 4 (2016)",
  "album": { "album": "Vol 4", "albumArtist": "Black Sabbath", "year": 2016, "genre": "Rock" },
  "tracks": [{ "path": "Black Sabbath - Vol 4 (2016)/01 Wheels of Confusion.flac", "title": "Wheels of Confusion", "artist": "Black Sabbath", "track": 1, "disc": null }],
  "rename": false,
  "dryRun": false
}
```

- Only songs whose tags change are rewritten. `album` and `albumArtist` are required;
  `year` is four digits or empty.
- `rename: true` also renames the folder and files to `Artist - Album (Year)\01 Title.ext`
  (a folder holding other albums keeps its name). Playlists, favourites, plays,
  collections and cover settings follow the new names.
- `dryRun: true` saves nothing and returns the new names:
  `{ "preview": { "folder", "folderChanges", "keptBecause", "files": [{ "from", "to" }] } }`.
- Otherwise: `{ "saved": 10, "failed": [{ "path", "error" }], "renamed": { "folder", "songs", "folderError" } | { "error" } | null }`.
- `409` while another album is being saved.

## Converted songs

Apple Lossless songs are converted to FLAC for browsers, once, and kept in the cache
folder. A song's status is `needed`, `converting` or `cached`.

| Endpoint | Body | Response |
| --- | --- | --- |
| `POST /api/cache/status` | `{ "paths": ["…"] }` | `{ "statuses": { "<path>": "cached" } }` |
| `GET /api/cache` | | `{ "songs": 12, "bytes": 98765432 }` |
| `POST /api/cache/clear` · host only | | `{ "removed": 12, "bytes": 98765432, "failed": 0 }`; pages get `library-updated` |

## Playlists

Shared by everyone at home, one JSON file each in `data\playlists\`.

```json
{
  "id": "d95f74aba30b",
  "name": "Metal",
  "created": "2026-11-27T01:16:00.295Z",
  "updated": "2026-11-27T02:34:36.968Z",
  "tracks": [{ "path": "Baroness - Blue Record (Deluxe Version) (2009) [MP3]\\Disc 1\\04. Steel That Sleeps the Eye.mp3", "title": "Steel That Sleeps the Eye", "artist": "Baroness", "album": "Blue Record (Deluxe Version)" }]
}
```

A playlist keeps each song's title, artist and album, so it still reads sensibly if a
song goes missing from the library.

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/playlists` | | `{ "playlists": [playlist] }`, sorted by name |
| `POST /api/playlists` | `{ "name", "tracks"?: [track] }` | the new playlist |
| `PATCH /api/playlists/:id` | `{ "name"?, "tracks"? }` (rename, or replace the songs to remove or reorder them) | the playlist |
| `POST /api/playlists/:id/tracks` | `{ "tracks": [track] }` (added to the end; songs already in it are skipped) | `{ "playlist", "added", "addedPaths" }` |
| `DELETE /api/playlists/:id` | | `{ "ok": true }`; its favourite and plays are forgotten |

Every change sends `playlists-changed`. A track needs at least a `path` inside the
music folder. `404` for an unknown id.

## Collections

The household's own groups of albums, in `data\collections.json`. An album can be in
any number.

```json
{ "id": "3f9c0a1b2c3d", "name": "Road trip", "albums": ["Black Sabbath - Vol 4 (2016)", "Hippie Death Cult - 111"], "created": "2026-11-28T…", "updated": "2026-11-28T…" }
```

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/collections` | | `{ "collections": [collection] }`, sorted by name |
| `POST /api/collections` | `{ "name", "albums"?: [folder] }` | `{ "collection" }` |
| `POST /api/collections/:id/name` | `{ "name" }` | `{ "collections" }` |
| `POST /api/collections/:id/album` | `{ "folder", "in": true \| false }` | `{ "collections" }` |
| `DELETE /api/collections/:id` | | `{ "collections" }` |

Every change sends a `collections` event with the whole list. Names are 1–60
characters and must differ (ignoring case): `400` otherwise. `404` for an unknown id.

## Favourites and plays

The whole household's, in `data\activity.json`.

```json
{
  "favourites": ["album:Tool - Lateralus (2001)", "playlist:d95f74aba30b"],
  "played": { "album:Khruangbin - Mordechai (2020)": { "at": 1795878042956, "count": 3 } }
}
```

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/activity` | | the state above |
| `POST /api/activity/favourite` | `{ "key", "on": true \| false }` | the state; newest favourite first |
| `POST /api/activity/played` | `{ "key" }` | `{ "ok": true }` |

A page reports a play once a song has played 30 seconds; the server counts music on
the computer's speakers itself. Both send an `activity` event.

## Storage bin

Albums the household keeps but doesn't want listed, in `data\storage.json`: a list of
album folders, the last one put in first.

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/storage` | | `{ "albums": [folder] }` |
| `POST /api/storage` | `{ "folder", "in": true \| false }` | `{ "albums" }` |

`GET /api/library` still includes these albums, so playlists can play their songs: it's
up to the page to leave them out of its lists. Nothing in the music folder changes, and
an album keeps its favourite, plays and collections. Every change sends a `storage`
event. `400` for a folder that can't be an album.

## Backups

A backup holds the household's playlists, collections, favourites and plays, the storage
bin and the CD options, in one JSON file. The music folder isn't in it: it belongs to the computer.
The server saves one a day in `data\backups` and keeps the last 14, and saves one before
every restore (the last 5 are kept).

```json
{
  "app": "Audio Central", "format": 1, "version": "0.5.1", "created": "2026-11-29T09:30:00.000Z",
  "playlists": [playlist], "collections": [collection],
  "activity": { "favourites": [], "played": {} }, "storage": [folder],
  "settings": { "cdFormat": "mp3", "cdAutoRip": true, "cdEject": true }
}
```

| Endpoint | Body | Response |
| --- | --- | --- |
| `GET /api/backup` | | a backup made now, as a file to save (`audio-central-<date>.json`) |
| `GET /api/backups` · host only | | `{ "folder", "backups": [{ "name", "created", "bytes", "beforeRestore" }] }`, newest first |
| `POST /api/backups/restore` · host only | `{ "name" }` (a backup kept on the host) or `{ "backup" }` (the file's contents, up to 50 MB) | `{ "playlists", "collections", "favourites", "played", "savedBefore" }` |

Restoring replaces the playlists, collections, favourites, plays and storage bin with the backup's
(each playlist keeps its id), after saving how things were as `savedBefore`. Every page
gets `playlists-changed`, `collections`, `activity`, `storage` and `cd` events. A backup
from before the storage bin has no `storage`, and leaves the bin as it is. `400` for a file
that isn't a backup, or one made by a newer version; `404` for an unknown `name`.

## Settings

### `GET /api/settings`

`{ "musicDir": "C:\\Music" | null, "canEdit": true, "isHost": true, "firstRun": false }`

`musicDir` is only given to the host. `firstRun` is true on the host until a music
folder is chosen (the web app then shows its welcome).

### `POST /api/settings` · host only

Body: `{ "musicDir": "D:\\Music" }`. The folder must exist. `200 { "musicDir", "songCount", "canEdit": true }`.
Changing it stops the computer's speakers and sends `library-changed`.

### `GET /api/folders?path=<folder>` · host only

For the folder picker. Without `path`: the drives.
`{ "path": "C:\\Music", "parent": "C:\\", "folders": [{ "name", "path" }] }`

## Updates

The latest release on GitHub is looked up shortly after starting and every 12 hours.
Nothing is downloaded until `POST /api/update/install`. `UPDATES=off` turns it all off.

```json
{
  "enabled": true,
  "current": "0.7.0",
  "latest": "0.8.0",
  "available": true,
  "canInstall": true,
  "status": "idle",
  "progress": 0,
  "page": "https://github.com/tomlingo/audio-central/releases/tag/v0.8.0",
  "checked": "2026-12-12T10:15:00.000Z",
  "error": null
}
```

`latest`, `page` and `checked` are `null` until a check has worked. `canInstall` is
false for a copy that didn't come from the installer, or a release whose installer
can't be checked. `status` is `idle`, `checking`, `downloading` (`progress` is a
percentage) or `installing`, when Windows asks for permission. `error` is why the last
update wasn't installed.

| Request | Response |
| --- | --- |
| `GET /api/update` | the state |
| `POST /api/update/check` · host only | looks now; the state. `502` if GitHub can't be reached. |
| `POST /api/update/install` · host only | the state; `409` if there's nothing to install, a CD is being ripped or an album is being saved. Progress arrives as `update` events, then the server closes and the new version starts. |

## CD ripping

The disc is read straight from the host's drive, and each track is encoded as it's
read: FLAC by Audio Central itself, MP3 by LAME (variable bitrate, V0). Any device can
start a rip; it always happens in the host's drive.

```json
{
  "supported": true,
  "drive": "D:",
  "status": "ready",
  "message": "",
  "disc": { "discId": "…", "identified": true, "artist": "…", "album": "…", "year": "1997", "releaseId": "…", "releaseGroupId": "…",
            "tracks": [{ "number": 1, "title": "…", "artist": null, "start": 0, "end": 255, "duration": 255 }] },
  "rip": { "phase": "ripping", "track": 3, "total": 12, "percent": 41, "folder": "…" },
  "options": { "format": "mp3", "autoRip": true, "eject": true },
  "formats": { "mp3": "MP3 VBR (V0)", "flac": "FLAC (lossless)" }
}
```

`status` is one of `unsupported`, `no-drive`, `empty`, `not-audio`, `reading`,
`ready`, `ripping`, `done`, `error`; `message` explains `error` and `not-audio`.
`disc.identified` is false when MusicBrainz didn't know the disc ("Unknown Album").
`rip` is `null` when not ripping; its `percent` is the whole rip, and `track` the
track being read. `unsupported` means `CD_RIPPING=off`. `formats` lists what the
host can rip to.

| Endpoint | Response |
| --- | --- |
| `GET /api/cd` | the state |
| `POST /api/cd/rip` | the state; `409` if already ripping, `400` if no audio CD is ready. Progress arrives as `cd` events. |
| `POST /api/cd/lookup` | looks the disc up on MusicBrainz again; the state |
| `POST /api/cd/cancel` | the state |
| `POST /api/cd/eject` | `{ "ok": true }`; `409` while ripping |
| `POST /api/cd/options` · host only | body `{ "format"?: "mp3" \| "flac", "autoRip"?, "eject"? }`; the state |

## The computer's speakers

Plays through the speakers of the computer running Audio Central, with Windows audio.
The queue lives on the server, so music keeps playing with every page closed.

### Host state

```json
{ "name": "LIVING-ROOM-PC", "available": true, "track": { "path": "…", "title": "…", "artist": "…", "duration": 255 }, "index": 0, "queueLength": 12, "playlist": null, "playing": true, "paused": false, "position": 12.5, "volume": 80, "error": null }
```

`available` is false when playing on the speakers is turned off (`HOST_PLAYBACK=off`).

| Endpoint | Body |
| --- | --- |
| `GET /api/host/state` | |
| `POST /api/host/play` | `{ "queue": [{ "path", "title", "artist", "duration" }], "index": 0, "playlist": "<id>" \| null }` |
| `POST /api/host/pause` | |
| `POST /api/host/resume` | |
| `POST /api/host/next` | |
| `POST /api/host/previous` | the start of the song if it's more than 3 seconds in |
| `POST /api/host/stop` | |
| `POST /api/host/seek` | `{ "position": 90 }` (seconds) |
| `POST /api/host/volume` | `{ "volume": 0–100 }` |

Each answers with the host state, or `400` with the state and an `error` ("This
computer can't play music", "Song not found"). Changes also go to every page as `host-state`
events.
