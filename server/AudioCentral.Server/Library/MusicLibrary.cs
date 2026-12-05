// Scans the music folder: reads tags, groups songs into albums (a "Disc N" folder
// joins the album above it), and keeps an index in the cache so rescans only read
// changed files.

using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace AudioCentral.Library;

public sealed record Quality(string Codec, bool Lossless, int? Bitrate, int? BitsPerSample, int? SampleRate, bool Vbr);

public sealed record Track
{
  public string Title { get; init; } = "";
  public string Artist { get; init; } = "";
  [JsonPropertyName("track")]
  public int? Track_ { get; init; }
  public int? Disc { get; init; }
  public double? Duration { get; init; }
  public string Path { get; init; } = "";
  public Quality? Quality { get; init; }
  public bool Transcode { get; init; }
  public string Url { get; init; } = "";
  // 'needed', 'converting' or 'cached', for songs that are converted (added for pages).
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
  public string? CacheStatus { get; init; }
}

public sealed record AlbumFormat(string Label, bool Lossless, bool HiRes);

public sealed record Album
{
  public string Artist { get; init; } = "";
  [JsonPropertyName("album")]
  public string Name { get; init; } = "";
  public int? Year { get; init; }
  public string Folder { get; init; } = "";
  public long Added { get; set; }
  public List<Track> Tracks { get; init; } = [];
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
  public List<string>? Genres { get; set; }
  public AlbumFormat? Format { get; set; }
  // The cover's address (added for pages).
  [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
  public string? Art { get; init; }
}

public static partial class MusicFiles
{
  public static readonly HashSet<string> AudioExtensions =
    new([".mp3", ".m4a", ".flac", ".wav", ".ogg", ".opus", ".aac", ".wma"], StringComparer.OrdinalIgnoreCase);

  public static bool IsAudio(string path) => AudioExtensions.Contains(System.IO.Path.GetExtension(path));

  [GeneratedRegex(@"^(disc|cd)\s*\d+$", RegexOptions.IgnoreCase)]
  private static partial Regex DiscFolder();

  [GeneratedRegex(@"^(?:disc|cd)\s*(\d+)$", RegexOptions.IgnoreCase)]
  private static partial Regex DiscNumber();

  [GeneratedRegex(@"^(\d+)[.\-\s]+(.*)$", RegexOptions.Singleline)]
  private static partial Regex NumberedTitle();

  // A path relative to the music folder ("" for the folder itself).
  public static string Relative(string root, string path)
  {
    var rel = System.IO.Path.GetRelativePath(root, path);
    return rel == "." ? "" : rel;
  }

  // The album's folder (relative to the music folder), skipping a "Disc N" level.
  public static string AlbumFolder(string filePath, string root)
  {
    var dir = System.IO.Path.GetDirectoryName(filePath)!;
    if (DiscFolder().IsMatch(System.IO.Path.GetFileName(dir))) dir = System.IO.Path.GetDirectoryName(dir)!;
    return Relative(root, dir);
  }

  // Every audio file under a folder. Subfolders that can't be read (permissions,
  // system folders) are skipped rather than failing the scan.
  public static List<string> FindAudioFiles(string dir)
  {
    var files = new List<string>();
    Collect(dir, files, isTop: true);
    return files;
  }

  static void Collect(string dir, List<string> files, bool isTop)
  {
    IEnumerable<FileSystemInfo> entries;
    try
    {
      entries = new DirectoryInfo(dir).EnumerateFileSystemInfos().ToList();
    }
    catch when (!isTop)
    {
      return;
    }
    foreach (var entry in entries)
    {
      // Links and junctions are left alone, as Node's scan did.
      if (entry.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
      if (entry is DirectoryInfo) Collect(entry.FullName, files, isTop: false);
      else if (IsAudio(entry.Name)) files.Add(entry.FullName);
    }
  }

  public sealed record Guess(string Artist, string Album, string Title, int? Track, int? Disc);

  // Fallback info from folder and file names when tags are missing.
  // Handles "Artist - Album (2009) [MP3]/Disc 1/01. Title.mp3" and
  // "Artist/Album/01 Title.mp3" style layouts.
  public static Guess GuessFromPath(string filePath, string root)
  {
    var parts = System.IO.Path.GetRelativePath(root, filePath).Split(System.IO.Path.DirectorySeparatorChar).ToList();
    var fileName = parts[^1];
    parts.RemoveAt(parts.Count - 1);
    int? disc = null;
    if (parts.Count > 0 && DiscNumber().Match(parts[^1]) is { Success: true } discMatch)
    {
      disc = int.TryParse(discMatch.Groups[1].Value, out var d) ? d : null;
      parts.RemoveAt(parts.Count - 1);
    }

    var artist = "Unknown Artist";
    var album = parts.Count > 0 && parts[^1].Length > 0 ? parts[^1] : "Unknown Album";
    if (album.Contains(" - "))
    {
      var split = album.Split(" - ");
      (artist, album) = (split[0], split[1]);
    }
    else if (parts.Count >= 2)
    {
      artist = parts[^2];
    }
    album = Regex.Replace(album, @"\s*\[[^\]]*\]\s*$", "");
    album = Regex.Replace(album, @"\s*\(\d{4}\)\s*$", "").Trim();

    var title = System.IO.Path.GetFileNameWithoutExtension(fileName).Split(" - ")[^1];   // drop "Artist - Album - "
    int? track = null;
    if (NumberedTitle().Match(title) is { Success: true } m)
    {
      track = int.TryParse(m.Groups[1].Value, out var t) ? t : null;
      title = m.Groups[2].Value;
    }
    return new Guess(artist, album, title.Trim(), track, disc);
  }

  // One label for the album, e.g. "MP3 · 320 kbps", "AAC · 256 kbps" or
  // "FLAC · 16-bit / 44.1 kHz". Albums mixing formats list each.
  public static AlbumFormat? DescribeAlbumFormat(IEnumerable<Track> tracks)
  {
    var groups = tracks.Select(t => t.Quality).OfType<Quality>().GroupBy(q => q.Codec).ToList();
    if (groups.Count == 0) return null;

    var parts = new List<string>();
    var lossless = true;
    var hiRes = false;
    foreach (var group in groups)
    {
      var qs = group.ToList();
      if (qs[0].Lossless)
      {
        // Lossless bitrates vary with the music; bit depth and sample rate are what matter.
        var specs = qs.Select(q =>
        {
          var bits = q.BitsPerSample is int b ? $"{b}-bit" : "";
          var rate = q.SampleRate is int r && r > 0
            ? $"{Math.Round(r / 1000.0, 1, MidpointRounding.AwayFromZero).ToString("0.#", CultureInfo.InvariantCulture)} kHz"
            : "";
          return string.Join(" / ", new[] { bits, rate }.Where(s => s.Length > 0));
        }).Distinct().Where(s => s.Length > 0).ToList();
        hiRes |= qs.Any(q => (q.BitsPerSample ?? 16) > 16 || (q.SampleRate ?? 44100) > 48000);
        parts.Add(string.Join(" · ", new[] { group.Key, string.Join(", ", specs) }.Where(s => s.Length > 0)));
      }
      else
      {
        lossless = false;
        var rates = qs.Select(q => q.Bitrate).OfType<int>().Where(r => r > 0).ToList();
        var rate = "";
        if (rates.Count > 0)
        {
          var min = rates.Min();
          var max = rates.Max();
          var avg = (int)Math.Floor(rates.Average() + 0.5);
          rate = max - min <= 8 ? $"{avg} kbps" : $"{min}–{max} kbps";
        }
        var vbr = qs.Any(q => q.Vbr) ? " VBR" : "";
        parts.Add(string.Join(" · ", new[] { group.Key, rate + vbr }.Where(s => s.Length > 0)));
      }
    }
    return new AlbumFormat(string.Join(" + ", parts), lossless, hiRes);
  }

  // The address a page plays a song from: converted songs go through /stream.
  public static string UrlFor(string relPath, bool transcode) =>
    (transcode ? "/stream/" : "/music/") + string.Join('/', relPath.Split(System.IO.Path.DirectorySeparatorChar).Select(Uri.EscapeDataString));
}

// What the index remembers about one file between runs.
public sealed record IndexEntry(long Size, long Modified, long Added, SongInfo? Info);

// The library, kept in memory so pages load it instantly. Each song's tags are
// remembered (and saved to a file between runs), so a rescan only reads songs that
// were added or changed. Several requests for a scan at once share one scan.
public sealed class MusicLibrary
{
  // Version 2 keeps ID3 version 2.3 values with "/" in them whole.
  const int IndexVersion = 2;

  readonly string file;
  readonly ConcurrentDictionary<string, IndexEntry> index = new(StringComparer.OrdinalIgnoreCase);
  readonly Lock gate = new();
  List<Album>? albums;
  Task<List<Album>>? scanning;
  bool again;
  string root;

  sealed record SavedIndex(int Version, Dictionary<string, IndexEntry> Files);

  public Task Saved { get; private set; } = Task.CompletedTask;

  public MusicLibrary(string root, string file)
  {
    this.root = System.IO.Path.GetFullPath(root);
    this.file = file;
    // No saved index yet (or it's unreadable): the first scan reads everything.
    if (Json.ReadFile<SavedIndex>(file) is { Version: IndexVersion } saved)
    {
      foreach (var (path, entry) in saved.Files) index[path] = entry;
    }
  }

  public string Root
  {
    get { lock (gate) return root; }
  }

  public void SetRoot(string newRoot)
  {
    lock (gate)
    {
      root = System.IO.Path.GetFullPath(newRoot);
      albums = null;
    }
  }

  // The albums, scanning first if there's no up-to-date list yet.
  public Task<List<Album>> Get()
  {
    lock (gate) return albums is not null ? Task.FromResult(albums) : RescanLocked();
  }

  // The album in a folder (the last one, if a folder holds several), from the
  // latest scan.
  public async Task<Album?> ByFolder(string folder)
  {
    var current = await Get();
    lock (gate)
    {
      if (!ReferenceEquals(byFolderOf, current))
      {
        byFolder = [];
        foreach (var album in current) byFolder[album.Folder] = album;
        byFolderOf = current;
      }
      return byFolder!.GetValueOrDefault(folder);
    }
  }

  Dictionary<string, Album>? byFolder;
  List<Album>? byFolderOf;

  // Scan again, and say whether anything changed.
  public async Task<(List<Album> Albums, bool Changed)> Refresh()
  {
    List<Album>? before;
    lock (gate) before = albums;
    var beforeJson = before is null ? null : JsonSerializer.Serialize(before, Json.Options);
    var after = await Rescan();
    return (after, beforeJson != JsonSerializer.Serialize(after, Json.Options));
  }

  public Task<List<Album>> Rescan()
  {
    lock (gate) return RescanLocked();
  }

  Task<List<Album>> RescanLocked()
  {
    if (scanning is not null)
    {
      again = true;   // something changed during this scan: scan once more after
      return scanning;
    }
    scanning = Task.Run(async () =>
    {
      try
      {
        List<Album> result;
        while (true)
        {
          string scanRoot;
          lock (gate)
          {
            again = false;
            scanRoot = root;
          }
          result = Scan(scanRoot, index);
          lock (gate)
          {
            if (again) continue;
            albums = result;
            break;
          }
        }
        // Saved in the background; Saved lets anyone who needs to wait for it.
        Saved = Save().ContinueWith(t =>
        {
          if (t.Exception is not null) Console.Error.WriteLine($"Couldn't save the library index: {t.Exception.InnerException?.Message}");
        });
        return result;
      }
      finally
      {
        lock (gate) scanning = null;
      }
    });
    return scanning;
  }

  // Songs that were renamed (Edit album) keep what's known about them, including
  // when they were added.
  public void MovePaths(IEnumerable<(string From, string To)> moves)
  {
    foreach (var (from, to) in moves)
    {
      if (index.TryRemove(from, out var entry)) index[to] = entry;
    }
  }

  Task Save() => Json.WriteFileAsync(file, new SavedIndex(IndexVersion, new Dictionary<string, IndexEntry>(index)), indent: false);

  // Milliseconds since 1970, rounded as Node rounded them (the Node server's "added"
  // dates and these agree).
  static long UnixMs(DateTime utc) => (long)Math.Floor((utc.Ticks - DateTime.UnixEpoch.Ticks) / 10_000.0 + 0.5);

  // Reads every song's tags, except songs whose size and modified time match what the
  // index remembers. The index is updated, and songs that are gone are dropped from it.
  internal static List<Album> Scan(string root, ConcurrentDictionary<string, IndexEntry> index)
  {
    var files = MusicFiles.FindAudioFiles(root);

    // Read the tags of new and changed songs, several at a time.
    var entries = new IndexEntry?[files.Count];
    Parallel.For(0, files.Count, new ParallelOptions { MaxDegreeOfParallelism = Math.Min(8, Environment.ProcessorCount) }, i =>
    {
      var info = new FileInfo(files[i]);
      if (!info.Exists) return;   // vanished while scanning
      var size = info.Length;
      var modified = info.LastWriteTimeUtc.Ticks;
      index.TryGetValue(files[i], out var cached);
      // When the song first appeared in the library ("Recently added"). Kept when
      // its tags change (which rewrites the file, giving it new dates).
      var added = cached?.Added ?? UnixMs(info.CreationTimeUtc > DateTime.UnixEpoch ? info.CreationTimeUtc : info.LastWriteTimeUtc);
      if (cached is not null && cached.Size == size && cached.Modified == modified)
      {
        entries[i] = cached;
        return;
      }
      SongInfo? song;
      try
      {
        song = SongInfo.Read(files[i]);
      }
      catch
      {
        song = null;   // unreadable tags: rely on the path guess
      }
      entries[i] = new IndexEntry(size, modified, added, song);
      index[files[i]] = entries[i]!;
    });

    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    var byKey = new Dictionary<string, Album>();
    var order = new List<Album>();
    for (var i = 0; i < files.Count; i++)
    {
      var entry = entries[i];
      if (entry is null) continue;
      var filePath = files[i];
      seen.Add(filePath);
      var guess = MusicFiles.GuessFromPath(filePath, root);
      var tags = entry.Info;

      var artist = tags?.AlbumArtist ?? tags?.Artist ?? guess.Artist;
      var albumName = tags?.Album ?? guess.Album;
      var key = $"{artist}\u0000{albumName}".ToLowerInvariant();
      if (!byKey.TryGetValue(key, out var album))
      {
        album = new Album { Artist = artist, Name = albumName, Year = tags?.Year, Folder = MusicFiles.AlbumFolder(filePath, root), Added = entry.Added };
        byKey[key] = album;
        order.Add(album);
      }
      // An album was added when its first song was.
      album.Added = Math.Min(album.Added, entry.Added);
      // Genres from any of the album's songs; "Pop, Rock" counts as two.
      foreach (var genre in (tags?.Genres ?? []).SelectMany(g => g.Split(',', ';')))
      {
        var name = genre.Trim();
        if (name.Length == 0) continue;
        album.Genres ??= [];
        if (!album.Genres.Any(g => g.Equals(name, StringComparison.OrdinalIgnoreCase))) album.Genres.Add(name);
      }
      var relPath = MusicFiles.Relative(root, filePath);
      var transcode = tags?.NeedsTranscode ?? false;
      album.Tracks.Add(new Track
      {
        Title = tags?.Title ?? guess.Title,
        Artist = tags?.Artist ?? artist,
        Track_ = tags?.Track ?? guess.Track,
        Disc = tags?.Disc ?? guess.Disc,
        Duration = tags?.Duration,
        Path = relPath,
        Quality = tags is null ? null : new Quality(tags.Codec, tags.Lossless, tags.Bitrate, tags.BitsPerSample, tags.SampleRate, tags.Vbr),
        Transcode = transcode,
        Url = MusicFiles.UrlFor(relPath, transcode),
      });
    }

    var prefix = root.EndsWith('\\') ? root : root + "\\";
    foreach (var path in index.Keys)
    {
      if (!seen.Contains(path) && path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) index.TryRemove(path, out _);
    }

    foreach (var album in order)
    {
      album.Format = MusicFiles.DescribeAlbumFormat(album.Tracks);
      album.Tracks.Sort((x, y) =>
        (x.Disc ?? 0).CompareTo(y.Disc ?? 0) is var byDisc && byDisc != 0 ? byDisc
        : (x.Track_ ?? 0).CompareTo(y.Track_ ?? 0) is var byTrack && byTrack != 0 ? byTrack
        : Names.Locale.Compare(x.Path, y.Path));
    }
    return order
      .OrderBy(a => a.Artist, Names.Locale)
      .ThenBy(a => a.Name, Names.Locale)
      .ToList();
  }
}
