// Audio Central's server: serves the web app and the songs, and keeps every open page
// in step with live events. Every route is described in docs\API.md.

using System.Text.Json;
using System.Text.Json.Nodes;
using AudioCentral;
using AudioCentral.Cd;
using AudioCentral.Library;
using AudioCentral.Playback;
using AudioCentral.Stores;
using AudioCentral.Tray;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;

var port = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var p) ? p : 3000;
// Audio Central's own files live in the user's app data folder (see AppPaths), not
// next to the program.
var paths = AppPaths.FromEnvironment();
// The icon by the clock, unless TRAY=off. A second copy just opens the page.
TrayApp? tray = null;
if (TrayApp.Wanted())
{
  tray = TrayApp.Begin(args, $"http://localhost:{port}/", paths.Base);
  if (tray is null) return;
}
else
{
  TrayApp.UseParentConsole();
}
var publicDir = AppPaths.FindPublicDir()
  ?? throw new DirectoryNotFoundException("Can't find the web app (a public folder with index.html); set AUDIO_CENTRAL_PUBLIC");
var cacheDir = paths.CacheDir;
// Things worth keeping (playlists), apart from the cache, which can be cleared.
var dataDir = paths.DataDir;
var playlistDir = Path.Combine(dataDir, "playlists");
var settings = new Settings(paths.SettingsFile);

// The music folder: chosen on the settings page, else MUSIC_DIR, else the user's
// Music folder.
var musicDir = Path.GetFullPath(settings.GetString("musicDir") ?? NonEmpty(Environment.GetEnvironmentVariable("MUSIC_DIR")) ?? AppPaths.DefaultMusicDir());

var deviceHub = new DeviceHub();
// Tells open pages about changes as they happen (the 'cache-status' event), so pages
// don't need to keep asking.
var transcoder = new Transcoder(musicDir, cacheDir,
  (songPath, status) => deviceHub.Broadcast("cache-status", new { path = songPath, status }));
var playlists = new Playlists(playlistDir);
// Favourites and what's been played, shared by the whole household.
var activity = new Activity(dataDir);
// The household's own groups of albums.
var collections = new Collections(dataDir);
// Albums kept but not listed.
var storageBin = new StorageBin(dataDir);
// Backups of all of the above (and the CD options), one a day in data\backups.
var backups = new Backups(Path.Combine(dataDir, "backups"), playlists, collections, activity, storageBin, settings);
// Its own index file: the Node server's index holds different details.
var library = new MusicLibrary(musicDir, Path.Combine(cacheDir, "library-index-windows.json"));
// Album covers: from the album folder, the songs themselves, or MusicBrainz.
var coverArt = new CoverArt(musicDir, cacheDir);
// Music on the computer's own speakers. HOST_PLAYBACK=off turns them off, and
// HOST_PLAYBACK=silent plays to nowhere (for trying things out without a sound).
var hostPlayback = Environment.GetEnvironmentVariable("HOST_PLAYBACK")?.Trim().ToLowerInvariant();
Func<Task<NAudio.Wave.IWavePlayer>>? speakers = hostPlayback switch
{
  "off" => null,
  "silent" => () => Task.FromResult<NAudio.Wave.IWavePlayer>(new SilentOutput()),
  // Follows the default speakers: plugging in headphones moves the music to them.
  _ => async () => await new NAudio.Wave.WasapiPlayerBuilder()
    .WithDefaultDeviceStreamRouting()
    .WithCategory(NAudio.CoreAudioApi.AudioStreamCategory.Media)
    .BuildAsync(),
};
MediaControls? mediaControls = null;
var hostPlayer = new HostPlayer(musicDir, speakers, Environment.MachineName, state =>
{
  deviceHub.Broadcast("host-state", state);
  mediaControls?.Show(state);
});
if (speakers is not null)
{
  try
  {
    mediaControls = new MediaControls(hostPlayer, async songPath =>
    {
      var album = (await library.Get()).FirstOrDefault(a => a.Tracks.Any(t => t.Path == songPath));
      if (album is null) return null;
      var art = await coverArt.Get(album.Folder, album.Artist, album.Name, album.Tracks.Select(t => t.Path).ToList());
      return art?.File is string file ? await File.ReadAllBytesAsync(file) : art?.Data;
    });
  }
  catch (Exception e)
  {
    Console.Error.WriteLine($"Windows' media controls aren't available: {e.Message}");
  }
}
// Rips audio CDs put in the host's drive into the music folder.
var cdRipper = new CdRipper(() => library.Root, settings,
  state => deviceHub.Broadcast("cd", state),
  // Pages refresh without stopping playback.
  _ => RescanLibrary().ContinueWith(t =>
  {
    if (t.Exception is not null) Console.Error.WriteLine($"Library rescan failed: {t.Exception.InnerException?.Message}");
  }));
// While Edit album saves, the folder watcher waits: the save rescans when it's done.
var editingAlbum = 0;

// Scan again and, if anything changed, tell open pages to refresh (without stopping
// playback).
async Task<bool> RescanLibrary()
{
  var (_, changed) = await library.Refresh();
  if (changed) deviceHub.Broadcast("library-updated", new { });
  return changed;
}

var watcher = new MusicWatcher(() =>
{
  if (Volatile.Read(ref editingAlbum) == 1 || cdRipper.Status == "ripping") return;
  RescanLibrary().ContinueWith(t =>
  {
    if (t.Exception is not null) Console.Error.WriteLine($"Library rescan failed: {t.Exception.InnerException?.Message}");
  });
});

var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = AppContext.BaseDirectory });
builder.Logging.SetMinimumLevel(LogLevel.Warning);
builder.WebHost.UseUrls($"http://*:{port}");
// A backup being restored can be much bigger than anything else that's sent.
builder.WebHost.ConfigureKestrel(k => k.Limits.MaxRequestBodySize = 50 * 1024 * 1024);
// Compress what's sent (the library list shrinks to about a tenth). Not the live
// updates (compressing would hold them back) or audio (already compressed).
builder.Services.AddResponseCompression(o =>
{
  o.MimeTypes = ResponseCompressionDefaults.MimeTypes.Concat(["image/svg+xml", "application/manifest+json"]);
});

var app = builder.Build();
if (tray is not null) tray.Stop = app.Lifetime.StopApplication;
// Looks for new versions and installs them when asked. UPDATES=off turns it off.
var updater = new Updater(Path.Combine(cacheDir, "updates"),
  enabled: !string.Equals(Environment.GetEnvironmentVariable("UPDATES")?.Trim(), "off", StringComparison.OrdinalIgnoreCase),
  installed: Updater.IsInstalled(AppContext.BaseDirectory),
  state => deviceHub.Broadcast("update", state),
  busy: () => cdRipper.Status == "ripping" ? "A CD is being ripped. Update when it has finished"
    : Volatile.Read(ref editingAlbum) == 1 ? "An album is being saved. Update when it has finished"
    : null,
  stop: app.Lifetime.StopApplication);
app.UseResponseCompression();
// Problems become { error } answers with their status; anything unexpected is a 500.
app.Use(async (context, next) =>
{
  try
  {
    await next();
  }
  catch (Exception e) when (!context.Response.HasStarted && e is not OperationCanceledException)
  {
    context.Response.StatusCode = e switch
    {
      ProblemException problem => problem.Status,
      BadHttpRequestException bad => bad.StatusCode,
      _ => 500,
    };
    await context.Response.WriteAsJsonAsync(new { error = e.Message }, Json.Options);
  }
});
app.Use((context, next) => Security.SameOriginOnly(context, () => next()));

IResult Error(int status, string message) => Results.Json(new { error = message }, Json.Options, statusCode: status);
IResult Ok(object? value) => Results.Json(value, Json.Options);
bool IsHost(HttpContext c) => Settings.IsFromHost(c);

// ---- Open pages ("devices") that can be controlled from other devices ----
app.MapGet("/api/events", (HttpContext c) => deviceHub.Connect(c));
app.MapPost("/api/devices/{id}/command", async (HttpContext c, string id) =>
  deviceHub.Command(id, await Body(c)) ? Ok(new { ok = true }) : Error(404, "That device is no longer connected"));
app.MapPost("/api/devices/{id}/state", async (HttpContext c, string id) =>
  Ok(new { ok = deviceHub.SetState(id, (await Body(c))["state"]) }));
app.MapPost("/api/devices/{id}/name", async (HttpContext c, string id) =>
  Ok(new { ok = deviceHub.Rename(id, (await Body(c))["name"]) }));

// ---- Web interface ----
// Pages check with the server each time, so a new version shows up straight away.
var publicFiles = new PhysicalFileProvider(publicDir);
var contentTypes = new FileExtensionContentTypeProvider();
contentTypes.Mappings[".webmanifest"] = "application/manifest+json";
app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = publicFiles });
app.UseStaticFiles(new StaticFileOptions
{
  FileProvider = publicFiles,
  ContentTypeProvider = contentTypes,
  OnPrepareResponse = f => f.Context.Response.Headers.CacheControl = "public, max-age=0",
});

// ---- Audio files from the music folder, streamed to the browser's player ----
// Only audio files inside the music folder are served, with range requests so
// seeking works.
var audioTypes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
{
  [".mp3"] = "audio/mpeg", [".m4a"] = "audio/mp4", [".flac"] = "audio/flac", [".wav"] = "audio/wav",
  [".ogg"] = "audio/ogg", [".opus"] = "audio/ogg", [".aac"] = "audio/aac", [".wma"] = "audio/x-ms-wma",
};
app.MapMethods("/music/{**file}", ["GET", "HEAD"], (HttpContext c) =>
{
  var rel = RawPathAfter(c, "/music/");
  if (rel is null || !MusicFiles.IsAudio(rel) || rel.Split('\\').Any(s => s.StartsWith('.'))) return Results.NotFound();
  var root = library.Root.TrimEnd('\\') + "\\";
  var full = Path.GetFullPath(Path.Combine(root, rel));
  if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(full)) return Results.NotFound();
  var info = new FileInfo(full);
  return Results.File(full, audioTypes[Path.GetExtension(full)], lastModified: info.LastWriteTimeUtc,
    entityTag: new Microsoft.Net.Http.Headers.EntityTagHeaderValue($"\"{info.Length:x}-{info.LastWriteTimeUtc.Ticks:x}\""),
    enableRangeProcessing: true);
});

// Songs in formats browsers can't play: converted to AAC once, then served from the cache.
app.MapGet("/stream/{**file}", async (HttpContext c) =>
{
  if (RawPathAfter(c, "/stream/") is string rel) await transcoder.Handle(c, rel);
  else c.Response.StatusCode = 404;
});

// ---- Songs joined into one unbroken stream, so browsers play them with no gaps ----
var joinedSongs = new JoinedSongsList();
app.MapPost("/api/joined", async (HttpContext c) =>
{
  var songs = ((await Body(c))["paths"] as JsonArray)?.Select(p => p.Text() ?? "").ToList() ?? [];
  if (songs.Count is 0 or > 1000) return Error(400, "Choose the songs to play");
  var files = new List<string>();
  foreach (var song in songs)
  {
    if (!MusicFiles.IsAudio(song) || transcoder.SourcePath(song) is not string file || !File.Exists(file)) return Error(404, "A song wasn't found");
    files.Add(file);
  }
  var joined = await Task.Run(() => joinedSongs.Open(files));
  if (joined is null) return Error(422, "That song can't be joined to others");
  return Ok(new
  {
    url = $"/joined/{joined.Id}/songs.m3u8",
    duration = joined.Duration,
    songs = joined.Songs.Select((s, i) => new { path = songs[i], start = s.Start, duration = s.Duration }),
  });
});
app.MapGet("/joined/{id}/{file}", (string id, string file) =>
{
  if (joinedSongs.Find(id) is not JoinedSongs joined) return Results.NotFound();
  if (file == "songs.m3u8") return Results.Text(joined.Playlist(), "application/vnd.apple.mpegurl");
  if (file == "header.mp4") return Results.Bytes(joined.Header(), "audio/mp4");
  return file.EndsWith(".m4s") && int.TryParse(file[..^4], out var n) && n >= 0 && n < joined.PieceCount
    ? Results.Bytes(joined.Piece(n), "audio/mp4")
    : Results.NotFound();
});

// ---- Albums and songs found in the music folder ----
app.MapGet("/api/library", async (HttpContext c) =>
{
  try
  {
    var scanned = await library.Get();
    var albums = scanned.Select(a => a with
    {
      // The version makes pages fetch a cover again after "Change cover".
      Art = $"/api/art?folder={Uri.EscapeDataString(a.Folder)}{(coverArt.Version(a.Folder) is string v ? $"&v={v}" : "")}",
      Tracks = a.Tracks.Select(t => t.Transcode ? t with { CacheStatus = transcoder.Status(t.Path) } : t).ToList(),
    }).ToList();
    return Ok(new { albums });
  }
  catch (Exception e)
  {
    Console.Error.WriteLine($"Could not read {library.Root}: {e.Message}");
    return Error(500, IsHost(c) ? $"Could not read {library.Root}: {e.Message}" : "Couldn't read the music folder");
  }
});

// Scan the music folder again now (normally changes are picked up automatically).
app.MapPost("/api/library/rescan", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "The library can only be rescanned on the host computer");
  var changed = await RescanLibrary();
  var albums = await library.Get();
  return Ok(new { changed, albums = albums.Count, songs = albums.Sum(a => a.Tracks.Count) });
});

// ---- Album covers ----
// From the album folder, the music files' own artwork, or looked up online (and then
// saved into the album folder as cover.jpg).
app.MapGet("/api/art", async (HttpContext c) =>
{
  var album = await library.ByFolder(c.Request.Query["folder"].ToString());
  if (album is null) return Results.NotFound();
  Cover? art;
  try
  {
    art = await coverArt.Get(album.Folder, album.Artist, album.Name, album.Tracks.Select(t => t.Path).ToList());
  }
  catch (Exception e)
  {
    Console.Error.WriteLine($"Cover art error: {e.Message}");
    return Results.StatusCode(500);
  }
  if (art is null) return Results.NotFound();
  // Revalidated each time, so a new cover shows up.
  c.Response.Headers.CacheControl = "no-cache";
  if (art.File is string file)
  {
    var info = new FileInfo(file);
    return Results.File(file, CoverArt.ImageType(file), lastModified: info.LastWriteTimeUtc,
      entityTag: new Microsoft.Net.Http.Headers.EntityTagHeaderValue($"\"{info.Length:x}-{info.LastWriteTimeUtc.Ticks:x}\""));
  }
  return Results.Bytes(art.Data!, art.Type);
});

// ---- Change cover (host only) ----
// Covers to choose from on MusicBrainz. ?artist= and ?album= search for something
// other than the album's own tags.
app.MapGet("/api/art/candidates", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Covers can only be changed on the host computer");
  var album = await library.ByFolder(c.Request.Query["folder"].ToString());
  if (album is null) return Error(404, "No such album");
  var q = c.Request.Query;
  try
  {
    var candidates = await coverArt.Candidates(q.ContainsKey("artist") ? q["artist"].ToString() : album.Artist,
      q.ContainsKey("album") ? q["album"].ToString() : album.Name);
    return Ok(new { candidates, current = coverArt.Describe(album.Folder) });
  }
  catch (Exception e)
  {
    return Error(502, $"Couldn't search MusicBrainz: {e.Message}");
  }
});

// Set the cover: JSON { id } or { none: true }, or an image file as the body.
app.MapPost("/api/art/cover", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Covers can only be changed on the host computer");
  var album = await library.ByFolder(c.Request.Query["folder"].ToString());
  if (album is null) return Error(404, "No such album");
  CoverChoice choice;
  var type = c.Request.ContentType?.Split(';')[0].Trim().ToLowerInvariant() ?? "";
  if (type.StartsWith("image/"))
  {
    if (c.Request.ContentLength > 25 * 1024 * 1024) return Error(413, "That image is too big; choose one under 25 MB");
    using var buffer = new MemoryStream();
    await c.Request.Body.CopyToAsync(buffer, c.RequestAborted);
    if (buffer.Length > 25 * 1024 * 1024) return Error(413, "That image is too big; choose one under 25 MB");
    choice = new CoverChoice(null, buffer.ToArray(), type, false);
  }
  else
  {
    var b = await Body(c);
    choice = new CoverChoice(b["id"].Str() is { Length: > 0 } id ? id : null, null, null, b["none"].IsTrue());
  }
  if (choice.Data is null && choice.Id is null && !choice.None) return Error(400, "Choose a cover");
  try
  {
    await coverArt.SetCover(album.Folder, choice);
  }
  catch (Exception e) when (e is not ProblemException)
  {
    Console.Error.WriteLine($"Changing the cover failed: {e.Message}");
    throw;
  }
  deviceHub.Broadcast("library-updated", new { });
  return Ok(new { ok = true });
});

// ---- Edit album (host only) ----
// Album title, album artist, year and genre, and each song's number, disc, title and
// artist, saved into the music files' own tags.

// The album's songs (from the library) in the given folder.
async Task<Album?> AlbumIn(string folder, string? albumName, string? artist)
{
  var all = await library.Get();
  return all.FirstOrDefault(a => a.Folder == folder && (albumName is null || (a.Name == albumName && a.Artist == artist)))
    ?? all.FirstOrDefault(a => a.Folder == folder);
}
static string Slashes(string path) => path.Replace('\\', '/');

app.MapGet("/api/albums/tags", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Albums can only be edited on the host computer");
  var q = c.Request.Query;
  var album = await AlbumIn(q["folder"].ToString(), q.ContainsKey("album") ? q["album"].ToString() : null, q["artist"].ToString());
  if (album is null) return Error(404, "No such album");
  var songs = album.Tracks.Select(t =>
  {
    SongTagValues tags;
    try
    {
      tags = SongTags.Read(Path.Combine(library.Root, t.Path));
    }
    catch
    {
      tags = new SongTagValues();
    }
    return (Track: t, Tags: tags);
  }).ToList();
  // The album's details from its songs (the first song that has each).
  string First(Func<SongTagValues, string?> get) => songs.Select(s => get(s.Tags)).FirstOrDefault(v => !string.IsNullOrEmpty(v)) ?? "";
  var year = songs.Select(s => s.Tags.Year).FirstOrDefault(y => y is not null) ?? album.Year;
  return Ok(new
  {
    album = new
    {
      album = First(t => t.Album) is { Length: > 0 } title ? title : album.Name,
      albumArtist = First(t => t.AlbumArtist) is { Length: > 0 } artist ? artist : album.Artist,
      year = year is int y ? (object)y : "",
      genre = First(t => t.Genre),
    },
    tracks = songs.Select(s => new
    {
      path = Slashes(s.Track.Path),
      file = Path.GetFileName(s.Track.Path),
      title = string.IsNullOrEmpty(s.Tags.Title) ? s.Track.Title : s.Tags.Title,
      artist = string.IsNullOrEmpty(s.Tags.Artist) ? s.Track.Artist : s.Tags.Artist,
      track = s.Tags.Track ?? s.Track.Track_,
      disc = s.Tags.Disc,
      editable = SongTags.CanWrite(s.Track.Path),
    }),
    // Tags are written by Audio Central itself, so saving always works.
    canSave = true,
    // Tick "Rename to match" for albums already named the way Audio Central names them.
    renameByDefault = AlbumNames.FollowsNaming(Slashes(album.Folder), songs.Select(s => Slashes(s.Track.Path))),
  });
});

// Body: { folder, album: { album, albumArtist, year, genre }, tracks: [{ path, title, artist, track, disc }] }.
// Only songs whose tags change are rewritten.
// With rename: true, the folder and files are renamed to match ("Artist - Album
// (Year)\01 Title.ext"); with dryRun: true, nothing is saved and the new names are
// returned, for the editor's preview.
app.MapPost("/api/albums/tags", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Albums can only be edited on the host computer");
  var b = await Body(c);
  var folder = b["folder"].Text();
  var albumTags = b["album"] as JsonObject ?? [];
  var rename = b["rename"].IsTrue();
  var dryRun = b["dryRun"].IsTrue();
  if (!dryRun && Volatile.Read(ref editingAlbum) == 1) return Error(409, "Another album is being saved; try again in a moment");
  var albumTitle = albumTags["album"].Text().Trim();
  var albumArtist = albumTags["albumArtist"].Text().Trim();
  if (albumTitle.Length == 0 || albumArtist.Length == 0) return Error(400, "An album needs a title and an album artist");
  int? year = null;
  var yearText = albumTags["year"].Text().Trim();
  if (yearText.Length > 0)
  {
    if (!int.TryParse(yearText, out var y) || y is < 1000 or > 9999) return Error(400, "The year should be four digits");
    year = y;
  }
  static int? Number(JsonNode? n) => double.TryParse(n.Text(), System.Globalization.CultureInfo.InvariantCulture, out var d) && d >= 1 ? (int)d : null;

  // Only songs of this album folder, as the library knows them.
  var all = await library.Get();
  var known = all.Where(a => a.Folder == folder).SelectMany(a => a.Tracks)
    .GroupBy(t => Slashes(t.Path)).ToDictionary(g => g.Key, g => g.Last());
  var edits = (b["tracks"] as JsonArray ?? []).OfType<JsonObject>().Where(t => known.ContainsKey(t["path"].Text())).ToList();
  if (edits.Count == 0) return Error(400, "No songs of this album to save");

  var discs = edits.Select(t => Number(t["disc"]) ?? 0).ToList();
  int? discTotal = discs.Max() > 1 ? discs.Max() : null;
  var perDisc = discs.GroupBy(d => d).ToDictionary(g => g.Key, g => g.Count());

  // The new names, if renaming. A folder that holds other albums too keeps its name.
  var folderSlashes = Slashes(folder);
  var sharedFolder = all.Count(a => a.Folder == folder) > 1;
  var plan = rename
    ? AlbumNames.Plan(folderSlashes.Length > 0 ? folderSlashes : ".", albumArtist, albumTitle, year,
        edits.Select(t => new SongToName(t["path"].Text(), t["title"].Text().Trim(), Number(t["track"]), Number(t["disc"]))).ToList(),
        keepFolder: sharedFolder)
    : null;
  if (dryRun)
  {
    return Ok(new
    {
      preview = plan is null ? null : new
      {
        folder = plan.Folder,
        folderChanges = plan.Folder != plan.From,
        keptBecause = sharedFolder ? "This folder holds other albums too, so only the songs are renamed."
          : plan.From == "." ? "These songs are directly in the music folder, so only the songs are renamed." : null,
        files = plan.Files.Where(f => f.From != f.To).Select(f => new { from = f.From[(f.From.LastIndexOf('/') + 1)..], to = f.To[(f.To.LastIndexOf('/') + 1)..] }),
      },
    });
  }

  if (Interlocked.Exchange(ref editingAlbum, 1) == 1) return Error(409, "Another album is being saved; try again in a moment");
  var failed = new List<object>();
  var saved = 0;
  object? renamed = null;
  var renamedSongs = 0;
  var renameError = (string?)null;
  try
  {
    var musicRoot = library.Root;
    foreach (var t in edits)
    {
      var songPath = t["path"].Text();
      var file = Path.Combine(musicRoot, known[songPath].Path);
      if (!SongTags.CanWrite(file))
      {
        failed.Add(new { path = songPath, error = $"{Path.GetExtension(file)} files can't hold tags" });
        continue;
      }
      var disc = Number(t["disc"]);
      var wanted = new SongTagValues
      {
        Title = t["title"].Text().Trim(),
        Artist = t["artist"].Text().Trim() is { Length: > 0 } artist ? artist : albumArtist,
        Album = albumTitle,
        AlbumArtist = albumArtist,
        Year = year,
        Genre = albumTags["genre"].Text().Trim(),
        Track = Number(t["track"]),
        TrackTotal = perDisc.GetValueOrDefault(disc ?? 0),
        Disc = disc,
        DiscTotal = disc is not null ? discTotal ?? disc : null,
      };
      try
      {
        var now = SongTags.Read(file);
        static string Show(object? v) => v?.ToString() ?? "";
        var changed = Show(now.Title) != Show(wanted.Title) || Show(now.Artist) != Show(wanted.Artist)
          || Show(now.Album) != Show(wanted.Album) || Show(now.AlbumArtist) != Show(wanted.AlbumArtist)
          || Show(now.Year) != Show(wanted.Year) || Show(now.Genre) != Show(wanted.Genre)
          || Show(now.Track) != Show(wanted.Track) || Show(now.Disc) != Show(wanted.Disc);
        if (!changed) continue;
        // Totals are left as they were unless the numbers themselves change.
        if (now.Track == wanted.Track && now.TrackTotal is null) wanted = wanted with { TrackTotal = null };
        if (now.Disc == wanted.Disc && now.DiscTotal is null) wanted = wanted with { DiscTotal = null };
        await SongTags.Write(file, wanted, TagFields.Title | TagFields.Artist | TagFields.Album | TagFields.AlbumArtist
          | TagFields.Year | TagFields.Genre | TagFields.Track | TagFields.Disc);
        saved++;
      }
      catch (Exception e)
      {
        failed.Add(new { path = songPath, error = e.Message });
      }
    }
    // Rename only when every song's tags saved, so names and tags agree.
    if (plan is not null && failed.Count == 0)
    {
      try
      {
        var result = await AlbumNames.Rename(musicRoot, plan);
        string Full(string rel) => Path.Combine([musicRoot, .. rel.Split('/')]);
        library.MovePaths(result.Moved.Select(m => (Full(m.From), Full(m.To))));
        var newFolder = result.Folder == "." ? "" : result.Folder.Replace('/', '\\');
        renamedSongs = result.Moved.Count;
        renamed = new { folder = newFolder, songs = result.Moved.Count, folderError = result.FolderError };
        if (result.Folder != plan.From)
        {
          coverArt.MoveFolder(folder, newFolder);
          await activity.MoveAlbum(folder, newFolder);
          deviceHub.Broadcast("activity", activity.State());
          if (await collections.MoveAlbum(folder, newFolder)) deviceHub.Broadcast("collections", collections.All());
          if (await storageBin.MoveAlbum(folder, newFolder)) deviceHub.Broadcast("storage", storageBin.All());
        }
        // Playlists keep pointing at the renamed songs.
        var moves = result.Moved.ToDictionary(m => m.From.Replace('/', '\\'), m =>
        {
          var edit = edits.First(t => t["path"].Text() == m.From);
          return new PlaylistTrack
          {
            Path = m.To.Replace('/', '\\'),
            Title = edit["title"].Text().Trim(),
            Artist = edit["artist"].Text().Trim() is { Length: > 0 } artist ? artist : albumArtist,
            Album = albumTitle,
          };
        });
        if (moves.Count > 0 && await playlists.RenamePaths(moves) > 0) deviceHub.Broadcast("playlists-changed", new { });
      }
      catch (Exception e)
      {
        renameError = e.Message;
        renamed = new { error = e.Message };
      }
    }
  }
  finally
  {
    Volatile.Write(ref editingAlbum, 0);
  }
  if (saved > 0 || renamedSongs > 0 || renamed is not null && renameError is null)
  {
    try
    {
      await RescanLibrary();
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Library rescan failed: {e.Message}");
    }
  }
  Console.WriteLine($"Edit album: saved {saved} song(s){(failed.Count > 0 ? $", {failed.Count} failed" : "")}" +
    $"{(renamedSongs > 0 ? $", renamed {renamedSongs}" : "")}{(renameError is not null ? $", rename failed: {renameError}" : "")} in {folder}");
  return Ok(new { saved, failed, renamed });
});

// ---- Converted songs ----
// Conversion status for the given songs: { statuses: { [path]: 'needed' | 'converting' | 'cached' } }
app.MapPost("/api/cache/status", async (HttpContext c) =>
{
  var songs = ((await Body(c))["paths"] as JsonArray ?? []).Select(n => n.Text()).Distinct();
  return Ok(new { statuses = songs.ToDictionary(s => s, transcoder.Status) });
});
// How much the conversion cache holds: { songs, bytes }
app.MapGet("/api/cache", () => Ok(transcoder.Summary()));
// Delete every converted song. Open pages refresh their status badges.
app.MapPost("/api/cache/clear", (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Converted songs can only be cleared on the host computer");
  var result = transcoder.Clear();
  deviceHub.Broadcast("library-updated", new { });
  return Ok(result);
});

// ---- Playlists ----
// Stored as JSON files in data\playlists. Every change tells open pages to redraw them.
async Task<IResult> PlaylistChange(Func<Task<object?>> change)
{
  var result = await change();
  deviceHub.Broadcast("playlists-changed", new { });
  return Ok(result ?? new { ok = true });
}
app.MapGet("/api/playlists", async () => Ok(new { playlists = await playlists.List() }));
app.MapPost("/api/playlists", async (HttpContext c) =>
{
  var b = await Body(c);
  return await PlaylistChange(async () => await playlists.Create(b["name"], b["tracks"]));
});
app.MapPatch("/api/playlists/{id}", async (HttpContext c, string id) =>
{
  var b = await Body(c);
  return await PlaylistChange(async () => await playlists.Update(id, b));
});
app.MapPost("/api/playlists/{id}/tracks", async (HttpContext c, string id) =>
{
  var b = await Body(c);
  return await PlaylistChange(async () => await playlists.AddTracks(id, b["tracks"]));
});
app.MapDelete("/api/playlists/{id}", (string id) => PlaylistChange(async () =>
{
  await playlists.Remove(id);
  await activity.Forget($"playlist:{id}");
  deviceHub.Broadcast("activity", activity.State());
  return null;
}));

// ---- Collections: the household's own groups of albums ----
// Every change tells open pages, which redraw them.
async Task<IResult> CollectionChange(Func<Task<object?>> change)
{
  var result = await change();
  var all = collections.All();
  deviceHub.Broadcast("collections", all);
  return Ok(result ?? new { collections = all });
}
app.MapGet("/api/collections", () => Ok(new { collections = collections.All() }));
// { name, albums?: ['<folder>', ...] }
app.MapPost("/api/collections", async (HttpContext c) =>
{
  var b = await Body(c);
  return await CollectionChange(async () => new { collection = await collections.Create(b["name"], b["albums"]) });
});
// { name }
app.MapPost("/api/collections/{id}/name", async (HttpContext c, string id) =>
{
  var b = await Body(c);
  return await CollectionChange(async () => { await collections.Rename(id, b["name"]); return null; });
});
// { folder, in: true | false }
app.MapPost("/api/collections/{id}/album", async (HttpContext c, string id) =>
{
  var b = await Body(c);
  return await CollectionChange(async () => { await collections.SetAlbum(id, b["folder"], !b["in"].IsFalse()); return null; });
});
app.MapDelete("/api/collections/{id}", (string id) =>
  CollectionChange(async () => { await collections.Remove(id); return null; }));

// ---- The storage bin: albums kept but not listed ----
app.MapGet("/api/storage", () => Ok(new { albums = storageBin.All() }));
// { folder, in: true | false }
app.MapPost("/api/storage", async (HttpContext c) =>
{
  var b = await Body(c);
  await storageBin.Set(b["folder"], !b["in"].IsFalse());
  var all = storageBin.All();
  deviceHub.Broadcast("storage", all);
  return Ok(new { albums = all });
});

// ---- Favourites and what's been played (the whole household's) ----
app.MapGet("/api/activity", () => Ok(activity.State()));
// { key: 'album:<folder>' | 'playlist:<id>', on: true | false }
app.MapPost("/api/activity/favourite", async (HttpContext c) =>
{
  var b = await Body(c);
  await activity.SetFavourite(b["key"].Str(), !b["on"].IsFalse());
  deviceHub.Broadcast("activity", activity.State());
  return Ok(activity.State());
});
// A page played a song from this album or playlist for 30 seconds.
app.MapPost("/api/activity/played", async (HttpContext c) =>
{
  await activity.Play((await Body(c))["key"].Str());
  deviceHub.Broadcast("activity", activity.State());
  return Ok(new { ok = true });
});

// ---- Backups: playlists, collections, favourites and plays, and the storage bin ----
// A backup made now, as a file to save.
app.MapGet("/api/backup", async () =>
{
  try
  {
    var data = await backups.Snapshot();
    return Results.File(JsonSerializer.SerializeToUtf8Bytes(data, Json.Indented), "application/json; charset=utf-8", backups.DownloadName());
  }
  catch (Exception e)
  {
    return Error(500, $"Couldn't make a backup: {e.Message}");
  }
});
// The backups kept on the host (one a day, and one before each restore).
app.MapGet("/api/backups", (HttpContext c) =>
  IsHost(c) ? Ok(new { folder = backups.Dir, backups = backups.List() }) : Error(403, "Backups can only be seen on the host computer"));
// Body: { name } (a backup kept on the host) or { backup } (one from a file).
// Replaces everything a backup holds; how things were is saved first. Every page is told.
app.MapPost("/api/backups/restore", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Backups can only be restored on the host computer");
  var b = await Body(c);
  var data = b["name"].Str() is { Length: > 0 } name ? await backups.Read(name) : b["backup"];
  var result = await backups.Restore(data);
  Console.WriteLine($"Restored a backup: {JsonSerializer.Serialize(result, Json.Options)}");
  deviceHub.Broadcast("playlists-changed", new { });
  deviceHub.Broadcast("collections", collections.All());
  deviceHub.Broadcast("activity", activity.State());
  deviceHub.Broadcast("storage", storageBin.All());
  deviceHub.Broadcast("cd", cdRipper.State());
  return Ok(result);
});

// ---- Settings ----
// Anyone can see them; only the host computer itself can change them or browse its folders.
app.MapGet("/api/settings", (HttpContext c) =>
{
  // Only the host computer is told where the music lives.
  var host = IsHost(c);
  return Ok(new
  {
    musicDir = host ? library.Root : null,
    canEdit = host,
    isHost = host,
    // No music folder chosen yet: the host is welcomed and asked for one.
    firstRun = host && settings.GetString("musicDir") is null && NonEmpty(Environment.GetEnvironmentVariable("MUSIC_DIR")) is null,
  });
});
app.MapGet("/api/folders", (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Folders can only be browsed on the host computer");
  try
  {
    return Ok(Settings.ListFolders(c.Request.Query["path"].ToString()));
  }
  catch (Exception e)
  {
    return Error(400, $"Can't open that folder: {e.Message}");
  }
});
app.MapPost("/api/settings", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Settings can only be changed on the host computer");
  var requested = (await Body(c))["musicDir"].Text().Trim();
  if (requested.Length == 0) return Error(400, "Choose a folder");
  string newDir;
  try
  {
    newDir = Path.GetFullPath(requested);
  }
  catch
  {
    return Error(400, $"{requested} doesn't exist or isn't a folder");
  }
  if (!Directory.Exists(newDir)) return Error(400, $"{newDir} doesn't exist or isn't a folder");

  int songCount;
  try
  {
    songCount = MusicFiles.FindAudioFiles(newDir).Count;
  }
  catch (Exception e)
  {
    return Error(400, $"Can't read {newDir}: {e.Message}");
  }

  await settings.Set("musicDir", newDir);
  if (!string.Equals(newDir, library.Root, StringComparison.OrdinalIgnoreCase))
  {
    await hostPlayer.Stop();      // its songs belong to the old folder
    hostPlayer.Root = newDir;
    transcoder.Root = newDir;
    coverArt.Root = newDir;
    library.SetRoot(newDir);
    watcher.Watch(newDir);
    Console.WriteLine($"Music folder changed to {newDir}");
    deviceHub.Broadcast("library-changed", new { root = newDir });
  }
  return Ok(new { musicDir = library.Root, songCount, canEdit = true });
});

// ---- Updates ----
// Anyone can see whether there's a new version; only the host computer can check now
// or install it. Progress arrives as 'update' events.
app.MapGet("/api/update", () => Ok(updater.State()));
app.MapPost("/api/update/check", async (HttpContext c) =>
  IsHost(c) ? Ok(await updater.Check()) : Error(403, "Updates can only be checked for on the host computer"));
app.MapPost("/api/update/install", (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "Audio Central can only be updated on the host computer");
  _ = updater.Install();
  return Ok(updater.State());
});

// ---- CD ripping ----
// Any device can start a rip or change rip options; it always rips in the host's drive.

app.MapGet("/api/cd", () => Ok(cdRipper.State()));
app.MapPost("/api/cd/rip", () =>
{
  if (cdRipper.Status == "ripping") return Error(409, "Already ripping");
  try
  {
    // Runs in the background; progress arrives as 'cd' events.
    _ = cdRipper.Start();
  }
  catch (InvalidOperationException e)
  {
    return Error(e.Message == "Already ripping" ? 409 : 400, e.Message);
  }
  return Ok(cdRipper.State());
});
app.MapPost("/api/cd/lookup", async () =>
{
  await cdRipper.LookUpAgain();
  return Ok(cdRipper.State());
});
app.MapPost("/api/cd/cancel", () =>
{
  cdRipper.Cancel();
  return Ok(cdRipper.State());
});
app.MapPost("/api/cd/eject", () =>
{
  if (cdRipper.Status == "ripping") return Error(409, "Cancel the rip first");
  cdRipper.Eject();
  return Ok(new { ok = true });
});
app.MapPost("/api/cd/options", async (HttpContext c) =>
{
  if (!IsHost(c)) return Error(403, "CD settings can only be changed on the host computer");
  var b = await Body(c);
  try
  {
    await cdRipper.SetOptions(b["format"], b["autoRip"], b["eject"]);
  }
  catch (ArgumentException e)
  {
    return Error(400, e.Message);
  }
  return Ok(cdRipper.State());
});

// ---- Playback through the host's own speakers ----

app.MapGet("/api/host/state", () => Ok(hostPlayer.State()));

async Task<IResult> HostAction(HttpContext c, Func<JsonObject, Task> action)
{
  try
  {
    await action(await Body(c));
    return Ok(hostPlayer.State());
  }
  catch (InvalidOperationException e)
  {
    // The state first: it has an `error` of its own (usually null), which mustn't
    // hide this one.
    return Results.Json(hostPlayer.State() with { Error = e.Message }, Json.Options, statusCode: 400);
  }
}
// Typed as a Delegate, so the answer is written (not taken as a plain RequestDelegate).
Delegate Host(Func<JsonObject, Task> action) => (HttpContext c) => HostAction(c, action);
app.MapPost("/api/host/play", Host(b =>
  hostPlayer.Play(b["queue"], (int)(b["index"].Num() ?? -1), b["playlist"] is JsonValue v && v.TryGetValue<string>(out var id) ? id : null)));
app.MapPost("/api/host/pause", Host(_ => hostPlayer.Pause()));
app.MapPost("/api/host/resume", Host(_ => hostPlayer.Resume()));
app.MapPost("/api/host/seek", Host(b => hostPlayer.Seek(b["position"].Num() ?? 0)));
app.MapPost("/api/host/volume", Host(b => hostPlayer.SetVolume(b["volume"].Num() ?? double.NaN)));
app.MapPost("/api/host/next", Host(_ => hostPlayer.Next()));
app.MapPost("/api/host/previous", Host(_ => hostPlayer.Previous()));
app.MapPost("/api/host/stop", Host(_ => hostPlayer.Stop()));

// Music on the host's speakers is counted here (no page plays it): a song counts
// once it has played 30 seconds. Checked every 5 seconds.
string? hostCounted = null;
async Task CountHostPlay()
{
  var s = hostPlayer.State();
  var songPath = s.Track?.Path;
  if (songPath is null || !s.Playing || s.Paused) return;
  mediaControls?.Show(s);       // keeps the position on the lock screen current
  if (s.Position < 5 && hostCounted == songPath) hostCounted = null;   // started again
  if (s.Position < 30 || hostCounted == songPath) return;
  hostCounted = songPath;
  var key = s.Playlist is not null ? $"playlist:{s.Playlist}" : null;
  if (key is null)
  {
    var album = (await library.Get()).FirstOrDefault(a => a.Tracks.Any(t => t.Path == songPath));
    if (album is not null) key = $"album:{album.Folder}";
  }
  if (key is null) return;
  await activity.Play(key);
  deviceHub.Broadcast("activity", activity.State());
}
using var hostCountTimer = new Timer(_ => CountHostPlay().ContinueWith(t =>
{
  if (t.Exception is not null) Console.Error.WriteLine($"Couldn't count a play: {t.Exception.InnerException?.Message}");
}), null, TimeSpan.FromSeconds(5), TimeSpan.FromSeconds(5));

// Today's backup, made shortly after starting and checked for every hour after.
void BackUpToday() => backups.SaveDaily().ContinueWith(t =>
{
  if (t.Exception is not null) Console.Error.WriteLine($"Couldn't make today's backup: {t.Exception.InnerException?.Message}");
  else if (t.Result is string name) Console.WriteLine($"Backed up playlists, collections, favourites, plays and the storage bin: {name}");
});
using var backupTimer = new Timer(_ => BackUpToday(), null, TimeSpan.FromSeconds(10), TimeSpan.FromHours(1));

// Open event streams finish, so the server stops straight away.
// Don't leave music playing on the host after the server stops.
app.Lifetime.ApplicationStopping.Register(() =>
{
  hostPlayer.DisposeAsync().AsTask().Wait(TimeSpan.FromSeconds(3));
  cdRipper.Dispose();
  mediaControls?.Dispose();
  joinedSongs.Dispose();
  deviceHub.CloseAll();
  watcher.Dispose();
  updater.Dispose();
});

watcher.Watch(musicDir);
updater.Start();

// Scan in the background at startup, so the first page load is quick too.
_ = library.Get().ContinueWith(t =>
{
  if (t.Exception is not null) Console.Error.WriteLine($"Library scan failed: {t.Exception.InnerException?.Message}");
});

app.Lifetime.ApplicationStarted.Register(() =>
{
  Console.WriteLine($"Audio Central {AppVersion.Version} running at http://localhost:{port}");
  Console.WriteLine($"Other devices at home: http://{Environment.MachineName.ToLowerInvariant()}:{port}");
  Console.WriteLine($"Music folder: {musicDir}");
  Console.WriteLine($"Data: {dataDir}");
  Console.WriteLine($"Conversion cache: {cacheDir}");
  Console.WriteLine($"Playlists: {playlistDir}");
  Console.WriteLine($"Backups: {backups.Dir}");
  tray?.Started();
});

try
{
  app.Run();
}
catch (IOException e) when (tray is not null)
{
  // Most likely another program has the port. The icon stays, with its log, until Quit.
  Console.Error.WriteLine(e.Message);
  tray.Fail($"Audio Central couldn't start: another program may be using port {port}. See the log for details.");
  tray.WaitForQuit();
}
finally
{
  tray?.Dispose();
}

static string? NonEmpty(string? s) => string.IsNullOrEmpty(s) ? null : s;

// The request's JSON body as an object: empty when there's none or it isn't JSON.
static async Task<JsonObject> Body(HttpContext c)
{
  if (c.Request.ContentLength == 0 || c.Request.ContentType?.Contains("json", StringComparison.OrdinalIgnoreCase) != true) return [];
  JsonNode? node;
  try
  {
    node = await JsonNode.ParseAsync(c.Request.Body, cancellationToken: c.RequestAborted);
  }
  catch (JsonException)
  {
    throw new ProblemException("That request couldn't be read");
  }
  return node as JsonObject ?? [];
}

// The path after a prefix, decoded one part at a time (so an encoded slash in a file
// name can't climb folders), with Windows separators. Null if it can't be used.
static string? RawPathAfter(HttpContext c, string prefix)
{
  var raw = c.Features.Get<IHttpRequestFeature>()?.RawTarget ?? c.Request.Path.Value ?? "";
  var query = raw.IndexOf('?');
  if (query >= 0) raw = raw[..query];
  if (!raw.StartsWith(prefix, StringComparison.Ordinal)) return null;
  var parts = raw[prefix.Length..].Split('/').Select(Uri.UnescapeDataString).ToList();
  if (parts.Any(s => s.Length == 0 || s == "." || s == ".." || s.Contains('/') || s.Contains('\\') || s.Contains(':')))
  {
    return null;
  }
  return string.Join('\\', parts);
}
