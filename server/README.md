# Audio Central's Windows server (in progress)

A port of the Node server (`server.js` and its modules at the top of the repository)
to C# on .NET 10, to make full use of Windows: Windows audio for the computer's
speakers, the media keys and lock screen, the CD drive, and the tray. The web app
(`public\`) and the HTTP API (`docs\API.md`) stay as they are, and it uses the same
data folder (`%LOCALAPPDATA%\Audio Central`) and file formats, so playlists,
collections, favourites, plays, settings and converted songs carry over.

## Where it's up to

| Phase | What | State |
| --- | --- | --- |
| 1 | Routes, live events, stores, backups, library scanning, folder watching, converting Apple Lossless | Done |
| 2 | Covers and MusicBrainz, Edit album (tags written with TagLib#), renaming | Done |
| 3 | The computer's speakers with NAudio, media keys and lock screen | Done |
| 4 | CD ripping, with direct drive access | Done (not yet tried with a real drive) |
| 5 | The tray in the same program, the installer | Done (the installer not yet built) |
| 6 | The Node server removed, the docs rewritten, a release | |

CD ripping is tested with a pretend drive; the computer it was written on has no CD
drive, so the first real disc is its first real test.

## Differences from the Node server

- Tags are read with TagLib# rather than music-metadata. Its own library index is
  `cache\library-index-windows.json`, so the two servers can run on the same data.
- A year kept in a `TYER` frame of an ID3v2.4 tag is still found.
- Bitrates of `.m4a` songs come from the size of the audio, as Node's did, and Apple
  Lossless songs get one too. Their real sample rate comes from the file's ALAC
  header, so 88.2 and 96 kHz songs show correctly.
- Edit album writes tags with TagLib# rather than ffmpeg, so `canSave` is always
  true and nothing but the tags changes. MP3 tags are written as ID3v2.3. Each song is
  written to a hidden copy and checked (same length, cover art kept, the new tags read
  back) before it replaces the original.
- In ID3v2.3 tags, a value with "/" in it (such as "Indie / Alternative") is kept
  whole, as Node did.
- Music on the computer's speakers plays through Windows audio (NAudio) rather than
  ffplay, so `available` is true without ffmpeg. Windows decodes the songs; ffmpeg
  is only used for kinds Windows can't read. Pausing, seeking and volume act on the
  playing song instead of restarting it, the volume follows a curve (equal steps
  sound equally louder), and the music follows the default speakers or headphones.
- Windows' media controls (media keys, the volume flyout, the lock screen) show the
  song and its cover and can pause, skip, seek and stop.
- A song playing on the speakers can still be renamed or have its tags saved.
- CDs are read straight from the drive with Windows' own CD requests rather than
  through ffmpeg and libcdio, so any ffmpeg build will do (ffmpeg still encodes).
  Each track is encoded as it's read, with no temporary copy of the disc, so `rip`
  has a single `phase` of `ripping` whose `percent` is the whole rip. A part of the
  disc that won't read is tried again, then a sector at a time; if it still won't,
  the rip stops and says where. New discs are noticed through the drive's count of
  disc changes, which doesn't wake it.
- The icon by the clock is part of the same program: there's no separate tray app
  and no Node.js. It's on unless `TRAY=off`; with it, output goes to
  `logs\server.log` as before, and a second copy just opens the page. The installer
  puts in `Audio Central.exe` (with .NET included), `public\` and `ffmpeg\`, and
  removes the old `node\` and `app\` folders when updating.
- Lossy songs don't report a bit depth (Node said 16, which meant nothing).

## Building, testing, running

```powershell
dotnet build server
dotnet test server
```

Run a test copy, never the real data (see `CLAUDE.md`):

```powershell
$env:AUDIO_CENTRAL_HOME = "$env:TEMP\ac-test"; $env:PORT = 3001; $env:CD_RIPPING = "off"; $env:HOST_PLAYBACK = "silent"; $env:TRAY = "off"
server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe
```

`TRAY=off` runs without the icon by the clock, writing to the console (a test copy
should, so it doesn't open the real one's page or change Start with Windows).
`HOST_PLAYBACK=silent` plays to nowhere instead of the speakers (use it when trying
things out), and `HOST_PLAYBACK=off` turns playing on the computer off.

It finds the web app in a `public` folder next to the program or above it;
`AUDIO_CENTRAL_PUBLIC` chooses another.
