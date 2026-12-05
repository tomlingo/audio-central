// Collections: the household's own groups of albums ("Sunday morning", "Road trip",
// "Christmas"), shared by every device and kept in the data folder
// (data\collections.json) next to the playlists.
//
//   [{ id, name, albums: ['<album folder>', ...], created, updated }, ...]
//
// Albums are known by their folder, as favourites are; an album can be in any number
// of collections. Playlists group songs; collections group whole albums.

using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AudioCentral.Stores;

public sealed class Collection
{
  public string Id { get; set; } = "";
  public string Name { get; set; } = "";
  public List<string> Albums { get; set; } = [];
  public string? Created { get; set; }
  public string? Updated { get; set; }

  public Collection Copy() => new() { Id = Id, Name = Name, Albums = [.. Albums], Created = Created, Updated = Updated };
}

public sealed partial class Collections
{
  const int NameMax = 60;

  [GeneratedRegex("^[0-9a-f]{12}$")]
  private static partial Regex IdPattern();

  readonly string file;
  readonly OneAtATime inTurn = new();   // saves happen one at a time
  readonly Lock gate = new();
  List<Collection> list;

  public Collections(string dir)
  {
    Directory.CreateDirectory(dir);
    file = Path.Combine(dir, "collections.json");
    list = Tidy(Json.ReadFile(file));
  }

  // Collections as saved (or from a backup), leaving out anything that isn't one.
  internal static List<Collection> Tidy(JsonNode? data) =>
    (data as JsonArray ?? [])
      .OfType<JsonObject>()
      .Where(c => IdPattern().IsMatch(c["id"].Str() ?? "") && c["name"].Str() is not null)
      .Select(c => new Collection
      {
        Id = c["id"].Str()!,
        Name = c["name"].Str()!,
        Albums = (c["albums"] as JsonArray ?? []).Select(f => f.Str()).OfType<string>().Distinct().ToList(),
        Created = c["created"].Str(),
        Updated = c["updated"].Str(),
      })
      .ToList();

  static string CleanName(JsonNode? name)
  {
    var clean = Regex.Replace(name.Text(), @"\s+", " ").Trim();
    if (clean.Length > NameMax) clean = clean[..NameMax].Trim();
    if (clean.Length == 0) throw new ProblemException("Give the collection a name");
    return clean;
  }

  static string CleanFolder(JsonNode? folder)
  {
    var clean = folder.Text();
    if (clean.Length == 0 || clean.Length > 600 || Path.IsPathRooted(clean) || clean.Split('\\', '/').Contains(".."))
    {
      throw new ProblemException("Not an album");
    }
    return clean;
  }

  // What's saved is read when its turn comes, so the newest state is always last.
  Task Save() => inTurn.Run(() =>
  {
    List<Collection> snapshot;
    lock (gate) snapshot = list.Select(c => c.Copy()).ToList();
    return Json.WriteFileAsync(file, snapshot);
  });

  // Restoring a backup: these collections, and no others. Returns how many.
  public async Task<int> ReplaceAll(JsonNode? data)
  {
    int count;
    lock (gate)
    {
      list = Tidy(data);
      count = list.Count;
    }
    await Save();
    return count;
  }

  // Sorted by name, for showing.
  public List<Collection> All()
  {
    lock (gate) return list.Select(c => c.Copy()).OrderBy(c => c.Name, Names.ForPeople).ToList();
  }

  Collection Get(string id) =>
    list.Find(c => c.Id == id) ?? throw new ProblemException("That collection no longer exists", 404);

  public async Task<Collection> Create(JsonNode? name, JsonNode? albums)
  {
    var clean = CleanName(name);
    var folders = (albums as JsonArray ?? []).Select(CleanFolder).Distinct().ToList();
    Collection collection;
    lock (gate)
    {
      var same = list.Find(c => c.Name.Equals(clean, StringComparison.OrdinalIgnoreCase));
      if (same is not null) throw new ProblemException($"There's already a collection called {same.Name}");
      var now = Json.IsoNow();
      collection = new Collection { Id = Names.NewId(), Name = clean, Albums = folders, Created = now, Updated = now };
      list.Add(collection);
      collection = collection.Copy();
    }
    await Save();
    return collection;
  }

  public async Task Rename(string id, JsonNode? name)
  {
    lock (gate)
    {
      var collection = Get(id);
      var clean = CleanName(name);
      var same = list.Find(c => c != collection && c.Name.Equals(clean, StringComparison.OrdinalIgnoreCase));
      if (same is not null) throw new ProblemException($"There's already a collection called {same.Name}");
      collection.Name = clean;
      collection.Updated = Json.IsoNow();
    }
    await Save();
  }

  // Puts an album in a collection, or takes it out.
  public async Task SetAlbum(string id, JsonNode? folder, bool inIt)
  {
    lock (gate)
    {
      var collection = Get(id);
      var clean = CleanFolder(folder);
      if (collection.Albums.Contains(clean) == inIt) return;
      if (inIt) collection.Albums.Add(clean);
      else collection.Albums.Remove(clean);
      collection.Updated = Json.IsoNow();
    }
    await Save();
  }

  public async Task Remove(string id)
  {
    lock (gate)
    {
      Get(id);
      list = list.Where(c => c.Id != id).ToList();
    }
    await Save();
  }

  // An album folder was renamed (Edit album): it stays in its collections.
  public async Task<bool> MoveAlbum(string fromFolder, string toFolder)
  {
    if (fromFolder == toFolder) return false;
    var changed = false;
    lock (gate)
    {
      foreach (var c in list.Where(c => c.Albums.Contains(fromFolder)))
      {
        c.Albums = c.Albums.Select(f => f == fromFolder ? toFolder : f).Distinct().ToList();
        changed = true;
      }
    }
    if (changed) await Save();
    return changed;
  }
}
