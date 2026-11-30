# Configuration

Most people never need this: the installer sets everything up, and the music folder
is chosen in the app. This page is for running Audio Central differently, or knowing
exactly what it keeps where.

## Where Audio Central keeps its files

Never next to the program (which may be installed somewhere read-only), but in:

| System | Settings and data | Cache |
| --- | --- | --- |
| Windows | `%LOCALAPPDATA%\Audio Central\` | `%LOCALAPPDATA%\Audio Central\cache\` |
| macOS | `~/Library/Application Support/Audio Central/` | `~/Library/Caches/Audio Central/cache/` |
| Linux | `$XDG_DATA_HOME/audio-central/` (`~/.local/share/...`) | `$XDG_CACHE_HOME/audio-central/cache/` (`~/.cache/...`) |

```
Audio Central\
  settings.json          the music folder and CD options
  data\                  worth backing up
    playlists\<id>.json  one file per playlist
    collections.json     collections
    activity.json        favourites and plays
    backups\             all of the above, one file a day (the last 14) and before restores
  cache\                 can be deleted: everything in it is rebuilt
    library-index.json   what the last scan found, so rescans only read changed files
    art-lookups.json     covers looked up online (and ones not found, retried later)
    <hash>.m4a           Apple Lossless songs converted to AAC
    replaced-covers\     cover images Change cover moved aside (never deleted)
  logs\                  the Windows tray app's server.log (and server.old.log)
```

Versions up to 0.1.0 kept `settings.json`, `data` and `cache` next to the program;
they're moved here the first time a newer version starts (never into a folder chosen
with the settings below, and never over files already there).

## Environment variables

| Variable | Default | What it sets |
| --- | --- | --- |
| `PORT` | `3000` | The port the app and API are served on. |
| `MUSIC_DIR` | your Music folder | The music folder, until one is chosen in Settings (the setting wins). Setting it also skips the welcome. |
| `AUDIO_CENTRAL_HOME` | see above | One folder for everything: `settings.json`, `data`, `cache`. |
| `DATA_DIR` | `<home>\data` | Just the data folder. |
| `CACHE_DIR` | `<home>\cache` | Just the cache folder. |
| `SETTINGS_FILE` | `<home>\settings.json` | Just the settings file. |
| `FFMPEG_PATH` | found automatically | ffmpeg. Otherwise: an `ffmpeg` folder next to the program (the installer's), then the PATH, then winget's install folder. |
| `FFPLAY_PATH` | next to ffmpeg | ffplay, for playing on the computer's speakers. |
| `CD_RIPPING` | on (Windows) | `off` turns CD ripping off, for example for a second test server. |
| `AUDIO_CENTRAL_STDIN_STOP` | not set | `1`: the server stops cleanly when its input closes. Set by the Windows tray app. |

For example, a second copy for trying things out, with its own data, beside the real
one:

```powershell
$env:PORT = '3001'; $env:AUDIO_CENTRAL_HOME = "$env:TEMP\ac-test"; $env:CD_RIPPING = 'off'; npm start
```

## settings.json

Written by the app; edit it only while Audio Central isn't running.

```json
{
  "musicDir": "D:\\Music",
  "cdFormat": "aac",
  "cdAutoRip": true,
  "cdEject": true
}
```

| Key | Values |
| --- | --- |
| `musicDir` | The music folder (Settings on the host computer). |
| `cdFormat` | `aac` (256 kbps) or `flac`. |
| `cdAutoRip` | Rip as soon as an audio CD is put in. |
| `cdEject` | Eject the disc when a rip finishes. |

## Data files

Their shapes are the same as in the API: see [playlists](API.md#playlists),
[collections](API.md#collections) and [favourites and plays](API.md#favourites-and-plays).
Albums are known by their folder relative to the music folder, so moving the music
folder to another drive keeps everything, as long as the folders inside it keep
their names.

## On each device

Each browser keeps a few things of its own, in its local storage for the page:

| Key | What |
| --- | --- |
| `deviceName` | This device's name in "Play on". |
| `layout` | `list`, `grid` or `carousel`. |
| `tab` | `home`, `albums` or `playlists`. |
| `browseMode`, `albumSort` | How the Albums tab was last browsed and sorted. |
| `playTarget`, `playTargetName` | Where "Play on" was last set. |
| `remotePlay` | Other devices playing here: `always`, `ask` or `never`. |
| `remoteFullScreen` | Show the full-screen player when another device starts music here. |

The device's id is kept for the browser tab's session only, so two tabs are two
devices.

## Network

- Audio Central listens on every network interface, on `PORT`. Other devices use
  `http://<computer name>:3000`.
- The Windows installer adds a firewall rule for that port, for private networks
  only. Windows must treat your home network as private.
- Don't expose it to the internet (port forwarding, a reverse proxy). It has no
  accounts or passwords: anyone who can reach it can play and change your playlists.
  Only the computer running it can change settings or edit albums.
