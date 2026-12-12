// The storage bin: albums the household wants to keep but not see, shared by every
// device and kept in the data folder (data\storage.json) next to the playlists.
//
//   ['<album folder>', ...]   the last one put in first
//
// Albums are known by their folder, as favourites are. Only this list changes: the
// music stays where it is, and an album keeps its star, plays and collections for
// when it's taken out again.

using System.Text.Json.Nodes;

namespace AudioCentral.Stores;

public sealed class StorageBin
{
  readonly string file;
  readonly OneAtATime inTurn = new();   // saves happen one at a time
  readonly Lock gate = new();
  List<string> albums;

  public StorageBin(string dir)
  {
    Directory.CreateDirectory(dir);
    file = Path.Combine(dir, "storage.json");
    albums = Tidy(Json.ReadFile(file));
  }

  // The list as saved (or from a backup), leaving out anything that isn't an album.
  internal static List<string> Tidy(JsonNode? data) =>
    (data as JsonArray ?? []).Select(f => f.Str()).OfType<string>().Where(IsFolder).Distinct().ToList();

  static bool IsFolder(string folder) =>
    folder.Length is > 0 and <= 600 && !Path.IsPathRooted(folder) && !folder.Split('\\', '/').Contains("..");

  // What's saved is read when its turn comes, so the newest state is always last.
  Task Save() => inTurn.Run(() => Json.WriteFileAsync(file, All()));

  public List<string> All()
  {
    lock (gate) return [.. albums];
  }

  // Puts an album in, or takes it out.
  public async Task Set(JsonNode? folder, bool inIt)
  {
    var clean = folder.Text();
    if (!IsFolder(clean)) throw new ProblemException("Not an album");
    lock (gate)
    {
      if (albums.Contains(clean) == inIt) return;
      if (inIt) albums.Insert(0, clean);
      else albums.Remove(clean);
    }
    await Save();
  }

  // Restoring a backup: these albums, and no others. Returns how many.
  public async Task<int> ReplaceAll(JsonNode? data)
  {
    int count;
    lock (gate)
    {
      albums = Tidy(data);
      count = albums.Count;
    }
    await Save();
    return count;
  }

  // An album folder was renamed (Edit album): it stays in the bin.
  public async Task<bool> MoveAlbum(string fromFolder, string toFolder)
  {
    if (fromFolder == toFolder) return false;
    lock (gate)
    {
      if (!albums.Contains(fromFolder)) return false;
      albums = albums.Select(f => f == fromFolder ? toFolder : f).Distinct().ToList();
    }
    await Save();
    return true;
  }
}
