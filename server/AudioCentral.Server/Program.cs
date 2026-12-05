// Audio Central's server: serves the web app and the songs, and keeps every open page
// in step with live events. Every route is described in docs\API.md.

using System.Text.Json;
using System.Text.Json.Nodes;
using AudioCentral;
using AudioCentral.Library;
using AudioCentral.Stores;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;

var port = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var p) ? p : 3000;
// Audio Central's own files live in the user's app data folder (see AppPaths), not
// next to the program.
var paths = AppPaths.FromEnvironment();
var publicDir = AppPaths.FindPublicDir()
  ?? throw new DirectoryNotFoundException("Can't find the web app (a public folder with index.html); set AUDIO_CENTRAL_PUBLIC");
var cacheDir = paths.CacheDir;
// Things worth keeping (playlists), apart from the cache, which can be cleared.
var dataDir = paths.DataDir;
var playlistDir = Path.Combine(dataDir, "playlists");
var settings = new Settings(paths.SettingsFile);
var ffmpeg = Ffmpeg.Find([AppContext.BaseDirectory, Path.GetDirectoryName(publicDir)!]);

// The music folder: chosen on the settings page, else MUSIC_DIR, else the user's
// Music folder.
var musicDir = Path.GetFullPath(settings.GetString("musicDir") ?? NonEmpty(Environment.GetEnvironmentVariable("MUSIC_DIR")) ?? AppPaths.DefaultMusicDir());

var deviceHub = new DeviceHub();
// Tells open pages about changes as they happen (the 'cache-status' event), so pages
// don't need to keep asking.
var transcoder = new Transcoder(musicDir, cacheDir, ffmpeg,
  (songPath, status) => deviceHub.Broadcast("cache-status", new { path = songPath, status }));
var playlists = new Playlists(playlistDir);
// Favourites and what's been played, shared by the whole household.
var activity = new Activity(dataDir);
// The household's own groups of albums.
var collections = new Collections(dataDir);
// Backups of all of the above (and the CD options), one a day in data\backups.
var backups = new Backups(Path.Combine(dataDir, "backups"), playlists, collections, activity, settings);
// Its own index file: the Node server's index holds different details.
var library = new MusicLibrary(musicDir, Path.Combine(cacheDir, "library-index-windows.json"));

// Scan again and, if anything changed, tell open pages to refresh (without stopping
// playback).
async Task<bool> RescanLibrary()
{
  var (_, changed) = await library.Refresh();
  if (changed) deviceHub.Broadcast("library-updated", new { });
  return changed;
}

var watcher = new MusicWatcher(() =>
  RescanLibrary().ContinueWith(t =>
  {
    if (t.Exception is not null) Console.Error.WriteLine($"Library rescan failed: {t.Exception.InnerException?.Message}");
  }));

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

// ---- Albums and songs found in the music folder ----
app.MapGet("/api/library", async (HttpContext c) =>
{
  try
  {
    var scanned = await library.Get();
    var albums = scanned.Select(a => a with
    {
      Art = $"/api/art?folder={Uri.EscapeDataString(a.Folder)}",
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

// Album covers come in the next phase: pages show their placeholder until then.
app.MapGet("/api/art", () => Results.NotFound());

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

// ---- Backups: playlists, collections, favourites and plays ----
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
// Replaces the playlists, collections, favourites and plays; how things were is
// saved first. Every page is told.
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
  deviceHub.Broadcast("cd", CdState());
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
    transcoder.Root = newDir;
    library.SetRoot(newDir);
    watcher.Watch(newDir);
    Console.WriteLine($"Music folder changed to {newDir}");
    deviceHub.Broadcast("library-changed", new { root = newDir });
  }
  return Ok(new { musicDir = library.Root, songCount, canEdit = true });
});

// ---- CD ripping and the computer's speakers come in later phases ----
// Until then pages are told neither is available, and hide them.
object CdState() => new
{
  supported = false, drive = (string?)null, status = "unsupported", message = "", disc = (object?)null, rip = (object?)null,
  options = new { }, formats = new { },
};
app.MapGet("/api/cd", () => Ok(CdState()));
app.MapGet("/api/host/state", () => Ok(new
{
  name = Environment.MachineName, available = false, track = (object?)null, index = 0, queueLength = 0, playlist = (string?)null,
  playing = false, paused = false, position = 0, volume = 100, error = (string?)null,
}));

// Today's backup, made shortly after starting and checked for every hour after.
void BackUpToday() => backups.SaveDaily().ContinueWith(t =>
{
  if (t.Exception is not null) Console.Error.WriteLine($"Couldn't make today's backup: {t.Exception.InnerException?.Message}");
  else if (t.Result is string name) Console.WriteLine($"Backed up playlists, collections, favourites and plays: {name}");
});
using var backupTimer = new Timer(_ => BackUpToday(), null, TimeSpan.FromSeconds(10), TimeSpan.FromHours(1));

// Open event streams finish, so the server stops straight away.
app.Lifetime.ApplicationStopping.Register(() =>
{
  deviceHub.CloseAll();
  watcher.Dispose();
});

// Started by the Windows tray app: it asks the server to stop by closing its input
// (Windows has no gentle signal to send), and if the tray app goes away, so does the
// server.
if (Environment.GetEnvironmentVariable("AUDIO_CENTRAL_STDIN_STOP") == "1")
{
  new Thread(() =>
  {
    try
    {
      using var input = Console.OpenStandardInput();
      var buffer = new byte[256];
      while (input.Read(buffer) > 0) { }
    }
    catch
    {
      // Input gone: stop just the same.
    }
    app.Lifetime.StopApplication();
  }) { IsBackground = true }.Start();
}

watcher.Watch(musicDir);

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
  Console.WriteLine(ffmpeg is not null ? $"ffmpeg: {ffmpeg}" : "ffmpeg not found: Apple Lossless songs will not play");
});

app.Run();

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
