// Backups of the household's own data: playlists, collections, favourites and plays,
// the storage bin, and the CD options. A backup is one JSON file, so it can be kept anywhere.
//
// One is saved by itself each day in data\backups (the last 14 are kept), and one
// is saved before every restore, so a restore can be undone. The music folder isn't
// part of a backup: it belongs to the computer, not to the household's data.

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AudioCentral.Stores;

public sealed record BackupInfo(string Name, string Created, long Bytes, bool BeforeRestore);

public sealed partial class Backups
{
  public const int Format = 1;
  const int KeepBeforeRestore = 5;
  static readonly string[] CdOptions = ["cdFormat", "cdAutoRip", "cdEject"];

  [GeneratedRegex(@"^audio-central-\d{4}-\d{2}-\d{2}\.json$")]
  private static partial Regex Daily();

  [GeneratedRegex(@"^audio-central-\d{4}-\d{2}-\d{2}-\d{6}-before-restore\.json$")]
  private static partial Regex BeforeRestore();

  public string Dir { get; }
  readonly Playlists playlists;
  readonly Collections collections;
  readonly Activity activity;
  readonly StorageBin storageBin;
  readonly Settings settings;
  readonly int keep;
  readonly Func<DateTime> now;

  // dir: where backups are kept. The stores are the server's own, so a restore
  // changes what every page sees.
  public Backups(string dir, Playlists playlists, Collections collections, Activity activity,
    StorageBin storageBin, Settings settings,    int keep = 14, Func<DateTime>? now = null)
  {
    Dir = Path.GetFullPath(dir);
    this.playlists = playlists;
    this.collections = collections;
    this.activity = activity;
    this.storageBin = storageBin;
    this.settings = settings;
    this.keep = keep;
    this.now = now ?? (() => DateTime.Now);
    Directory.CreateDirectory(Dir);
  }

  // "2026-11-29" and "2026-11-29-143005", in the computer's own time.
  static string Stamp(DateTime date, bool withTime = false) =>
    date.ToString(withTime ? "yyyy-MM-dd-HHmmss" : "yyyy-MM-dd", CultureInfo.InvariantCulture);

  // Throws (400) unless data looks like a backup this version can restore.
  public static JsonObject Check(JsonNode? data)
  {
    if (data is not JsonObject backup || backup["app"].Str() != "Audio Central")
    {
      throw new ProblemException("That isn't an Audio Central backup");
    }
    if (backup["format"].Num() != Format)
    {
      throw new ProblemException("That backup was made by a newer Audio Central; update this one first");
    }
    if (backup["playlists"] is not JsonArray || backup["collections"] is not JsonArray || backup["activity"] is not JsonObject)
    {
      throw new ProblemException("That backup is incomplete, so nothing was restored");
    }
    return backup;
  }

  // Everything a backup holds, as it is now.
  public async Task<JsonObject> Snapshot()
  {
    var kept = new JsonObject();
    foreach (var key in CdOptions)
    {
      if (settings.Get(key) is JsonNode value) kept[key] = value;
    }
    return new JsonObject
    {
      ["app"] = "Audio Central",
      ["format"] = Format,
      ["version"] = AppVersion.Version,
      ["created"] = Json.IsoNow(now()),
      ["playlists"] = JsonSerializer.SerializeToNode(await playlists.List(), Json.Options),
      ["collections"] = JsonSerializer.SerializeToNode(collections.All(), Json.Options),
      ["activity"] = JsonSerializer.SerializeToNode(activity.State(), Json.Options),
      ["storage"] = JsonSerializer.SerializeToNode(storageBin.All(), Json.Options),
      ["settings"] = kept,
    };
  }

  // A file name for downloading a backup made now.
  public string DownloadName() => $"audio-central-{Stamp(now())}.json";

  // Today's backup, unless there already is one. Older daily backups beyond keep
  // are removed. Returns the new file's name, or null.
  public async Task<string?> SaveDaily()
  {
    var name = $"audio-central-{Stamp(now())}.json";
    if (File.Exists(Path.Combine(Dir, name))) return null;
    await Json.WriteFileAsync(Path.Combine(Dir, name), await Snapshot());
    Prune(Daily(), keep);
    return name;
  }

  // Keeps the newest files whose names match (the names sort by date).
  void Prune(Regex pattern, int count)
  {
    var names = Directory.EnumerateFiles(Dir).Select(f => Path.GetFileName(f))
      .Where(n => pattern.IsMatch(n)).OrderByDescending(n => n, StringComparer.Ordinal).ToList();
    foreach (var name in names.Skip(count)) File.Delete(Path.Combine(Dir, name));
  }

  // The backups kept here, newest first.
  public List<BackupInfo> List() =>
    new DirectoryInfo(Dir).EnumerateFiles()
      .Where(f => Daily().IsMatch(f.Name) || BeforeRestore().IsMatch(f.Name))
      .Select(f => new BackupInfo(f.Name, Json.IsoNow(f.LastWriteTimeUtc), f.Length, BeforeRestore().IsMatch(f.Name)))
      .OrderByDescending(b => b.Created, StringComparer.Ordinal)
      .ToList();

  // One of the backups kept here, read and checked.
  public async Task<JsonObject> Read(string? name)
  {
    if (name is null || (!Daily().IsMatch(name) && !BeforeRestore().IsMatch(name))) throw new ProblemException("No such backup", 404);
    var file = Path.Combine(Dir, name);
    if (!File.Exists(file)) throw new ProblemException("No such backup", 404);
    JsonNode? data;
    try
    {
      data = JsonNode.Parse(await File.ReadAllTextAsync(file));
    }
    catch (JsonException)
    {
      throw new ProblemException("That backup can't be read; it may be damaged");
    }
    return Check(data);
  }

  // Replaces the playlists, collections, favourites and plays, the storage bin and the
  // CD options with the backup's. How things were is saved first, so it can be undone.
  // Returns what was restored and the name of the backup saved before.
  public async Task<object> Restore(JsonNode? data)
  {
    var backup = Check(data);
    var saved = $"audio-central-{Stamp(now(), withTime: true)}-before-restore.json";
    await Json.WriteFileAsync(Path.Combine(Dir, saved), await Snapshot());
    Prune(BeforeRestore(), KeepBeforeRestore);

    var playlistCount = await playlists.ReplaceAll(backup["playlists"]);
    var collectionCount = await collections.ReplaceAll(backup["collections"]);
    await activity.Replace(backup["activity"]);
    // Backups from before 0.10.0 don't say what was in the bin, so it stays as it is.
    if (backup["storage"] is JsonArray stored) await storageBin.ReplaceAll(stored);
    if (backup["settings"] is JsonObject restored)
    {
      foreach (var key in CdOptions)
      {
        if (restored.ContainsKey(key)) await settings.Set(key, restored[key]);
      }
    }
    var state = activity.State();
    return new
    {
      playlists = playlistCount,
      collections = collectionCount,
      favourites = state.Favourites.Count,
      played = state.Played.Count,
      savedBefore = saved,
    };
  }
}
