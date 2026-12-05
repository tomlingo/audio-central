// Folder and file names for albums and songs, used when ripping CDs and when an
// edited album is renamed: "Artist - Album (Year)\01 Title.flac", with "1-01 Title"
// on albums with several discs.
//
// Renaming moves an album's songs in two steps (to temporary names, then to the new
// ones), so swapping two songs' names works, and checks for clashes first, so nothing
// is overwritten. If a step fails, the steps already done are undone.
//
// Paths in plans are relative to the music folder and use "/", as the web app's do.

using System.Text.RegularExpressions;

namespace AudioCentral.Library;

public sealed record SongToName(string Path, string Title, int? Track, int? Disc);
public sealed record PlannedFile(string From, string To);
public sealed record NamePlan(string From, string Folder, List<PlannedFile> Files);
public sealed record RenameResult(string Folder, List<PlannedFile> Moved, string? FolderError);

public static partial class AlbumNames
{
  [GeneratedRegex("^(con|prn|aux|nul|com\\d|lpt\\d)$", RegexOptions.IgnoreCase)]
  private static partial Regex Reserved();

  [GeneratedRegex(@"^(disc|cd)\s*\d+$", RegexOptions.IgnoreCase)]
  private static partial Regex DiscFolder();

  [GeneratedRegex(@"^(\d+-)?\d{2,3} .+\.[^.]+$")]
  private static partial Regex NumberedSong();

  // A name that's safe for a file or folder on Windows.
  public static string SafeName(string? name)
  {
    var safe = Regex.Replace(name ?? "", "[<>:\"/\\\\|?*\\u0000-\\u001f]", "_");
    safe = Regex.Replace(safe, @"\s+", " ").Trim();
    if (safe.Length > 150) safe = safe[..150];
    safe = Regex.Replace(safe, "[. ]+$", "");
    if (Reserved().IsMatch(safe)) safe += "_";
    return safe.Length > 0 ? safe : "Untitled";
  }

  public static string AlbumFolderName(string albumArtist, string album, int? year) =>
    SafeName($"{albumArtist} - {album}{(year is int y ? $" ({y})" : "")}");

  public static string SongFileName(string title, int? track, int? disc, string ext, int width = 2, bool discPrefix = false)
  {
    var number = track is int t && t > 0 ? t.ToString().PadLeft(width, '0') : "";
    var prefix = number.Length > 0 && discPrefix && disc is int d && d > 0 ? $"{d}-" : "";
    return $"{(number.Length > 0 ? $"{prefix}{number} " : "")}{SafeName(title)}{ext.ToLowerInvariant()}";
  }

  static string Base(string p) => p[(p.LastIndexOf('/') + 1)..];
  static string Dir(string p) => p.LastIndexOf('/') is var i && i >= 0 ? p[..i] : ".";
  static string Ext(string p) => Base(p).LastIndexOf('.') is var i && i > 0 ? Base(p)[i..] : "";

  // Whether an album already uses these names (so renaming it to match is expected):
  // "Artist - Album" folder and numbered songs, as ripped CDs are.
  public static bool FollowsNaming(string folder, IEnumerable<string> songPaths) =>
    Base(folder).Contains(" - ") && songPaths.All(p => NumberedSong().IsMatch(Base(p)));

  // The new names for an album. folder is the album folder now. Songs stay in their
  // Disc subfolders, if the album has them. keepFolder renames only the songs (the
  // folder holds other albums too, or the songs are directly in the music folder).
  public static NamePlan Plan(string folder, string albumArtist, string album, int? year, IReadOnlyList<SongToName> tracks, bool keepFolder = false)
  {
    var parent = Dir(folder);
    var target = keepFolder || folder == "."
      ? folder
      : $"{(parent == "." ? "" : parent + "/")}{AlbumFolderName(albumArtist, album, year)}";
    var perDisc = tracks.GroupBy(t => t.Disc ?? 1).ToDictionary(g => g.Key, g => g.Count());
    var width = perDisc.Values.DefaultIfEmpty(0).Max() >= 100 ? 3 : 2;
    var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    var files = new List<PlannedFile>();
    foreach (var t in tracks)
    {
      var inside = folder == "." ? t.Path : t.Path[(folder.Length + 1)..];
      var sub = Dir(inside);
      var inDiscFolder = sub != "." && DiscFolder().IsMatch(Base(sub));
      var name = SongFileName(t.Title, t.Track, t.Disc, Ext(t.Path), width, discPrefix: perDisc.Count > 1 && !inDiscFolder);
      // Two songs can't have the same name.
      var dir = sub == "." ? "" : sub + "/";
      for (var n = 2; used.Contains(dir + name); n++)
      {
        var ext = Ext(name);
        name = $"{Regex.Replace(name[..^ext.Length], @" \(\d+\)$", "")} ({n}){ext}";
      }
      used.Add(dir + name);
      files.Add(new PlannedFile(t.Path, $"{(target == "." ? "" : target + "/")}{dir}{name}"));
    }
    return new NamePlan(folder, target, files);
  }

  // Access denied, or a sharing or lock violation: something has the file open.
  internal static bool InUse(Exception e) =>
    e is UnauthorizedAccessException || (e is IOException && (e.HResult & 0xFFFF) is 5 or 32 or 33);

  // Windows won't rename a file or folder that's open (a song playing, a folder open
  // in Explorer): retry for a moment before giving up.
  static async Task Move(string from, string to)
  {
    for (var attempt = 1; ; attempt++)
    {
      try
      {
        if (Directory.Exists(from)) Directory.Move(from, to);
        else File.Move(from, to);
        return;
      }
      catch (Exception e) when (InUse(e) && attempt < 8)
      {
        await Task.Delay(400);
      }
    }
  }

  // Carries out a plan. Returns the album's folder now and the paths that actually
  // changed (the folder may have stayed if it was in use: then FolderError says why).
  public static async Task<RenameResult> Rename(string musicDir, NamePlan plan)
  {
    string Abs(string rel) => Path.Combine([musicDir, .. rel.Split('/')]);
    static string Within(string folder, string rel) => folder == "." ? rel : $"{folder}/{rel}";
    static string Inside(string folder, string p) => folder == "." ? p : p[(folder.Length + 1)..];

    // The songs' new names, still inside the album's current folder.
    var steps = plan.Files
      .Select(f => (f.From, InOld: Within(plan.From, Inside(plan.Folder, f.To))))
      .Where(s => s.From != s.InOld)
      .ToList();

    // Clashes first, before anything moves.
    var sources = plan.Files.Select(f => f.From).ToHashSet(StringComparer.OrdinalIgnoreCase);
    foreach (var (_, inOld) in steps)
    {
      if (!sources.Contains(inOld) && Path.Exists(Abs(inOld))) throw new IOException($"“{Base(inOld)}” already exists in the album folder");
    }
    var renameFolder = plan.Folder != plan.From;
    var onlyCapitals = string.Equals(plan.Folder, plan.From, StringComparison.OrdinalIgnoreCase);
    if (renameFolder && !onlyCapitals && Path.Exists(Abs(plan.Folder)))
    {
      throw new IOException($"a folder named “{Base(plan.Folder)}” already exists");
    }

    // Songs: to temporary names, then to the new ones (so swaps work).
    var done = new List<(string From, string To)>();
    try
    {
      var temps = new List<string>();
      for (var i = 0; i < steps.Count; i++)
      {
        var temp = $"{Dir(steps[i].From)}/.renaming-{i}.tmp";
        await Move(Abs(steps[i].From), Abs(temp));
        done.Add((steps[i].From, temp));
        temps.Add(temp);
      }
      for (var i = 0; i < steps.Count; i++)
      {
        await Move(Abs(temps[i]), Abs(steps[i].InOld));
        done.Add((temps[i], steps[i].InOld));
      }
    }
    catch (Exception e)
    {
      for (var i = done.Count - 1; i >= 0; i--)
      {
        try
        {
          await Move(Abs(done[i].To), Abs(done[i].From));
        }
        catch
        {
          // Undo what can be undone.
        }
      }
      throw new IOException(InUse(e) ? "a song is in use (is it playing?), so nothing was renamed" : e.Message, e);
    }

    var folder = plan.From;
    string? folderError = null;
    if (renameFolder)
    {
      try
      {
        if (onlyCapitals)
        {
          // Only the capitals change: Windows needs a step in between.
          var temp = $"{plan.From}.renaming-tmp";
          await Move(Abs(plan.From), Abs(temp));
          await Move(Abs(temp), Abs(plan.Folder));
        }
        else
        {
          await Move(Abs(plan.From), Abs(plan.Folder));
        }
        folder = plan.Folder;
      }
      catch (Exception e)
      {
        folderError = InUse(e) ? "the folder is in use (open in Explorer?)" : e.Message;
      }
    }
    var moved = plan.Files
      .Select(f =>
      {
        var step = steps.FirstOrDefault(s => s.From == f.From);
        return new PlannedFile(f.From, Within(folder, Inside(plan.From, step.From is null ? f.From : step.InOld)));
      })
      .Where(m => m.From != m.To)
      .ToList();
    return new RenameResult(folder, moved, folderError);
  }
}
