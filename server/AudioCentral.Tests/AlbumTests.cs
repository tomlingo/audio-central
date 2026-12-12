// Renaming an album's folder and songs to match its tags (Edit album), writing tags
// into music files, and album covers.

using System.Diagnostics;
using System.Text.Json.Nodes;
using AudioCentral.Library;

namespace AudioCentral.Tests;

public class AlbumNameTests
{
  static SongToName Song(string path, string title, int? track, int? disc = null) => new(path, title, track, disc);

  [Fact]
  public void NamesAreSafeOnWindows()
  {
    Assert.Equal("AC_DC_ Live_", AlbumNames.SafeName("AC/DC: Live?"));
    Assert.Equal("Trailing dots", AlbumNames.SafeName("  Trailing dots...  "));
    Assert.Equal("CON_", AlbumNames.SafeName("CON"));
    Assert.Equal("Untitled", AlbumNames.SafeName(""));
    Assert.Equal(150, AlbumNames.SafeName(new string('x', 300)).Length);
  }

  [Fact]
  public void AlbumsNamedTheWayAudioCentralNamesThemAreRecognised()
  {
    Assert.True(AlbumNames.FollowsNaming("Unknown Artist - Unknown Album", ["Unknown Artist - Unknown Album/01 Track 01.flac"]));
    Assert.True(AlbumNames.FollowsNaming("Band - Album (2001)", ["Band - Album (2001)/1-01 Intro.mp3"]));
    Assert.False(AlbumNames.FollowsNaming("Baroness - Blue Record [MP3]", ["Baroness - Blue Record [MP3]/Disc 1/Bullhead.mp3"]));
    Assert.False(AlbumNames.FollowsNaming("My Rips", ["My Rips/01 Song.mp3"]));
  }

  [Fact]
  public void APlanNamesTheFolderArtistAlbumYearAndSongsNumberTitle()
  {
    var plan = AlbumNames.Plan("Unknown Artist - Unknown Album", "The Locals", "Live: Basement", 2019,
      [Song("Unknown Artist - Unknown Album/01 Track 01.flac", "Opener", 1), Song("Unknown Artist - Unknown Album/02 Track 02.flac", "Closer?", 2)]);
    Assert.Equal("The Locals - Live_ Basement (2019)", plan.Folder);
    Assert.Equal(["The Locals - Live_ Basement (2019)/01 Opener.flac", "The Locals - Live_ Basement (2019)/02 Closer_.flac"],
      plan.Files.Select(f => f.To));
  }

  [Fact]
  public void SeveralDiscsGetDiscNumbersOrStayInTheirDiscFolders()
  {
    var flat = AlbumNames.Plan("A - B", "A", "B", null, [Song("A - B/x.mp3", "One", 1, 1), Song("A - B/y.mp3", "Two", 1, 2)]);
    Assert.Equal(["A - B/1-01 One.mp3", "A - B/2-01 Two.mp3"], flat.Files.Select(f => f.To));
    var folders = AlbumNames.Plan("A - B", "A", "B", null, [Song("A - B/Disc 1/x.mp3", "One", 1, 1), Song("A - B/Disc 2/y.mp3", "Two", 1, 2)]);
    Assert.Equal(["A - B/Disc 1/01 One.mp3", "A - B/Disc 2/01 Two.mp3"], folders.Files.Select(f => f.To));
  }

  [Fact]
  public void TwoSongsNeverGetTheSameNameAndASharedFolderKeepsItsName()
  {
    var plan = AlbumNames.Plan("Mixes", "Various", "Mix", null, [Song("Mixes/a.mp3", "Same", 1), Song("Mixes/b.mp3", "Same", 1)], keepFolder: true);
    Assert.Equal("Mixes", plan.Folder);
    Assert.Equal(["Mixes/01 Same.mp3", "Mixes/01 Same (2).mp3"], plan.Files.Select(f => f.To));
  }

  static void Album(TempDir root, string folder, Dictionary<string, string> songs)
  {
    Directory.CreateDirectory(root[folder]);
    foreach (var (name, text) in songs) File.WriteAllText(root[folder, name], text);
  }

  static IEnumerable<string> Listing(string dir) => Directory.EnumerateFileSystemEntries(dir).Select(Path.GetFileName).Order(StringComparer.Ordinal)!;

  [Fact]
  public async Task RenamingMovesTheSongsAndFolderAndSwappingTwoNamesWorks()
  {
    using var root = new TempDir();
    Album(root, "Old - Name", new() { ["01 A.mp3"] = "song A", ["02 B.mp3"] = "song B" });
    // The two songs swap numbers.
    var plan = AlbumNames.Plan("Old - Name", "New", "Name", 2020, [Song("Old - Name/01 A.mp3", "A", 2), Song("Old - Name/02 B.mp3", "B", 1)]);
    var result = await AlbumNames.Rename(root.Path, plan);
    Assert.Equal("New - Name (2020)", result.Folder);
    Assert.Equal(["New - Name (2020)"], Listing(root.Path));
    Assert.Equal(["01 B.mp3", "02 A.mp3"], Listing(root["New - Name (2020)"]));
    Assert.Equal("song A", File.ReadAllText(root["New - Name (2020)", "02 A.mp3"]));
    Assert.Equal([new PlannedFile("Old - Name/01 A.mp3", "New - Name (2020)/02 A.mp3"), new PlannedFile("Old - Name/02 B.mp3", "New - Name (2020)/01 B.mp3")],
      result.Moved);
  }

  [Fact]
  public async Task AClashStopsTheRenameBeforeAnythingMoves()
  {
    using var root = new TempDir();
    Album(root, "A - B", new() { ["x.mp3"] = "x", ["01 Song.mp3"] = "someone else's file" });
    var plan = AlbumNames.Plan("A - B", "A", "B", null, [Song("A - B/x.mp3", "Song", 1)]);
    Assert.Contains("already exists", (await Assert.ThrowsAsync<IOException>(() => AlbumNames.Rename(root.Path, plan))).Message);
    Assert.Equal(["01 Song.mp3", "x.mp3"], Listing(root["A - B"]));

    Album(root, "C - D", new() { ["y.mp3"] = "y" });
    Directory.CreateDirectory(root["New - D"]);
    var plan2 = AlbumNames.Plan("C - D", "New", "D", null, [Song("C - D/y.mp3", "Y", 1)]);
    Assert.Contains("folder named", (await Assert.ThrowsAsync<IOException>(() => AlbumNames.Rename(root.Path, plan2))).Message);
    Assert.Equal(["y.mp3"], Listing(root["C - D"]));
  }

  [Fact]
  public async Task OnlyTheCapitalsOfTheFolderChange()
  {
    using var root = new TempDir();
    Album(root, "band - album", new() { ["01 S.mp3"] = "s" });
    var plan = AlbumNames.Plan("band - album", "Band", "Album", null, [Song("band - album/01 S.mp3", "S", 1)]);
    Assert.Equal("Band - Album", (await AlbumNames.Rename(root.Path, plan)).Folder);
    Assert.Equal(["Band - Album"], Listing(root.Path));
  }
}

public class SongTagTests
{
  static readonly string? FfmpegPath = Ffmpeg.Find();

  // A short tagged song in the given format, made from a silent WAV with ffmpeg.
  static string MakeSong(TempDir dir, string name, Dictionary<string, string> tags, string[]? extra = null)
  {
    var wav = dir[$"source-{Guid.NewGuid():N}.wav"];
    Audio.WriteWav(wav, seconds: 1);
    var file = dir[name];
    var codec = Path.GetExtension(name) switch { ".flac" => "flac", ".mp3" => "libmp3lame", ".m4a" => "aac", _ => "libopus" };
    var info = Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-y", "-i", wav, "-c:a", codec,
      .. tags.SelectMany(t => new[] { "-metadata", $"{t.Key}={t.Value}" }), .. extra ?? [], file]);
    using var run = Process.Start(info)!;
    run.WaitForExit();
    File.Delete(wav);
    Assert.Equal(0, run.ExitCode);
    return file;
  }

  [Fact]
  public void OnlyKindsOfFilesThatCanHoldTagsAreEdited()
  {
    Assert.True(SongTags.CanWrite(@"a\b.FLAC"));
    Assert.True(SongTags.CanWrite(@"a\b.m4a"));
    Assert.False(SongTags.CanWrite(@"a\b.wav"));
    Assert.False(SongTags.CanWrite(@"a\b.aac"));
  }

  [Theory]
  [InlineData(".flac")]
  [InlineData(".mp3")]
  [InlineData(".m4a")]
  [InlineData(".opus")]
  public async Task TagsAreWrittenIntoSongsAndReadBack(string ext)
  {
    if (FfmpegPath is null) return;   // ffmpeg is needed to make the songs
    using var dir = new TempDir();
    var file = MakeSong(dir, $"song{ext}", new() { ["title"] = "Old", ["artist"] = "Band", ["album"] = "Demo" });
    var all = (TagFields)1023;
    var tags = new SongTagValues
    {
      Title = "New Title", Artist = "Guest", Album = "Mix Tape", AlbumArtist = "Various Artists",
      Year = 1999, Genre = "Rock", Track = 4, TrackTotal = 9, Disc = 1, DiscTotal = 2,
    };
    await SongTags.Write(file, tags, all);
    Assert.Equal(tags, SongTags.Read(file));
    Assert.Equal([$"song{ext}"], Directory.EnumerateFiles(dir.Path).Select(Path.GetFileName));   // no temporary file left

    // The library reads the same.
    var song = SongInfo.Read(file);
    Assert.Equal(("Various Artists", "Mix Tape", 1999, 4), (song.AlbumArtist, song.Album, song.Year, song.Track));
  }

  [Fact]
  public async Task TagsThatArentGivenAreKeptAndAnEmptyOneIsRemoved()
  {
    if (FfmpegPath is null) return;
    using var dir = new TempDir();
    var file = MakeSong(dir, "song.flac", new() { ["title"] = "Keep", ["genre"] = "Jazz", ["album"] = "Demo" });
    await SongTags.Write(file, new SongTagValues { Genre = "" }, TagFields.Genre);
    var tags = SongTags.Read(file);
    Assert.Equal(("Keep", "Demo", ""), (tags.Title, tags.Album, tags.Genre));
  }

  [Fact]
  public async Task SlashesInId3Version23TagsAreKeptWhole()
  {
    if (FfmpegPath is null) return;
    using var dir = new TempDir();
    var file = MakeSong(dir, "song.mp3", new() { ["artist"] = "AC/DC", ["album_artist"] = "AC/DC", ["genre"] = "Indie / Alternative" },
      ["-id3v2_version", "3"]);
    var song = SongInfo.Read(file);
    Assert.Equal(("AC/DC", "AC/DC", "Indie / Alternative"), (song.Artist, song.AlbumArtist, Assert.Single(song.Genres)));
    Assert.Equal("Indie / Alternative", SongTags.Read(file).Genre);

    // Saving an album keeps them whole too.
    await SongTags.Write(file, new SongTagValues { Title = "Edited", Artist = "AC/DC", Genre = "Indie / Alternative" },
      TagFields.Title | TagFields.Artist | TagFields.Genre);
    var after = SongTags.Read(file);
    Assert.Equal(("Edited", "AC/DC", "Indie / Alternative"), (after.Title, after.Artist, after.Genre));
  }

  [Fact]
  public async Task AFileThatCantTakeTheTagsIsLeftExactlyAsItWas()
  {
    using var dir = new TempDir();
    var file = Audio.WriteWav(dir["song.wav"]);
    var before = File.ReadAllBytes(file);
    var e = await Assert.ThrowsAsync<InvalidOperationException>(() => SongTags.Write(file, new SongTagValues { Title = "x" }, TagFields.Title));
    Assert.Contains("can't hold tags", e.Message);
    Assert.Equal(before, File.ReadAllBytes(file));
    Assert.Equal(["song.wav"], Directory.EnumerateFiles(dir.Path).Select(Path.GetFileName));
  }
}

public class CoverTests
{
  static JsonNode Group(string id, string title, string artist, string? primary = "Album", string? date = null, string[]? secondary = null) =>
    new JsonObject
    {
      ["id"] = id, ["title"] = title, ["artist-credit"] = new JsonArray(new JsonObject { ["name"] = artist }),
      ["primary-type"] = primary, ["first-release-date"] = date,
      ["secondary-types"] = new JsonArray((secondary ?? []).Select(s => (JsonNode)s).ToArray()),
    };

  [Fact]
  public void NamesMatchDespiteCaseAccentsPunctuationAndALeadingThe()
  {
    Assert.Equal(CoverMatching.NormalizeName("beatles"), CoverMatching.NormalizeName("The Beatles"));
    Assert.Equal(CoverMatching.NormalizeName("Beyonce and Jay Z"), CoverMatching.NormalizeName("Beyoncé & Jay-Z"));
    Assert.NotEqual(CoverMatching.NormalizeName("Vol 5"), CoverMatching.NormalizeName("Vol 4"));
  }

  [Fact]
  public void EditionAndFormatNotesAreLeftOutOfAlbumTitles()
  {
    Assert.Equal("Blue Record", CoverMatching.CleanAlbumTitle("Blue Record (Deluxe Version) (2009) [MP3]"));
    Assert.Equal("Help!", CoverMatching.CleanAlbumTitle("Help! (Remastered 2009)"));
    Assert.Equal("Mordechai", CoverMatching.CleanAlbumTitle("Mordechai [FLAC 24-bit]"));
    Assert.Equal("111 (Live)", CoverMatching.CleanAlbumTitle("111 (Live)"));   // part of the name, kept
  }

  [Fact]
  public void OnlyAnAlbumWhoseTitleAndArtistBothMatchCounts()
  {
    JsonNode[] groups = [Group("a", "Vol. 4", "Black Sabbath Tribute Band"), Group("b", "Volume 4", "Black Sabbath"), Group("c", "Vol. 4", "Black Sabbath")];
    Assert.Equal(["c"], CoverMatching.MatchingReleaseGroups(groups, "Black Sabbath", "Vol 4 (2016)", null).Select(g => g["id"].Str()));
    Assert.Empty(CoverMatching.MatchingReleaseGroups(groups, "Someone Else", "Vol 4", null));
  }

  [Fact]
  public void AlbumsComeBeforeSinglesStudioBeforeLiveThenTheClosestYear()
  {
    JsonNode[] groups =
    [
      Group("single", "Psychic", "Darkside", primary: "Single"),
      Group("live", "Psychic", "Darkside", secondary: ["Live"]),
      Group("old", "Psychic", "Darkside", date: "1999"),
      Group("right", "Psychic", "Darkside", date: "2013-10-04"),
    ];
    Assert.Equal(["right", "old", "live", "single"],
      CoverMatching.MatchingReleaseGroups(groups, "DARKSIDE", "Psychic", 2013).Select(g => g["id"].Str()));
  }

  sealed class Setup : IDisposable
  {
    public readonly TempDir Music = new();
    public readonly TempDir Cache = new();
    public readonly string Album;
    public readonly CoverArt Art;

    public Setup()
    {
      Album = Music["Artist - Album"];
      Directory.CreateDirectory(Album);
      Art = new CoverArt(Music.Path, Cache.Path);
    }

    public void Dispose()
    {
      Music.Dispose();
      Cache.Dispose();
    }
  }

  static byte[] Jpeg(string text) => [0xff, 0xd8, .. System.Text.Encoding.ASCII.GetBytes(text)];

  [Fact]
  public async Task AChosenImageBecomesCoverJpgAndAnExistingCoverIsMovedToTheBackups()
  {
    using var s = new Setup();
    File.WriteAllText(Path.Combine(s.Album, "cover.jpg"), "the old cover");   // not saved by Audio Central
    File.WriteAllText(Path.Combine(s.Album, "back.jpg"), "the back");

    await s.Art.SetCover("Artist - Album", new CoverChoice(null, Jpeg("new"), "image/jpeg", false));
    Assert.Equal(Jpeg("new"), File.ReadAllBytes(Path.Combine(s.Album, "cover.jpg")));
    Assert.True(File.Exists(Path.Combine(s.Album, "back.jpg")));   // other images are left alone
    var backups = Directory.GetFiles(s.Cache["replaced-covers"]);
    Assert.Equal("the old cover", File.ReadAllText(Assert.Single(backups)));
    Assert.NotNull(s.Art.Version("Artist - Album"));
    Assert.Equal(Path.Combine(s.Album, "cover.jpg"), (await s.Art.Get("Artist - Album", "Artist", "Album", []))!.File);
  }

  [Fact]
  public async Task ACoverAudioCentralSavedIsSimplyReplacedWithNoBackup()
  {
    using var s = new Setup();
    await s.Art.SetCover("Artist - Album", new CoverChoice(null, Jpeg("first"), "image/jpeg", false));
    await s.Art.SetCover("Artist - Album", new CoverChoice(null, [0x89, (byte)'P'], "image/png", false));
    Assert.Equal(["cover.png"], Directory.EnumerateFiles(s.Album).Select(Path.GetFileName));
    Assert.False(Directory.Exists(s.Cache["replaced-covers"]));
  }

  [Fact]
  public async Task NoCoverRemovesOnlyACoverAudioCentralSavedAndShowsNone()
  {
    using (var mine = new Setup())
    {
      await mine.Art.SetCover("Artist - Album", new CoverChoice(null, Jpeg("x"), "image/jpeg", false));
      await mine.Art.SetCover("Artist - Album", new CoverChoice(null, null, null, true));
      Assert.Empty(Directory.EnumerateFiles(mine.Album));
      Assert.Null(await mine.Art.Get("Artist - Album", "Artist", "Album", []));
    }
    using var theirs = new Setup();
    File.WriteAllText(Path.Combine(theirs.Album, "cover.jpg"), "keep me");
    await theirs.Art.SetCover("Artist - Album", new CoverChoice(null, null, null, true));
    Assert.Equal("keep me", File.ReadAllText(Path.Combine(theirs.Album, "cover.jpg")));
    Assert.Null(await theirs.Art.Get("Artist - Album", "Artist", "Album", []));
  }

  [Fact]
  public async Task OnlyJpegPngAndWebpImagesAndOnlyAlbumsInTheMusicFolder()
  {
    using var s = new Setup();
    Assert.Equal(400, (await Assert.ThrowsAsync<ProblemException>(() =>
      s.Art.SetCover("Artist - Album", new CoverChoice(null, [1, 2], "image/svg+xml", false)))).Status);
    Assert.Equal(400, (await Assert.ThrowsAsync<ProblemException>(() =>
      s.Art.SetCover("Artist - Album", new CoverChoice("not-an-id", null, null, false)))).Status);
    Assert.Equal(404, (await Assert.ThrowsAsync<ProblemException>(() =>
      s.Art.SetCover(@"..\outside", new CoverChoice(null, null, null, true)))).Status);
  }

  [Fact]
  public async Task ACoverRecordFollowsItsRenamedFolderAndIsSavedAsNodeSavedIt()
  {
    using var s = new Setup();
    Directory.CreateDirectory(s.Music["Old"]);
    await s.Art.SetCover("Old", new CoverChoice(null, null, null, true));
    Directory.Move(s.Music["Old"], s.Music["New"]);
    s.Art.MoveFolder("Old", "New");
    Assert.Equal("{\"none\":true,\"source\":null,\"id\":null}", System.Text.Json.JsonSerializer.Serialize(s.Art.Describe("New")));
    Assert.Equal("{\"none\":false,\"source\":null,\"id\":null}", System.Text.Json.JsonSerializer.Serialize(s.Art.Describe("Old")));

    // Read back by a new store from the file, which keeps the Node server's shape.
    // It's saved in the background, so the file may not be there yet, or be mid-replacement.
    JsonNode? Saved()
    {
      try
      {
        return JsonNode.Parse(File.ReadAllText(s.Cache["art-lookups.json"]))?[s.Music["New"]];
      }
      catch (Exception e) when (e is IOException or UnauthorizedAccessException)
      {
        return null;
      }
    }
    await Wait.Until(() => Saved() is not null);
    Assert.True(Saved()!["none"].IsTrue());
    Assert.NotNull(new CoverArt(s.Music.Path, s.Cache.Path).Version("New"));
  }

  [Fact]
  public void CoverImagesInTheFolderComeFirstByNameThenSize()
  {
    using var dir = new TempDir();
    File.WriteAllText(dir["big.jpg"], new string('x', 1000));
    File.WriteAllText(dir["small.png"], "x");
    Assert.Equal(dir["big.jpg"], CoverArt.FindImageFile(dir.Path));
    File.WriteAllText(dir["Folder.jpg"], "x");
    Assert.Equal(dir["Folder.jpg"], CoverArt.FindImageFile(dir.Path));
    Directory.CreateDirectory(dir["Disc 1"]);
    File.WriteAllText(dir["Disc 1", "cover.jpg"], "x");
    Assert.Equal(dir["Folder.jpg"], CoverArt.FindImageFile(dir.Path));   // the album's own folder first
  }
}
