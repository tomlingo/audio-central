# To do

## Offline downloads (done)

Phones on the secure address can download albums and playlists and play them with
no connection to the server: `npm run setup` and the /setup page; installable app;
Download / Remove download (songs shared by several downloads are kept until none
needs them, covers too); a "Downloaded" filter; Settings shows the space used, with
"Remove all downloads"; offline mode (only downloaded music, skipping the rest,
this device only, back to normal when the server answers).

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
