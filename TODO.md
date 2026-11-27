# To do

## Offline downloads (keep songs inside Audio Central)

Download songs, albums and playlists to a phone and play them with no connection
to the server (for example away from home).

**First decide: a secure (HTTPS) address for the phones.** Offline storage, service
workers and installing to the home screen only work over HTTPS (or on the host at
`localhost`). Phones currently use plain `http://192.168…:3000`, where browsers turn
these off. Options:

- **Tailscale** (recommended): free app on the host and phones; Audio Central gets a
  trusted address like `https://<host>.<tailnet>.ts.net`, and works away from home too.
- **Own certificate on the home network:** a local certificate on the host, with its
  root installed once on each phone (iPhone: install profile + turn on full trust).

**Plan**

1. Make Audio Central installable: web app manifest, app icons (including an
   iPhone home-screen icon), service worker.
2. Service worker: app files and the library/playlist lists network-first with an
   offline fallback; downloaded songs served from storage, with Range support so
   seeking works (Safari needs it).
3. Downloads stored in the browser's Cache Storage under each song's play URL.
   Apple Lossless songs download as their AAC copy (server converts first if needed).
   Ask the browser to keep the storage (`navigator.storage.persist()`).
4. UI: "Download" for albums and playlists, progress, a downloaded mark on songs,
   "Remove download". Settings: space used and "Remove all downloads".
5. Offline mode: an "Offline" badge, songs that aren't downloaded greyed out,
   device picker limited to this device.

Start with stage 1: download one album and play it offline.

**Limits to expect (mostly iPhone):** downloads stop if the app is closed; storage
is generous but can be cleared if the phone runs very low on space; no CarPlay or
Android Auto without a native app.

## Play on several devices at once (groups)

Pick several devices in the device picker and play the same music on all of them,
in time with each other. Aim: good for different rooms; close but not perfect in the
same room.

**Plan**

1. Device picker: tick several devices to form a group; play, pause, skip, seek and
   stop go to every device in it.
2. Shared clock: each device measures its clock offset from the server with a few
   quick round trips (NTP-style).
3. Scheduled starts: "start this song at <server time>" instead of "play now".
4. Drift correction every few seconds: tiny inaudible speed changes
   (`playbackRate`), or a jump if far off.
5. Per-device delay adjustment in Settings for Bluetooth speakers/headphones
   (they add 100–300 ms).

**Expected:** about 20–50 ms between browsers on Wi-Fi. iPhones still need one tap on
the page first (and the "Other devices playing here" setting applies).

**Later:** let the host's speakers join a group by switching host playback from
ffplay to mpv (mpv can report its exact position and adjust speed). For
millisecond-tight sync, Audio Central could feed Snapcast instead, at the cost of
running the Snapcast app on each device.
