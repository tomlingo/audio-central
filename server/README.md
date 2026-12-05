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
| 2 | Covers and MusicBrainz, Edit album (tags written with TagLib#), renaming | Next |
| 3 | The computer's speakers with NAudio, media keys and lock screen | |
| 4 | CD ripping, with direct drive access | |
| 5 | The tray in the same program, the installer | |
| 6 | The Node server removed, the docs rewritten, a release | |

Until phases 2 to 4 land, `/api/art` answers 404 (pages show their placeholder),
and `/api/cd` and `/api/host/state` say neither is available, so pages hide them.

## Differences from the Node server

- Tags are read with TagLib# rather than music-metadata. Its own library index is
  `cache\library-index-windows.json`, so the two servers can run on the same data.
- A year kept in a `TYER` frame of an ID3v2.4 tag is still found.
- Bitrates of `.m4a` songs come from the size of the audio, as Node's did, and Apple
  Lossless songs get one too. Their real sample rate comes from the file's ALAC
  header, so 88.2 and 96 kHz songs show correctly.
- A genre written "Indie / Alternative" counts as two genres.
- Lossy songs don't report a bit depth (Node said 16, which meant nothing).

## Building, testing, running

```powershell
dotnet build server
dotnet test server
```

Run a test copy, never the real data (see `CLAUDE.md`):

```powershell
$env:AUDIO_CENTRAL_HOME = "$env:TEMP\ac-test"; $env:PORT = 3001; $env:CD_RIPPING = "off"
server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe
```

It finds the web app in a `public` folder next to the program or above it;
`AUDIO_CENTRAL_PUBLIC` chooses another.
