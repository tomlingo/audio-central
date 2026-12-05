// Album covers. Finds a cover for an album:
//   1. an image file in the album folder (or its Disc folders)
//   2. artwork embedded in the album's music files
//   3. MusicBrainz and the Cover Art Archive; the image is saved as cover.jpg in the
//      album folder
// and sets one chosen in "Change cover", never losing an image that Audio Central
// didn't put there itself.

using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AudioCentral;

// What was decided about an album's cover, kept in cache\art-lookups.json (the same
// file and shape the Node server used):
//   { notFound: time }                              nothing found online yet
//   { managed: 'cover.jpg', source, id, version }   a cover Audio Central saved
//   { none: true, version }                         "No cover" was chosen
public sealed record CoverRecord
{
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public double? NotFound { get; init; }
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string? Managed { get; init; }
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string? Source { get; init; }
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public string? Id { get; init; }
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public bool? None { get; init; }
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public double? Version { get; init; }
}

// A cover to send: a file, or image data (embedded in a song).
public sealed record Cover(string? File, byte[]? Data, string? Type);

// A cover to choose from in "Change cover".
public sealed record CoverCandidate(string Id, string Title, string Artist, int? Year, string Type, string Thumb);

// A choice from "Change cover": a MusicBrainz release group, an image, or none.
public sealed record CoverChoice(string? Id, byte[]? Data, string? Type, bool None);

public static partial class CoverMatching
{
  [GeneratedRegex(@"[^\p{L}\p{N}]+")]
  private static partial Regex NotLettersOrDigits();

  [GeneratedRegex(@"\s*[(\[](\d{4}|[^)\]]*\b(deluxe|remaster(ed)?|expanded|bonus|anniversary|edition|version|mp3|flac|alac|aac|ogg|opus|wav|\d+\s*kbps|\d+\s*-?\s*bit)\b)[^)\]]*[)\]]", RegexOptions.IgnoreCase)]
  private static partial Regex EditionNote();

  // Names are compared loosely (case, accents, punctuation, "&"/"and", a leading
  // "The"), but they must match: a wrong cover is worse than none.
  public static string NormalizeName(string? text)
  {
    var decomposed = (text ?? "").Normalize(NormalizationForm.FormKD);
    var plain = new StringBuilder();
    foreach (var c in decomposed)
    {
      if (c is >= '̀' and <= 'ͯ') continue;
      plain.Append(c);
    }
    var name = NotLettersOrDigits().Replace(plain.ToString().ToLowerInvariant().Replace("&", " and "), " ").Trim();
    return name.StartsWith("the ") ? name[4..] : name;
  }

  // The album title without edition notes: "Vol 4 (Deluxe Edition)" -> "Vol 4".
  public static string CleanAlbumTitle(string? album)
  {
    var cleaned = EditionNote().Replace(album ?? "", "").Trim();
    return cleaned.Length > 0 ? cleaned : album ?? "";
  }

  public static string CreditName(JsonNode? group) =>
    string.Concat((group?["artist-credit"] as JsonArray ?? []).Select(c =>
      (c?["name"].Str() ?? c?["artist"]?["name"].Str() ?? "") + (c?["joinphrase"].Str() ?? "")));

  public static int? FirstYear(JsonNode? group)
  {
    var date = group?["first-release-date"].Str() ?? "";
    return date.Length >= 4 && int.TryParse(date[..4], out var year) && year > 0 ? year : null;
  }

  // The MusicBrainz release groups that are surely this album, best first: title and
  // artist must match; albums come before EPs and singles, studio releases before
  // compilations and live ones, and then the closest year.
  public static List<JsonNode> MatchingReleaseGroups(IEnumerable<JsonNode> groups, string artist, string album, int? year)
  {
    var title = NormalizeName(CleanAlbumTitle(album));
    var who = NormalizeName(artist);
    double TypeRank(JsonNode g) =>
      (g["primary-type"].Str() switch { "Album" => 0, "EP" => 1, _ => 2 }) + ((g["secondary-types"] as JsonArray)?.Count > 0 ? 0.5 : 0);
    int YearGap(JsonNode g) => year is int y && FirstYear(g) is int first ? Math.Abs(y - first) : 100;
    return groups
      .Where(g => NormalizeName(CleanAlbumTitle(g["title"].Str())) == title && NormalizeName(CreditName(g)) == who)
      .OrderBy(TypeRank)
      .ThenBy(YearGap)
      .ToList();
  }

  // A Lucene search term from free text (MusicBrainz' search syntax).
  public static string SearchTerms(string? text) => Regex.Replace(text ?? "", @"[+\-&|!(){}\[\]^""~*?:\\/]", " ").Trim();
}

public sealed partial class CoverArt
{
  static readonly Dictionary<string, string> ImageTypes = new(StringComparer.OrdinalIgnoreCase)
  {
    [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".png"] = "image/png", [".webp"] = "image/webp", [".gif"] = "image/gif",
  };
  static readonly Dictionary<string, string> Extensions = new()
  {
    ["image/jpeg"] = ".jpg", ["image/png"] = ".png", ["image/webp"] = ".webp",
  };

  // Better names first. Anything else that's an image comes after, largest first.
  static readonly Regex[] PreferredNames =
  [
    new("^cover\\.", RegexOptions.IgnoreCase), new("^folder\\.", RegexOptions.IgnoreCase),
    new("^front\\.", RegexOptions.IgnoreCase), new("^album\\s*art.*large\\.", RegexOptions.IgnoreCase),
  ];

  [GeneratedRegex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", RegexOptions.IgnoreCase)]
  private static partial Regex Mbid();

  // The cover files Audio Central writes into an album folder (and replaces).
  [GeneratedRegex("^cover\\.(jpe?g|png|webp|gif)$", RegexOptions.IgnoreCase)]
  private static partial Regex CoverFile();

  [GeneratedRegex(@"^(disc|cd)\s*\d+$", RegexOptions.IgnoreCase)]
  private static partial Regex DiscFolder();

  // MusicBrainz asks clients to identify themselves and stay under 1 request a second.
  // An online lookup that hangs is given up, so later ones aren't stuck behind it.
  static readonly TimeSpan LookupTimeout = TimeSpan.FromSeconds(15);
  static readonly TimeSpan LookupGap = TimeSpan.FromMilliseconds(1100);
  static readonly TimeSpan RetryNotFoundAfter = TimeSpan.FromDays(30);

  static readonly HttpClient Http = MakeClient();

  static HttpClient MakeClient()
  {
    var client = new HttpClient { Timeout = Timeout.InfiniteTimeSpan };
    client.DefaultRequestHeaders.UserAgent.ParseAdd(AppVersion.UserAgent);
    return client;
  }

  readonly string lookupsFile;
  // Covers replaced from "Change cover" that Audio Central didn't save itself.
  readonly string backupDir;
  readonly Dictionary<string, CoverRecord> lookups;
  readonly Lock gate = new();
  readonly OneAtATime saves = new();
  readonly Dictionary<string, Task<string?>> pending = new(StringComparer.OrdinalIgnoreCase);
  readonly SemaphoreSlim lookupTurn = new(1, 1);   // spaces out automatic lookups
  readonly SemaphoreSlim searchTurn = new(1, 1);   // spaces out MusicBrainz searches
  DateTime lastSearch = DateTime.MinValue;
  string root;

  public CoverArt(string musicDir, string cacheDir)
  {
    root = Path.GetFullPath(musicDir).TrimEnd('\\');
    lookupsFile = Path.Combine(Path.GetFullPath(cacheDir), "art-lookups.json");
    backupDir = Path.Combine(Path.GetFullPath(cacheDir), "replaced-covers");
    lookups = new Dictionary<string, CoverRecord>(
      Json.ReadFile<Dictionary<string, CoverRecord>>(lookupsFile) ?? [], StringComparer.OrdinalIgnoreCase);
  }

  public string Root
  {
    get => root;
    set => root = Path.GetFullPath(value).TrimEnd('\\');
  }

  public static string ImageType(string file) => ImageTypes.GetValueOrDefault(Path.GetExtension(file), "application/octet-stream");

  static double Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

  CoverRecord? Record(string dir)
  {
    lock (gate) return lookups.GetValueOrDefault(dir);
  }

  void SetRecord(string dir, CoverRecord? record)
  {
    lock (gate)
    {
      if (record is null) lookups.Remove(dir);
      else lookups[dir] = record;
    }
    _ = saves.Run(() =>
    {
      Dictionary<string, CoverRecord> copy;
      lock (gate) copy = new(lookups);
      return Json.WriteFileAsync(lookupsFile, copy);
    }).ContinueWith(_ => { });
  }

  // Absolute album folder, or null if it's outside (or is) the music folder itself.
  public string? AlbumDir(string? folder)
  {
    if (string.IsNullOrEmpty(folder)) return null;
    var full = Path.GetFullPath(Path.Combine(root, folder));
    return full.StartsWith(root + "\\", StringComparison.OrdinalIgnoreCase) ? full : null;
  }

  internal static string? FindImageFile(string dir)
  {
    var dirs = new List<string> { dir };
    dirs.AddRange(Directory.EnumerateDirectories(dir).Where(d => DiscFolder().IsMatch(Path.GetFileName(d))));
    return dirs
      .SelectMany((d, depth) => new DirectoryInfo(d).EnumerateFiles()
        .Where(f => ImageTypes.ContainsKey(f.Extension))
        .Select(f =>
        {
          var rank = Array.FindIndex(PreferredNames, re => re.IsMatch(f.Name));
          return (f.FullName, Depth: depth > 0 ? 1 : 0, Rank: rank < 0 ? PreferredNames.Length : rank, f.Length);
        }))
      .OrderBy(c => c.Depth).ThenBy(c => c.Rank).ThenByDescending(c => c.Length)
      .Select(c => c.FullName)
      .FirstOrDefault();
  }

  Cover? FindEmbedded(string dir, IEnumerable<string> trackPaths)
  {
    foreach (var rel in trackPaths.Take(3))
    {
      var file = Path.GetFullPath(Path.Combine(root, rel));
      if (!file.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) continue;
      try
      {
        using var f = TagLib.File.Create(file, TagLib.ReadStyle.None);
        var pictures = f.Tag.Pictures;
        var pic = pictures.FirstOrDefault(p => p.Type == TagLib.PictureType.FrontCover) ?? pictures.FirstOrDefault();
        if (pic is not null && pic.Data.Count > 0)
        {
          return new Cover(null, pic.Data.Data, string.IsNullOrEmpty(pic.MimeType) ? "image/jpeg" : pic.MimeType);
        }
      }
      catch
      {
        // Try the next song.
      }
    }
    return null;
  }

  // The album's cover, or null if there's none anywhere.
  public async Task<Cover?> Get(string folder, string artist, string album, IReadOnlyList<string> tracks)
  {
    var dir = AlbumDir(folder);
    if (dir is null || !Directory.Exists(dir)) return null;
    if (Record(dir)?.None == true) return null;

    if (FindImageFile(dir) is string file) return new Cover(file, null, null);
    if (FindEmbedded(dir, tracks) is Cover embedded) return embedded;

    // Keyed by the full folder path, so it stays right if the music folder changes.
    var saved = await LookUpOnline(dir, artist, album, tracks);
    return saved is null ? null : new Cover(saved, null, null);
  }

  // Changes with the cover, so pages and phones fetch the new one.
  public string? Version(string folder) =>
    AlbumDir(folder) is string dir && Record(dir)?.Version is double v ? v.ToString("0", CultureInfo.InvariantCulture) : null;

  // An album folder was renamed: its cover record goes with it.
  public void MoveFolder(string fromFolder, string toFolder)
  {
    var from = AlbumDir(fromFolder);
    var to = AlbumDir(toFolder);
    if (from is null || to is null || from == to || Record(from) is not CoverRecord record) return;
    lock (gate) lookups.Remove(from);
    SetRecord(to, record);
  }

  // What the "Change cover" picker shows as the current choice.
  public object Describe(string folder)
  {
    var record = AlbumDir(folder) is string dir ? Record(dir) : null;
    return new { none = record?.None == true, source = record?.Source, id = record?.Id };
  }

  Task<string?> LookUpOnline(string dir, string artist, string album, IReadOnlyList<string> tracks)
  {
    if (Record(dir)?.NotFound is double miss && Now() - miss < RetryNotFoundAfter.TotalMilliseconds) return Task.FromResult<string?>(null);
    if (string.IsNullOrEmpty(artist) || string.IsNullOrEmpty(album) || artist.StartsWith("unknown", StringComparison.OrdinalIgnoreCase))
    {
      return Task.FromResult<string?>(null);
    }
    lock (pending)
    {
      if (pending.TryGetValue(dir, out var running)) return running;
      var job = Task.Run(async () =>
      {
        // Each lookup waits for the previous one plus a gap, for MusicBrainz' rate limit.
        await lookupTurn.WaitAsync();
        try
        {
          return await FetchAndSave(dir, artist, album, tracks);
        }
        finally
        {
          _ = Task.Delay(LookupGap).ContinueWith(_ => lookupTurn.Release());
          lock (pending) pending.Remove(dir);
        }
      });
      pending[dir] = job;
      return job;
    }
  }

  async Task<string?> FetchAndSave(string dir, string artist, string album, IReadOnlyList<string> tracks)
  {
    try
    {
      var found = await FindOnline(artist, album, AlbumTags(dir, tracks));
      if (found is null)
      {
        SetRecord(dir, new CoverRecord { NotFound = Now() });
        Console.WriteLine($"Cover art: none found online for {artist} - {album}");
        return null;
      }
      var (data, ext) = await Download(found.Value.Url);
      var target = Path.Combine(dir, $"cover{ext}");
      // Never overwrite an image that's already there.
      try
      {
        await using var stream = new FileStream(target, FileMode.CreateNew, FileAccess.Write);
        await stream.WriteAsync(data);
      }
      catch (IOException) when (File.Exists(target))
      {
        return FindImageFile(dir);
      }
      SetRecord(dir, new CoverRecord { Managed = Path.GetFileName(target), Source = "musicbrainz", Id = found.Value.Id, Version = Now() });
      Console.WriteLine($"Cover art: saved {target}");
      return target;
    }
    catch (Exception e)
    {
      // Network trouble: no miss is recorded, so it's tried again next time.
      Console.Error.WriteLine($"Cover art lookup failed for {artist} - {album}: {e.Message}");
      return null;
    }
  }

  // MusicBrainz IDs and the year from the album's first song, if its tags have them
  // (files tagged with MusicBrainz Picard, for example).
  (string? ReleaseGroupId, string? ReleaseId, int? Year) AlbumTags(string dir, IReadOnlyList<string> tracks)
  {
    if (tracks.Count == 0) return default;
    var file = Path.GetFullPath(Path.Combine(root, tracks[0]));
    if (!file.StartsWith(dir + "\\", StringComparison.OrdinalIgnoreCase)) return default;
    try
    {
      using var f = TagLib.File.Create(file, TagLib.ReadStyle.None);
      var t = f.Tag;
      string? Id(string? s) => s is not null && Mbid().IsMatch(s) ? s : null;
      return (Id(t.MusicBrainzReleaseGroupId), Id(t.MusicBrainzReleaseId), t.Year > 0 ? (int)t.Year : null);
    }
    catch
    {
      return default;
    }
  }

  // The album's front cover, or null when there's no sure match. With MusicBrainz IDs
  // in the tags the cover is exact; otherwise the album is searched for and must match
  // by title and artist.
  async Task<(string Id, string Url)?> FindOnline(string artist, string album, (string? ReleaseGroupId, string? ReleaseId, int? Year) tags)
  {
    var exact = new List<(string, string)>();
    if (tags.ReleaseGroupId is string group) exact.Add((group, $"https://coverartarchive.org/release-group/{group}/front-1200"));
    if (tags.ReleaseId is string release) exact.Add((release, $"https://coverartarchive.org/release/{release}/front-1200"));
    foreach (var choice in exact)
    {
      if (await HasImage(choice.Item2)) return choice;
    }

    var query = $"releasegroup:\"{CoverMatching.SearchTerms(CoverMatching.CleanAlbumTitle(album))}\" AND artist:\"{CoverMatching.SearchTerms(artist)}\"";
    foreach (var g in CoverMatching.MatchingReleaseGroups(await SearchReleaseGroups(query, 10), artist, album, tags.Year))
    {
      var id = g["id"].Str();
      if (id is null) continue;
      var url = $"https://coverartarchive.org/release-group/{id}/front-1200";
      if (await HasImage(url)) return (id, url);
    }
    return null;
  }

  // A MusicBrainz search, spaced out from other searches (their rate limit).
  // MusicBrainz answers 503 when it's busy or asked too often: wait and try again.
  async Task<List<JsonNode>> SearchReleaseGroups(string query, int limit)
  {
    var url = $"https://musicbrainz.org/ws/2/release-group/?fmt=json&limit={limit}&query={Uri.EscapeDataString(query)}";
    await searchTurn.WaitAsync();
    try
    {
      for (var attempt = 1; ; attempt++)
      {
        var wait = lastSearch + LookupGap - DateTime.UtcNow;
        if (wait > TimeSpan.Zero) await Task.Delay(wait);
        lastSearch = DateTime.UtcNow;
        using var timeout = new CancellationTokenSource(LookupTimeout);
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Accept.ParseAdd("application/json");
        using var response = await Http.SendAsync(request, timeout.Token);
        if (response.IsSuccessStatusCode)
        {
          var body = JsonNode.Parse(await response.Content.ReadAsStringAsync(timeout.Token));
          return (body?["release-groups"] as JsonArray ?? []).OfType<JsonNode>().ToList();
        }
        if ((int)response.StatusCode != 503 || attempt >= 4) throw new HttpRequestException($"MusicBrainz search failed ({(int)response.StatusCode})");
        await Task.Delay(1500 * attempt);
      }
    }
    finally
    {
      searchTurn.Release();
    }
  }

  static async Task<bool> HasImage(string url)
  {
    try
    {
      using var timeout = new CancellationTokenSource(LookupTimeout);
      using var response = await Http.SendAsync(new HttpRequestMessage(HttpMethod.Head, url), timeout.Token);
      return response.IsSuccessStatusCode;
    }
    catch
    {
      return false;
    }
  }

  static async Task<(byte[] Data, string Ext)> Download(string url)
  {
    using var timeout = new CancellationTokenSource(LookupTimeout * 2);
    using var response = await Http.GetAsync(url, timeout.Token);
    var type = response.Content.Headers.ContentType?.MediaType ?? "";
    if (!response.IsSuccessStatusCode || !type.StartsWith("image/")) throw new HttpRequestException($"image download failed ({(int)response.StatusCode})");
    return (await response.Content.ReadAsByteArrayAsync(timeout.Token), Extensions.GetValueOrDefault(type, ".jpg"));
  }

  // ---- "Change cover" (host only) ----

  // Covers to choose from, for the picker: albums on MusicBrainz that look like this
  // one (a looser search than the automatic one), with a cover.
  public async Task<List<CoverCandidate>> Candidates(string artist, string album)
  {
    var title = CoverMatching.SearchTerms(CoverMatching.CleanAlbumTitle(album));
    var who = CoverMatching.SearchTerms(artist);
    var terms = new List<string>();
    if (title.Length > 0) terms.Add($"releasegroup:({title})");
    if (who.Length > 0) terms.Add($"artist:({who})");
    if (terms.Count == 0) return [];
    var groups = await SearchReleaseGroups(string.Join(" AND ", terms), 12);
    var withArt = await Task.WhenAll(groups.Select(async g =>
    {
      var id = g["id"].Str();
      if (id is null) return null;
      var thumb = $"https://coverartarchive.org/release-group/{id}/front-250";
      if (!await HasImage(thumb)) return null;
      var types = new[] { g["primary-type"].Str() }
        .Concat((g["secondary-types"] as JsonArray ?? []).Select(t => t.Str()))
        .Where(t => !string.IsNullOrEmpty(t));
      return new CoverCandidate(id, g["title"].Str() ?? "", CoverMatching.CreditName(g), CoverMatching.FirstYear(g), string.Join(", ", types), thumb);
    }));
    return withArt.OfType<CoverCandidate>().ToList();
  }

  // Sets an album's cover. The cover is written to the album folder as cover.jpg (or
  // .png or .webp). A cover Audio Central saved itself is replaced; any other cover.*
  // file is moved to the backup folder first, never deleted.
  public async Task SetCover(string folder, CoverChoice choice)
  {
    var dir = AlbumDir(folder);
    if (dir is null || !Directory.Exists(dir)) throw new ProblemException("No such album", 404);

    if (choice.None)
    {
      ClearCoverFiles(dir, othersToo: false);
      SetRecord(dir, new CoverRecord { None = true, Version = Now() });
      return;
    }
    byte[] data;
    string ext;
    if (choice.Id is not null)
    {
      if (!Mbid().IsMatch(choice.Id)) throw new ProblemException("Not a MusicBrainz ID");
      var url = $"https://coverartarchive.org/release-group/{choice.Id}/front-1200";
      if (!await HasImage(url)) url = $"https://coverartarchive.org/release-group/{choice.Id}/front";
      (data, ext) = await Download(url);
    }
    else
    {
      if (choice.Type is null || !Extensions.TryGetValue(choice.Type, out ext!) || choice.Data is not { Length: > 0 })
      {
        throw new ProblemException("Choose a JPEG, PNG or WebP image");
      }
      data = choice.Data;
    }
    ClearCoverFiles(dir, othersToo: true);
    var name = $"cover{ext}";
    await File.WriteAllBytesAsync(Path.Combine(dir, name), data);
    SetRecord(dir, new CoverRecord { Managed = name, Source = choice.Id is not null ? "musicbrainz" : "file", Id = choice.Id, Version = Now() });
  }

  // Removes the cover Audio Central saved for this album. With othersToo, other
  // cover.* files (so the new one is the one that shows) are moved to the backups.
  void ClearCoverFiles(string dir, bool othersToo)
  {
    var managed = Record(dir)?.Managed;
    foreach (var file in Directory.EnumerateFiles(dir).ToList())
    {
      var name = Path.GetFileName(file);
      if (!CoverFile().IsMatch(name)) continue;
      if (string.Equals(name, managed, StringComparison.OrdinalIgnoreCase))
      {
        File.Delete(file);
      }
      else if (othersToo)
      {
        Directory.CreateDirectory(backupDir);
        var tag = Convert.ToHexStringLower(SHA1.HashData(Encoding.UTF8.GetBytes(dir)))[..10];
        var backup = Path.Combine(backupDir, $"{Path.GetFileName(dir)}-{tag}-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}-{name}");
        File.Move(file, backup);
        Console.WriteLine($"Cover art: moved {file} to {backup}");
      }
    }
  }
}
