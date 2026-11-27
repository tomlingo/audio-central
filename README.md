# Audio Central

A central location for your music library, played through a web interface.

## Getting started

```bash
npm install
npm start
```

Then open http://localhost:3000.

Use `npm run dev` to restart the server automatically when files change, and
`npm test` to run the tests (in `test/`; they use throwaway folders, never your music).

Your music is read from `C:\Music` (change it in Settings on the host computer, or
set `MUSIC_DIR`). Playlists are kept in `data/playlists/` (back this folder up);
`cache/` only holds things that can be rebuilt, like converted songs, and is safe
to clear.

## Structure

```
server.js        Express server and API
library.js       Reads albums and songs from the music folder
transcode.js     Converts Apple Lossless to AAC for browsers (cached)
hostplayer.js    Plays music through the host's speakers (ffplay)
devices.js       Open pages that can control each other (live events)
playlists.js     Playlists, one JSON file each in data/playlists
art.js           Album covers (folder, embedded, or MusicBrainz)
cdrip.js         Rips audio CDs to AAC or FLAC
settings.js      settings.json (music folder, CD options)
security.js      Refuses changes sent from other websites
test/            Automated tests (npm test)
public/          Web interface: index.html, style.css, and js/ with the page's
                 code split by feature (core, playback, remote control, device
                 picker, full-screen player, CD, settings, library, playlists,
                 layouts, grid panel), loaded in order; main.js starts it
TODO.md          Planned features
```
