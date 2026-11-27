# To do

## Offline downloads (keep songs inside Audio Central)

Download songs, albums and playlists to a phone and play them with no connection
to the server (for example away from home).

**Done:** the secure home address (`npm run setup`, the /setup page for phones and
computers); installable app (manifest, icons, service worker); Download / Remove
download for albums and playlists, with progress and a mark on downloaded songs;
downloaded songs (Apple Lossless as AAC) play and seek offline; the app, library and
playlists open offline.

**Still to do**

1. Settings: space used by downloads, and "Remove all downloads".
2. Offline mode: an "Offline" badge, songs that aren't downloaded greyed out (and
   skipped when playing through), device picker limited to this device, and no
   reconnecting noise while away.
3. Remove a removed album's cover from storage too; keep playlist downloads when an
   album's download is removed (songs are shared between them today).
4. Optional: a "Downloaded" filter to show only what's on this device.

**Limits to expect (mostly iPhone):** downloads stop if the app is closed; storage
is generous but can be cleared if the phone runs very low on space; an iPhone's
home-screen app has its own storage, separate from Safari; no CarPlay or Android
Auto without a native app.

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
