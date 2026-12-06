// Reading and writing songs' tags (title, artist, album, year...), so edits made in
// Audio Central are kept in the music files themselves: they survive losing the
// server's data, and other music players see them too.
//
// Tags are written with TagLib#, which leaves the audio exactly as it is. Each file
// is written to a temporary copy first and checked (same length, cover art kept, the
// new tags read back) before it replaces the original, so a failed write never
// damages a song.

namespace AudioCentral.Library;

// The tags the album editor shows and saves. For saving, a null property is left as
// it is in the file; an empty text, a null number in a property that's set, or 0
// removes it.
public sealed record SongTagValues
{
  public string? Title { get; init; }
  public string? Artist { get; init; }
  public string? Album { get; init; }
  public string? AlbumArtist { get; init; }
  public int? Year { get; init; }
  public string? Genre { get; init; }
  public int? Track { get; init; }
  public int? TrackTotal { get; init; }
  public int? Disc { get; init; }
  public int? DiscTotal { get; init; }
}

// What a ripped track is tagged with. Year is as MusicBrainz gives it.
public sealed record RippedTags(string Title, string Artist, string AlbumArtist, string Album, int Track, int TrackTotal,
  string? Year, int? Disc, int? DiscTotal, string? ReleaseId);

// Which tags to write: those named are set (or removed when empty).
[Flags]
public enum TagFields
{
  None = 0, Title = 1, Artist = 2, Album = 4, AlbumArtist = 8, Year = 16, Genre = 32, Track = 64, TrackTotal = 128, Disc = 256, DiscTotal = 512,
}

public static class SongTags
{
  // The kinds of files that can hold tags, and how TagLib# knows them.
  static readonly Dictionary<string, string> Kinds = new(StringComparer.OrdinalIgnoreCase)
  {
    [".mp3"] = "taglib/mp3", [".m4a"] = "taglib/m4a", [".flac"] = "taglib/flac",
    [".ogg"] = "taglib/ogg", [".opus"] = "taglib/opus", [".wma"] = "taglib/wma",
  };

  static SongTags()
  {
    // MP3 tags are written as ID3 version 2.3, which every player reads.
    TagLib.Id3v2.Tag.DefaultVersion = 3;
    TagLib.Id3v2.Tag.ForceDefaultVersion = true;
  }

  public static bool CanWrite(string file) => Kinds.ContainsKey(Path.GetExtension(file));

  static string? Joined(string[]? names)
  {
    var list = (names ?? []).Where(n => !string.IsNullOrWhiteSpace(n)).ToArray();
    return list.Length == 0 ? null : string.Join(", ", list);
  }

  static SongTagValues Values(TagLib.File f)
  {
    var t = f.Tag;
    return new SongTagValues
    {
      Title = t.Title ?? "",
      Artist = Joined(SongInfo.Whole(f, t.Performers)) ?? "",
      Album = t.Album ?? "",
      AlbumArtist = Joined(SongInfo.Whole(f, t.AlbumArtists)) ?? "",
      Year = t.Year > 0 ? (int)t.Year : SongInfo.YearFromId3(f),
      Genre = SongInfo.Whole(f, t.Genres).FirstOrDefault(g => !string.IsNullOrWhiteSpace(g)) ?? "",
      Track = t.Track > 0 ? (int)t.Track : null,
      TrackTotal = t.TrackCount > 0 ? (int)t.TrackCount : null,
      Disc = t.Disc > 0 ? (int)t.Disc : null,
      DiscTotal = t.DiscCount > 0 ? (int)t.DiscCount : null,
    };
  }

  // The tags the album editor shows, read from the file.
  public static SongTagValues Read(string file)
  {
    using var f = TagLib.File.Create(file, TagLib.ReadStyle.Average);
    return Values(f);
  }

  static TagLib.File Open(string file, string kind) =>
    TagLib.File.Create(new TagLib.File.LocalFileAbstraction(file), kind, TagLib.ReadStyle.Average);

  static string Clean(string? text) => System.Text.RegularExpressions.Regex.Replace(text ?? "", "[\r\n]+", " ").Trim();

  // Writes the given tags into the file. Throws (leaving the file untouched) if the
  // file's kind can't hold tags or the result doesn't check out.
  public static async Task Write(string file, SongTagValues tags, TagFields fields)
  {
    if (!Kinds.TryGetValue(Path.GetExtension(file), out var kind)) throw new InvalidOperationException($"{Path.GetExtension(file)} files can't hold tags");

    // Not an audio extension, so the library ignores it while it's being written.
    var temp = Path.Combine(Path.GetDirectoryName(file)!, $".{Path.GetFileName(file)}.editing-tmp");
    try
    {
      File.Copy(file, temp, overwrite: true);
      File.SetAttributes(temp, FileAttributes.Hidden);
      double beforeLength;
      int beforePictures;
      using (var f = Open(temp, kind))
      {
        beforeLength = f.Properties?.Duration.TotalSeconds ?? 0;
        beforePictures = f.Tag.Pictures.Length;
        var t = f.Tag;
        if (fields.HasFlag(TagFields.Title)) t.Title = Blank(Clean(tags.Title));
        if (fields.HasFlag(TagFields.Artist)) t.Performers = List(Clean(tags.Artist));
        if (fields.HasFlag(TagFields.Album)) t.Album = Blank(Clean(tags.Album));
        if (fields.HasFlag(TagFields.AlbumArtist)) t.AlbumArtists = List(Clean(tags.AlbumArtist));
        if (fields.HasFlag(TagFields.Year))
        {
          // Old year frames are removed, so the year that's saved is the one read.
          if (f.GetTag(TagLib.TagTypes.Id3v2) is TagLib.Id3v2.Tag id3)
          {
            foreach (var id in new[] { "TYER", "TDRC", "TDAT", "TORY", "TDOR" }) id3.RemoveFrames(TagLib.ByteVector.FromString(id, TagLib.StringType.Latin1));
          }
          t.Year = (uint)(tags.Year ?? 0);
        }
        if (fields.HasFlag(TagFields.Genre)) t.Genres = List(Clean(tags.Genre));
        if (fields.HasFlag(TagFields.Track))
        {
          t.Track = (uint)(tags.Track ?? 0);
          t.TrackCount = tags.Track is > 0 ? (uint)(tags.TrackTotal ?? 0) : 0;
        }
        if (fields.HasFlag(TagFields.Disc))
        {
          t.Disc = (uint)(tags.Disc ?? 0);
          t.DiscCount = tags.Disc is > 0 ? (uint)(tags.DiscTotal ?? 0) : 0;
        }
        f.Save();
      }
      using (var after = Open(temp, kind))
      {
        Check(beforeLength, beforePictures, after, tags, fields);
      }
      File.SetAttributes(temp, FileAttributes.Normal);
      await Replace(temp, file);
    }
    catch
    {
      File.Delete(temp);
      throw;
    }
  }

  // Tags and cover for a track just ripped from a CD, written into its unfinished file
  // (named for its kind by ext) before it's moved into place.
  public static void WriteRipped(string file, string ext, RippedTags tags, string? cover)
  {
    using var f = Open(file, Kinds[ext]);
    var t = f.Tag;
    t.Title = Blank(Clean(tags.Title));
    t.Performers = List(Clean(tags.Artist));
    t.AlbumArtists = List(Clean(tags.AlbumArtist));
    t.Album = Blank(Clean(tags.Album));
    t.Track = (uint)tags.Track;
    t.TrackCount = (uint)tags.TrackTotal;
    if (uint.TryParse(tags.Year, out var year)) t.Year = year;
    if (tags.Disc is int disc)
    {
      t.Disc = (uint)disc;
      t.DiscCount = (uint)(tags.DiscTotal ?? 0);
    }
    if (tags.ReleaseId is not null) t.MusicBrainzReleaseId = tags.ReleaseId;
    if (cover is not null) t.Pictures = [new TagLib.Picture(cover) { Type = TagLib.PictureType.FrontCover }];
    f.Save();
  }

  static string? Blank(string s) => s.Length == 0 ? null : s;
  static string[] List(string s) => s.Length == 0 ? [] : [s];

  // The new file must be the same song with the new tags.
  static void Check(double beforeLength, int beforePictures, TagLib.File after, SongTagValues want, TagFields fields)
  {
    if (Math.Abs((after.Properties?.Duration.TotalSeconds ?? 0) - beforeLength) > 0.5)
    {
      throw new InvalidOperationException("the song changed length while writing its tags");
    }
    if (after.Tag.Pictures.Length < beforePictures) throw new InvalidOperationException("its cover art would have been lost");
    var got = Values(after);
    static bool Same(object? a, object? b) => string.Equals((a?.ToString() ?? "").Trim(), (b?.ToString() ?? "").Trim(), StringComparison.Ordinal);
    static object? Num(int? n) => n is > 0 ? n : null;
    var checks = new (TagFields Field, string Name, object? Want, object? Have)[]
    {
      (TagFields.Title, "title", Clean(want.Title), got.Title),
      (TagFields.Artist, "artist", Clean(want.Artist), got.Artist),
      (TagFields.Album, "album", Clean(want.Album), got.Album),
      (TagFields.AlbumArtist, "album artist", Clean(want.AlbumArtist), got.AlbumArtist),
      (TagFields.Genre, "genre", Clean(want.Genre), got.Genre),
      (TagFields.Year, "year", Num(want.Year), Num(got.Year)),
      (TagFields.Track, "track", Num(want.Track), Num(got.Track)),
      (TagFields.Disc, "disc", Num(want.Disc), Num(got.Disc)),
    };
    foreach (var (field, name, wanted, have) in checks)
    {
      if (fields.HasFlag(field) && !Same(wanted, have)) throw new InvalidOperationException($"the {name} didn't save");
    }
  }

  // Windows won't replace a file that's open. One playing on the computer's speakers
  // can still be moved aside, though (it keeps playing from the old copy, which goes
  // once it closes); one open elsewhere is tried again for a few seconds.
  internal static async Task Replace(string from, string to)
  {
    for (var attempt = 1; ; attempt++)
    {
      try
      {
        File.Move(from, to, overwrite: true);
        return;
      }
      catch (Exception e) when (AlbumNames.InUse(e))
      {
        if (MoveAside(from, to)) return;
        if (attempt >= 8) throw new IOException("the file is in use (is it playing?)", e);
        await Task.Delay(400);
      }
    }
  }

  static bool MoveAside(string from, string to)
  {
    var aside = Path.Combine(Path.GetDirectoryName(to)!, $".{Path.GetFileName(to)}.{Guid.NewGuid():N}.replaced-tmp");
    try
    {
      File.Move(to, aside);
    }
    catch (Exception e) when (AlbumNames.InUse(e))
    {
      return false;
    }
    try
    {
      File.Move(from, to);
    }
    catch
    {
      File.Move(aside, to);
      throw;
    }
    try
    {
      File.SetAttributes(aside, FileAttributes.Hidden);
      File.Delete(aside);
    }
    catch
    {
      // Still open: it's removed when it closes.
    }
    return true;
  }
}
