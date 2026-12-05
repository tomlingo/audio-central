// Playlists, one JSON file each in a folder:
//   { id, name, created, updated, tracks: [{ path, title, artist, album }] }

using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace AudioCentral.Stores;

public sealed class PlaylistTrack
{
  public string Path { get; set; } = "";
  public string Title { get; set; } = "";
  public string Artist { get; set; } = "";
  public string Album { get; set; } = "";
}

public sealed class Playlist
{
  public string Id { get; set; } = "";
  public string Name { get; set; } = "";
  public string? Created { get; set; }
  public string? Updated { get; set; }
  public List<PlaylistTrack> Tracks { get; set; } = [];
}

public sealed partial class Playlists
{
  const int MaxName = 80;

  [GeneratedRegex("^[0-9a-f]{12}$")]
  private static partial Regex IdPattern();

  [GeneratedRegex(@"^[0-9a-f]{12}\.json$")]
  private static partial Regex FilePattern();

  public string Dir { get; }
  // Changes run one at a time, so two edits can't overwrite each other.
  readonly OneAtATime change = new();

  public Playlists(string dir)
  {
    Dir = System.IO.Path.GetFullPath(dir);
    Directory.CreateDirectory(Dir);
  }

  static string CleanName(JsonNode? name)
  {
    var text = Regex.Replace(name.Text().Trim(), @"\s+", " ");
    if (text.Length > MaxName) text = text[..MaxName];
    if (text.Length == 0) throw new ProblemException("A playlist needs a name");
    return text;
  }

  // One song in a playlist. The path (relative to the music folder) is what plays;
  // title, artist and album are kept so a song that has gone missing can still be shown.
  internal static PlaylistTrack? CleanTrack(JsonNode? t)
  {
    var p = t?["path"].Text().Trim() ?? "";
    if (p.Length == 0 || System.IO.Path.IsPathRooted(p) || p.Split('\\', '/').Contains("..")) return null;
    static string Short(JsonNode? v) { var s = v.Text(); return s.Length > 200 ? s[..200] : s; }
    return new PlaylistTrack { Path = p, Title = Short(t!["title"]), Artist = Short(t["artist"]), Album = Short(t["album"]) };
  }

  static List<PlaylistTrack> CleanTracks(JsonNode? tracks) =>
    (tracks as JsonArray ?? []).Select(CleanTrack).OfType<PlaylistTrack>().ToList();

  string FileOf(string? id)
  {
    if (!IdPattern().IsMatch(id ?? "")) throw new ProblemException("No such playlist", 404);
    return System.IO.Path.Combine(Dir, $"{id}.json");
  }

  async Task<Playlist> Read(string id)
  {
    var file = FileOf(id);
    if (!File.Exists(file)) throw new ProblemException("No such playlist", 404);
    return System.Text.Json.JsonSerializer.Deserialize<Playlist>(await File.ReadAllTextAsync(file), Json.Options)
      ?? throw new ProblemException("No such playlist", 404);
  }

  async Task<Playlist> Write(Playlist playlist)
  {
    await Json.WriteFileAsync(FileOf(playlist.Id), playlist);
    return playlist;
  }

  // Every playlist, alphabetically. Unreadable files are skipped.
  public async Task<List<Playlist>> List()
  {
    var lists = new List<Playlist>();
    foreach (var file in Directory.EnumerateFiles(Dir).Where(f => FilePattern().IsMatch(System.IO.Path.GetFileName(f))))
    {
      try
      {
        var p = System.Text.Json.JsonSerializer.Deserialize<Playlist>(await File.ReadAllTextAsync(file), Json.Options);
        if (p is not null && p.Name is not null) lists.Add(p);
      }
      catch
      {
        // Skip a damaged file rather than hiding every playlist.
      }
    }
    return lists.OrderBy(p => p.Name, Names.ForPeople).ToList();
  }

  public Task<Playlist> Create(JsonNode? name, JsonNode? tracks) => change.Run(() =>
  {
    var now = Json.IsoNow();
    return Write(new Playlist { Id = Names.NewId(), Name = CleanName(name), Created = now, Updated = now, Tracks = CleanTracks(tracks) });
  });

  // Rename, and/or replace the song list (used to remove or reorder songs).
  public Task<Playlist> Update(string id, JsonObject body) => change.Run(async () =>
  {
    var playlist = await Read(id);
    if (body.ContainsKey("name")) playlist.Name = CleanName(body["name"]);
    if (body["tracks"] is JsonArray tracks) playlist.Tracks = CleanTracks(tracks);
    playlist.Updated = Json.IsoNow();
    return await Write(playlist);
  });

  // Add songs to the end. Songs already in the playlist are not added twice.
  public Task<object> AddTracks(string id, JsonNode? tracks) => change.Run<object>(async () =>
  {
    var playlist = await Read(id);
    var have = playlist.Tracks.Select(t => t.Path).ToHashSet();
    var added = new List<string>();
    foreach (var track in CleanTracks(tracks))
    {
      if (!have.Add(track.Path)) continue;
      playlist.Tracks.Add(track);
      added.Add(track.Path);
    }
    playlist.Updated = Json.IsoNow();
    await Write(playlist);
    return new { playlist, added = added.Count, addedPaths = added };
  });

  // Songs that moved (an album renamed in Edit album): old path -> new details.
  // Returns how many playlists changed.
  public Task<int> RenamePaths(IReadOnlyDictionary<string, PlaylistTrack> moves) => change.Run(async () =>
  {
    var changed = 0;
    foreach (var playlist in await List())
    {
      var touched = false;
      foreach (var track in playlist.Tracks)
      {
        if (!moves.TryGetValue(track.Path, out var to)) continue;
        track.Path = to.Path;
        track.Title = to.Title;
        track.Artist = to.Artist;
        track.Album = to.Album;
        touched = true;
      }
      if (!touched) continue;
      playlist.Updated = Json.IsoNow();
      await Write(playlist);
      changed++;
    }
    return changed;
  });

  public Task Remove(string id) => change.Run(() =>
  {
    var file = FileOf(id);
    if (!File.Exists(file)) throw new ProblemException("No such playlist", 404);
    File.Delete(file);
    return Task.CompletedTask;
  });

  // Restoring a backup: these playlists, and no others. Each keeps its id and dates;
  // one without a usable id gets a new one, and one without a name is skipped.
  // Returns how many there are now.
  public Task<int> ReplaceAll(JsonNode? lists) => change.Run(async () =>
  {
    var keep = new HashSet<string>();
    foreach (var p in lists as JsonArray ?? [])
    {
      string name;
      try
      {
        name = CleanName(p?["name"]);
      }
      catch (ProblemException)
      {
        continue;
      }
      var givenId = p!["id"].Str();
      var id = givenId is not null && IdPattern().IsMatch(givenId) && !keep.Contains(givenId) ? givenId : Names.NewId();
      var now = Json.IsoNow();
      await Write(new Playlist
      {
        Id = id,
        Name = name,
        Created = p["created"].Str() ?? now,
        Updated = p["updated"].Str() ?? now,
        Tracks = CleanTracks(p["tracks"]),
      });
      keep.Add(id);
    }
    foreach (var file in Directory.EnumerateFiles(Dir).ToList())
    {
      var fileName = System.IO.Path.GetFileName(file);
      if (FilePattern().IsMatch(fileName) && !keep.Contains(fileName[..12])) File.Delete(file);
    }
    return keep.Count;
  });
}
