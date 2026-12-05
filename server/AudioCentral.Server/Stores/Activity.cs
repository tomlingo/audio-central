// What the household has been listening to, and its favourites: shared by every
// device, kept in the data folder (data\activity.json) next to the playlists.
//
//   favourites: ['album:<folder>', 'playlist:<id>', ...]   newest first
//   played: { 'album:<folder>': { at: time, count }, ... }
//
// Albums are known by their folder, playlists by their id.

using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AudioCentral.Stores;

public sealed record Played(double At, double Count);

public sealed record ActivityState(List<string> Favourites, Dictionary<string, Played> Played);

public sealed partial class Activity
{
  [GeneratedRegex("^(album|playlist):.{1,600}$", RegexOptions.Singleline)]
  private static partial Regex KeyPattern();

  readonly string file;
  readonly OneAtATime inTurn = new();   // saves happen one at a time
  readonly Lock gate = new();
  List<string> favourites;
  Dictionary<string, Played> played;

  public Activity(string dir)
  {
    Directory.CreateDirectory(dir);
    file = Path.Combine(dir, "activity.json");
    (favourites, played) = Tidy(Json.ReadFile(file));
  }

  public static bool ValidKey(string? key) => key is not null && KeyPattern().IsMatch(key);

  // Favourites and plays as saved (or from a backup), leaving out anything that isn't one.
  internal static (List<string>, Dictionary<string, Played>) Tidy(JsonNode? data)
  {
    var played = new Dictionary<string, Played>();
    if (data?["played"] is JsonObject saved)
    {
      foreach (var (key, p) in saved)
      {
        if (ValidKey(key) && p?["at"].Num() is double at && p["count"].Num() is double count) played[key] = new Played(at, count);
      }
    }
    var favourites = (data?["favourites"] as JsonArray ?? []).Select(k => k.Str()).Where(ValidKey).OfType<string>().Distinct().ToList();
    return (favourites, played);
  }

  // What's saved is read when its turn comes, so the newest state is always last.
  Task Save() => inTurn.Run(() => Json.WriteFileAsync(file, State()));

  // Restoring a backup: these favourites and plays, and no others.
  public Task Replace(JsonNode? data)
  {
    lock (gate) (favourites, played) = Tidy(data);
    return Save();
  }

  public ActivityState State()
  {
    lock (gate) return new ActivityState([.. favourites], new Dictionary<string, Played>(played));
  }

  public Task SetFavourite(string? key, bool on)
  {
    if (!ValidKey(key)) throw new ProblemException("Not an album or playlist");
    lock (gate)
    {
      favourites.Remove(key!);
      if (on) favourites.Insert(0, key!);
    }
    return Save();
  }

  public Task Play(string? key, double? at = null)
  {
    if (!ValidKey(key)) throw new ProblemException("Not an album or playlist");
    lock (gate)
    {
      var count = played.TryGetValue(key!, out var before) ? before.Count : 0;
      played[key!] = new Played(at ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), count + 1);
    }
    return Save();
  }

  // An album folder was renamed (Edit album): its history and star go with it.
  public async Task MoveAlbum(string fromFolder, string toFolder)
  {
    var from = $"album:{fromFolder}";
    var to = $"album:{toFolder}";
    if (from == to) return;
    var changed = false;
    lock (gate)
    {
      if (played.Remove(from, out var p))
      {
        played[to] = p;
        changed = true;
      }
      var i = favourites.IndexOf(from);
      if (i >= 0)
      {
        favourites[i] = to;
        changed = true;
      }
    }
    if (changed) await Save();
  }

  // A playlist was deleted: forget it.
  public async Task Forget(string key)
  {
    bool had;
    lock (gate) had = favourites.Remove(key) | played.Remove(key);
    if (had) await Save();
  }
}
