# Developing Audio Central

## Running from source

You'll need [Node.js](https://nodejs.org) 22 or newer, and
[ffmpeg](https://www.gyan.dev/ffmpeg/builds/) on the PATH for playing on the computer's
speakers, Apple Lossless, CD ripping and editing tags (a GPL "full" build has
everything, including libcdio for CDs).

```powershell
npm install
npm start
```

Then open http://localhost:3000. `npm run dev` restarts the server when its files
change; the web app's files are read fresh on every reload.

To try things without touching your own playlists and favourites, run a second copy
with its own folder (see [CONFIGURATION.md](CONFIGURATION.md)):

```powershell
$env:PORT = '3001'; $env:AUDIO_CENTRAL_HOME = "$env:TEMP\ac-test"; $env:CD_RIPPING = 'off'; npm start
```

## Tests

```powershell
npm test
```

Node's own test runner, no other dependencies. The tests use throwaway folders and
tiny generated audio files, never your music. Tests that need ffmpeg (writing tags)
skip themselves without it. `test\docs.test.js` checks that every route in
`server.js` is described in [API.md](API.md): add a route, document it.

Things to know when changing code:
- **The web app has no build step.** Its scripts are classic scripts sharing one
  scope, loaded in the order in `index.html` (see [ARCHITECTURE.md](ARCHITECTURE.md)).
  A new script needs a `<script>` tag there.
- **Colours** come from the named colours in `style.css` (the "Colours" block); use those
  rather than new colour values.
- **Writing style:** comments and messages are plain, short sentences, the way the
  existing ones are.

## Pictures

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

This needs Inno Setup 6 (`winget install JRSoftware.InnoSetup`) and makes
`dist\windows\AudioCentral-Setup-<version>.exe`. It downloads, and checks against
pinned or published checksums:
- Node.js (`-NodeVersion`);
- Gyan's "full shared" GPL ffmpeg build (`-FfmpegVersion` and `-FfmpegSha256`), the
  smallest that includes libcdio. `-FfmpegDir` uses your own instead.

Downloads are kept in `dist\downloads\`, so later builds are quick. The tray app is
compiled with the C# compiler that comes with Windows (.NET Framework 4, so C# 5).

## Releasing

Releases are built by GitHub (`.github\workflows\release.yml`); the tests run on every
push (`tests.yml`).

1. On a `release/<version>` branch, set the version:
   `npm version 0.6.0 --no-git-tag-version`.
2. In `CHANGELOG.md`, move the Unreleased notes under `## [0.6.0] - <date>` and update
   the links at the bottom. `node packaging/release-notes.mjs 0.6.0` shows the notes
   the release will get.
3. Merge into `main`, then tag and push:
   `git tag -a v0.6.0 -m "Audio Central 0.6.0"` and `git push origin v0.6.0`.

GitHub then runs the tests, checks the tag matches `package.json`, builds the
installer and publishes the release with the notes and the installer's SHA-256. A tag
with a dash (`v0.6.0-rc.1`) makes a pre-release instead, to try a build first.

Versions follow [semantic versioning](https://semver.org): until 1.0, a new feature
is a minor version (0.6.0) and a fix alone is a patch (0.5.1).

## Branches

Work happens on a branch (`feature/...`, `docs/...`, `release/...`), merged into
`main` with a merge commit. Once merged and pushed, the branch is deleted, here and on
GitHub: the merge commit keeps its history, and each release has its tag (`v0.5.1`).
