# Audio Central

A home music server for one household: a C# server (.NET 10, ASP.NET Core, no
database) that uses Windows' own audio, media controls and CD drive, and a web app
with no build step. GPL-3.0-or-later, not a commercial
product. Paid phone apps may come later and would use the HTTP API.

Read these before exploring the code:
- `docs/ARCHITECTURE.md`: what each server module and web-app script does, how devices
  stay in step, "Play on".
- `docs/API.md`: every endpoint, payload, live event and device command.
- `docs/CONFIGURATION.md`: environment variables, `settings.json`, where data lives.
- `docs/DEVELOPING.md`: tests, pictures, building the installer, releasing.

## Product rules (decided; don't undo without asking)

- **Home network only.** No accounts, no outside access, nothing exposed to the
  internet. Plain `http` on port 3000.
- **Shared by the household.** Playlists, collections, favourites, plays and the storage bin belong to
  everyone. Each device keeps only its own preferences (local storage).
- **Host-only features.** Settings, updating, Edit album, Change cover and clearing converted
  songs work only on the computer running Audio Central. Edit album and Change cover
  are computers only, not phones.
- **No downloads.** Phone downloads, offline mode and the https address were removed
  in 0.3.0. The code is in the `v0.2.0` tag, and `TODO.md` says what to rethink first.
- **Layouts.** The carousel is for computers and tablets held sideways, never phones.
  It browses in levels and has no search: typing jumps instead. Home is always rows of
  covers, at the grid's width, in every layout.
- **Colours** come from the named colours in `public/style.css` (the `:root` block
  under "Colours: Storm and coral"). Never add raw colour values.
- **The music folder is the user's.** Write to it only for CD rips, Edit album and
  Change cover.

## Code

- **Web app:** classic scripts (not modules) sharing one global scope, loaded in the
  order in `public/index.html`. A new script needs a `<script>` tag there. Shared
  helpers are in `public/js/core.js` (`el`, `postJson`, `fetchQuick`, `ICONS`).
- **Server:** `server\AudioCentral.Server`, one program with its icon by the clock.
  Stores save JSON through `Json.WriteFileAsync`, in the same shapes the old Node
  server used (keep them). Routes are in `Program.cs`; a test fails if `docs/API.md`
  doesn't list every route. The Node server is in the `v0.6.0` tag.
- **Comments and UI text:** plain, short sentences in British spelling (colour,
  favourites). Sentence case. No "successfully", "please" or exclamation marks. Error
  messages say what happened and what to do.

## Checking changes

- `dotnet test server` runs the tests (xUnit; throwaway folders, never real music).
  `dotnet build server` builds.
- **Use a test copy, never the real data.** `dev.ps1` runs one on port 3001, and builds
  and restarts it when C# files are saved. Or run a second server by hand
  (`server\AudioCentral.Server\bin\Debug\net10.0-windows10.0.19041.0\AudioCentral.exe`)
  with `AUDIO_CENTRAL_HOME` pointing at a scratch folder, `PORT` 3001 or higher,
  `CD_RIPPING=off`, `HOST_PLAYBACK=silent`, `TRAY=off` and `UPDATES=off`. See
  `docs/CONFIGURATION.md`.
- **Run from the Claude desktop app, `%LOCALAPPDATA%` is redirected** into the app's own
  storage (`%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Local`). A server started from
  there doesn't use the real data, and what you see there may not be what the
  household's server sees. Never start the real server from inside the app.
- **Don't play through the computer's speakers** while testing: `HOST_PLAYBACK=silent`
  plays to nowhere at the right pace, so the host player can still be checked.
- **Quick builds are fine; the installer isn't.** "No build step" means the code that
  runs is the code in the repo, not a ban on compiling. A compile or check that takes
  seconds (a type check, say) is fine, and worth running to confirm it succeeds.
  Don't build the installer (`packaging\windows\build.ps1`) unless asked: it's slow,
  and GitHub builds it for releases.
- **Screenshots only for visual changes.** For logic, check state with JavaScript in
  the page. The carousel needs a wide viewport (at least 1200 pixels).
- Shell commands run on Windows. Git's "LF will be replaced by CRLF" warnings are
  harmless.

## Git and releases

- **Work on a branch** (`feature/…`, `docs/…`, `refactor/…`, `release/x.y.z`) and
  merge into `main` with `--no-ff`. Once it's merged and `main` is pushed, **delete the
  branch**, locally and on GitHub; the merge commit keeps its history. Never delete a
  branch that isn't merged without asking. Releases are kept as tags (`vX.Y.Z`).
- **Commit, push, merge and release only when asked.** Every change gets a line under
  `## [Unreleased]` in `CHANGELOG.md` (Added, Changed, Fixed or Removed).
- **Releasing:** on `release/x.y.z`, set `<Version>` in
  `server/AudioCentral.Server/AudioCentral.Server.csproj`.
  Move the Unreleased notes under `## [x.y.z] - <date>` and update the links at the
  bottom. Merge into `main`, then `git tag -a vx.y.z -m "Audio Central x.y.z"` and push
  the tag. GitHub (`.github/workflows/release.yml`) tests, builds the installer and
  publishes the release. Check it with the GitHub API; the `gh` CLI isn't installed.
- **Versions:** until 1.0, a new feature is a minor version and fixes alone are a
  patch.
