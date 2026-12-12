# Developing Audio Central

## Running from source

Audio Central runs on Windows 10 or 11. You'll need the
[.NET 10 SDK](https://dotnet.microsoft.com/download) (`winget install Microsoft.DotNet.SDK.10`),
and [ffmpeg](https://www.gyan.dev/ffmpeg/builds/) on the PATH for ripping CDs to AAC
and for the tests (any build will do; the tests use the "full" one's encoders to make
their songs).

```powershell
dotnet build server
server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe
```

Then open http://localhost:3000. The server is in `server\AudioCentral.Server`; it
finds the web app in `public\` above it, and the web app's files are read fresh on
every reload. Built this way it puts its icon by the clock like the installed one;
`$env:TRAY = 'off'` keeps it in the console instead.

## Trying changes

```powershell
powershell -ExecutionPolicy Bypass -File dev.ps1
```

This runs a test copy on http://localhost:3001, and builds and restarts it when a C#
file is saved, which takes about 3 seconds. Web app changes only need a page reload.
If a build fails, it shows why and waits for the next save. The test copy keeps
everything in `%TEMP%\audio-central-dev`, so your own playlists and favourites are left
alone. It plays to nowhere, leaves the CD drive alone and has a few made-up songs.
`-Music <folder>` uses other music (Edit album and Change cover write to it, so use a
copy) and `-Port` another port.

In Visual Studio, F5 runs the same test copy under the debugger. Stop `dev.ps1` first,
as they share a port, but run it once beforehand to make the songs.

To run a test copy by hand, give it its own folder
(see [CONFIGURATION.md](CONFIGURATION.md)). Set `TRAY=off` so it
doesn't just open the running copy's page, and `HOST_PLAYBACK=silent` so it plays to
nowhere rather than the speakers:

```powershell
$env:PORT = '3001'; $env:AUDIO_CENTRAL_HOME = "$env:TEMP\ac-test"; $env:CD_RIPPING = 'off'; $env:HOST_PLAYBACK = 'silent'; $env:TRAY = 'off'
server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe
```

## Tests

```powershell
dotnet test server
```

xUnit tests in `server\AudioCentral.Tests`. They use throwaway folders and tiny audio
files made with ffmpeg, never your music, a pretend CD drive, and a silent output
instead of the speakers. `HttpTests.cs` starts the real program on a spare port and
uses the API as a page would. `--filter "FullyQualifiedName~HttpTests"` runs just those
(or any other class). `EveryRouteIsDescribedInTheApiDocs` checks that every route
in `Program.cs` is described in [API.md](API.md): add a route, document it.

Things to know when changing code:
- **The web app has no build step.** Its scripts are classic scripts sharing one
  scope, loaded in the order in `index.html` (see [ARCHITECTURE.md](ARCHITECTURE.md)).
  A new script needs a `<script>` tag there.
- **Colours** come from the named colours in `style.css` (the "Colours" block); use those
  rather than new colour values.
- **Writing style:** comments and messages are plain, short sentences, the way the
  existing ones are.

## Pictures

These two scripts need [Node.js](https://nodejs.org) 22 or newer (and nothing from npm):

- `node docs/capture-screenshots.mjs http://localhost:3000 [names...]` retakes the
  README's screenshots and preview animation with Microsoft Edge, without a window.
  Point it at a copy of your data (`AUDIO_CENTRAL_HOME`): it plays music, so plays
  are counted. Names: `hero browse home grid player phones preview`.
- `node packaging/make-icons.mjs` remakes the app icons in `public\icons\` from
  `public\icons\favicon.svg`.

## Building the Windows installer

```powershell
powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1
```

This needs the .NET 10 SDK and Inno Setup 6 (`winget install JRSoftware.InnoSetup`),
and makes `dist\windows\AudioCentral-Setup-<version>.exe`. The server is published
with .NET included, so nothing else needs installing.

It also needs the small ffmpeg the installer includes, which only encodes AAC for CD
rips. `packaging\ffmpeg\build.sh` builds it from a pinned FFmpeg release, with
nothing under the GPL in it, cross-compiling on Linux. GitHub does that in the
`ffmpeg` workflow: the release workflow runs it, and for a build here, run it from
Actions > ffmpeg > Run workflow and unzip its `ffmpeg-aac` artifact into
`dist\ffmpeg-aac` (or pass `-FfmpegDir`). The script refuses a GPL build, and checks
that the one it's given can make an AAC rip.

## Releasing

Releases are built by GitHub (`.github\workflows\release.yml`); the tests run on every
push (`tests.yml`).

1. On a `release/<version>` branch, set the version in
   `server\AudioCentral.Server\AudioCentral.Server.csproj` (`<Version>0.7.0</Version>`).
2. In `CHANGELOG.md`, move the Unreleased notes under `## [0.7.0] - <date>` and update
   the links at the bottom. `powershell -File packaging\release-notes.ps1 0.7.0` shows the notes
   the release will get.
3. Merge into `main`, then tag and push:
   `git tag -a v0.7.0 -m "Audio Central 0.7.0"` and `git push origin v0.7.0`.

GitHub then runs the tests, checks the tag matches the project's version, builds the
installer and publishes the release with the notes and the installer's SHA-256. A tag
with a dash (`v0.7.0-rc.1`) makes a pre-release instead, to try a build first.

Versions follow [semantic versioning](https://semver.org): until 1.0, a new feature
is a minor version (0.6.0) and a fix alone is a patch (0.5.1).

## Branches

Work happens on a branch (`feature/...`, `docs/...`, `release/...`), merged into
`main` with a merge commit. Once merged and pushed, the branch is deleted, here and on
GitHub: the merge commit keeps its history, and each release has its tag (`v0.5.1`).
