# Audio Central

A central location for your music library, played through a web interface.

## Getting started

```bash
npm install
npm start
```

Then open http://localhost:3000. The first time, on the computer running it, a
welcome asks where your music is (your Music folder is suggested) and whether phones
may download music (which sets up the secure address, below).

Use `npm run dev` to restart the server automatically when files change, and
`npm test` to run the tests (in `test/`; they use throwaway folders, never your music).

Album covers come from an image in the album folder, the music files' own artwork,
or MusicBrainz (only when the album's title and artist match, or the files carry
MusicBrainz IDs); a cover found online is saved as `cover.jpg` in the album folder.
**Edit album…** (on the host computer, in an open album) changes the album's title,
album artist, year and genre, each song's number, disc, title and artist, and the
cover: handy for mixes and CDs MusicBrainz doesn't know. Changes are saved into the
music files' own tags (with ffmpeg; the audio itself is copied untouched), so they
survive losing Audio Central's data. WAV and plain AAC files can't hold tags.
Ticking **Rename the folder and files to match** (ticked already for albums named
that way, like ripped CDs) renames them "Artist - Album (Year)/01 Title.flac",
with a preview first; playlists and cover settings follow the new names. A folder
that holds other albums too keeps its name. Phones see renamed songs as not
downloaded, so download the album again.
From the editor, **Change cover…** picks a cover from MusicBrainz, an image file,
or no cover. A `cover.*`
image that Audio Central didn't save itself is moved to `cache/replaced-covers/`
rather than deleted.

Your music is read from your Music folder (change it in Settings on the host
computer, or set `MUSIC_DIR`). Audio Central keeps its own files in
`%LOCALAPPDATA%\Audio Central` on Windows (`~/.local/share/audio-central` on Linux,
`~/Library/Application Support/Audio Central` on a Mac): `settings.json`, `data\`
(playlists, favourites and plays, certificates: back this folder up) and `cache\`
(only things that can be rebuilt, like converted songs; safe to clear). Versions up
to 0.1.0 kept them next to the program; they're moved across the first time a newer
version starts. `AUDIO_CENTRAL_HOME` puts them all in one folder of your choosing,
and `DATA_DIR`, `CACHE_DIR` and `SETTINGS_FILE` set each one.

**Home** (the first tab) has shelves of what's been played lately, what's newly
added, your favourites (the ☆ on any album or playlist), and albums to rediscover
(not played for three months, or ever). Favourites and plays are the whole
household's, saved in `data\activity.json`; a song counts as played after 30
seconds, wherever it plays. **Favourites** is also one of the browse chips.

In the **carousel** layout (on computers and tablets held sideways, not phones) everything is a carousel (Home's shelves, search
results), and the Albums tab browses in levels: a carousel of choices (all albums,
artists, genres, decades, favourites), then e.g. a carousel of artists, then one
artist's albums, then an album's songs. Every level is the same size; the level
above peeks in, small, and tapping it goes back, as does the trail at the top
(Browse › Artists › Black Sabbath).

Keys in the carousel (Albums and Playlists tabs): **← →** move along a level,
**Enter** (or **↓**) goes into the middle card, **↑** goes back up a level. With an
album's songs open, **↓ ↑** move through them, **Enter** plays the highlighted song
(or the whole album from the heading), and **↑** from the heading or **Esc** closes
it. On a tablet, swipe sideways to move and **swipe up** to go back; picking stays a tap.

Big libraries: **search** (the magnifying glass in the header, or press /) filters as you type, with **All ·
Albums · Artists · Songs · Playlists** to choose the kind of results (each kind is found by its
own name: albums by title, artists by name, songs by title, playlists by name); the **sort** menu (at the end of the browse chips) orders albums by
artist, album, year or recently added; the **All · Artists · Genres · Decades**
chips list albums by artist, genre (read from the tags; "Pop, Rock" counts as both)
or decade, and on phones an **A–Z bar** down the right edge jumps through long
lists. Albums draw their songs only when opened,
and the server compresses what it sends, so thousands of albums stay quick.

## Secure address (for offline downloads on phones)

Phones can only keep songs for offline listening on a secure (`https://`) address.
Audio Central makes its own certificate for this, on your home network only: no
outside service, and nothing is exposed to the internet.

Turn it on in the welcome, or later with **Turn on phone access** in Settings on
the host computer (or run `npm run setup`). This creates a home certificate
authority and a certificate for this computer's names (its network name, the same
name with `.local`, and its home-network addresses), in `data\certs\`, and Audio
Central starts serving `https://<computer-name>.local:3443` straight away (set
`HTTPS_PORT` to change the port). Then, on
each phone, open `http://<computer-name>.local:3000/setup` and follow the steps to
install the home certificate (iPhone, iPad, Android, and Windows and Mac computers,
including Firefox, which keeps its own list; once per device), and use the secure
address from then on.

- Run `npm run setup` again any time: the home certificate authority is kept, so
  phones never need redoing. Add another name with `npm run setup -- --name music.home`.
- The server certificate lasts about two years (Apple's limit) and is renewed
  automatically when the server starts or has been running a day, as is a
  certificate for a renamed computer.
- On phones using the secure address, albums and playlists have a **Download**
  button: their songs are kept on the phone and play with no connection to the
  server. (Computers and tablets don't download.) On an
  iPhone, add Audio Central to the home screen (Share › Add to Home Screen) and
  download from there: the home-screen app keeps its own storage, separate from Safari.
- Keep `data/certs/ca.key` private: anyone with it could make certificates your
  phones trust. Back up `data/certs/` with your playlists; if it's lost, run setup
  again and reinstall the certificate on each phone.

## Windows installer

```powershell
powershell -ExecutionPolicy Bypass -File packaging\windows\build.ps1
```

Makes `dist\windows\AudioCentral-Setup-<version>.exe` (with Inno Setup 6 installed;
`winget install JRSoftware.InnoSetup`). It bundles Node.js (downloaded from nodejs.org
and checked against its published checksums), the app, and ffmpeg from the PATH (or
`-FfmpegDir`; it must be a GPL build with libcdio, for CD ripping). The installed
copy runs from a tray icon (Open, Start with Windows, Open log folder, Quit) that
keeps the server running while you're signed in; its log is in
`%LOCALAPPDATA%\Audio Central\logs`. The installer adds a firewall rule for private
networks (ports 3000 and 3443) and can start Audio Central when you sign in.

## Structure

```
server.js        Express server and API
library.js       Reads albums and songs from the music folder
transcode.js     Converts Apple Lossless to AAC for browsers (cached)
hostplayer.js    Plays music through the host's speakers (ffplay)
devices.js       Open pages that can control each other (live events)
playlists.js     Playlists, one JSON file each in data/playlists
activity.js      Favourites and play history (data/activity.json)
art.js           Album covers (folder, embedded, or MusicBrainz) and Change cover
tags.js          Reads and writes songs' tags (Edit album)
names.js         Folder and file names for ripped and renamed albums
cdrip.js         Rips audio CDs to AAC or FLAC
settings.js      settings.json (music folder, CD options)
security.js      Refuses changes sent from other websites
certs.js         Home certificates for the secure address (npm run setup: setup.js)
test/            Automated tests (npm test)
public/          Web interface: index.html, style.css, and js/ with the page's
                 code split by feature (core, downloads, search and sorting (browse), playback, remote control,
                 device picker, full-screen player, CD, settings, library,
                 playlists, layouts, grid panel), loaded in order; main.js starts it.
                 sw.js (service worker: offline app and downloaded songs),
                 manifest.webmanifest and icons/ make it installable
TODO.md          Planned features
```
