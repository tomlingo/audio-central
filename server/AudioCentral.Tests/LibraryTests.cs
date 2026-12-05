// Reading the music folder: names guessed from folders, format labels, and the index
// that lets rescans skip songs that haven't changed.

using System.Buffers.Binary;
using System.Collections.Concurrent;
using AudioCentral.Library;

namespace AudioCentral.Tests;

public class LibraryTests
{
  static Track WithQuality(Quality? q) => new() { Quality = q };

  [Fact]
  public void LosslessLabelsShowBitDepthAndSampleRate()
  {
    var q = new Quality("FLAC", true, null, 16, 44100, false);
    Assert.Equal(new AlbumFormat("FLAC · 16-bit / 44.1 kHz", true, false), MusicFiles.DescribeAlbumFormat([WithQuality(q), WithQuality(q)]));
    var hi = new Quality("ALAC", true, null, 24, 96000, false);
    Assert.Equal(new AlbumFormat("ALAC · 24-bit / 96 kHz", true, true), MusicFiles.DescribeAlbumFormat([WithQuality(hi)]));
  }

  [Fact]
  public void LossyLabelsShowTheBitrateOrARangeAndVbr()
  {
    static Track At(int bitrate, bool vbr = false) => WithQuality(new Quality("MP3", false, bitrate, null, null, vbr));
    Assert.Equal("MP3 · 320 kbps", MusicFiles.DescribeAlbumFormat([At(320), At(320)])!.Label);
    Assert.Equal("MP3 · 190–245 kbps VBR", MusicFiles.DescribeAlbumFormat([At(190, true), At(245, true)])!.Label);
  }

  [Fact]
  public void AlbumsMixingFormatsListEachAndNoInfoGivesNone()
  {
    var mixed = MusicFiles.DescribeAlbumFormat([
      WithQuality(new Quality("MP3", false, 256, null, null, false)),
      WithQuality(new Quality("FLAC", true, null, 16, 44100, false)),
    ])!;
    Assert.Equal("MP3 · 256 kbps + FLAC · 16-bit / 44.1 kHz", mixed.Label);
    Assert.False(mixed.Lossless);
    Assert.Null(MusicFiles.DescribeAlbumFormat([WithQuality(null)]));
  }

  [Fact]
  public void NamesAreGuessedFromFoldersAndFiles()
  {
    var root = @"C:\music";
    Assert.Equal(new MusicFiles.Guess("Baroness", "Blue Record", "The Gnashing", 3, 2),
      MusicFiles.GuessFromPath(@"C:\music\Baroness - Blue Record (2009) [MP3]\Disc 2\03. The Gnashing.mp3", root));
    Assert.Equal(new MusicFiles.Guess("Tool", "Lateralus", "The Grudge", 1, null),
      MusicFiles.GuessFromPath(@"C:\music\Tool\Lateralus\01 The Grudge.flac", root));
    Assert.Equal(new MusicFiles.Guess("Unknown Artist", "Unknown Album", "Loose", null, null),
      MusicFiles.GuessFromPath(@"C:\music\Loose.mp3", root));
  }

  [Fact]
  public void AlbumFoldersSkipADiscLevel()
  {
    Assert.Equal("Band - Album", MusicFiles.AlbumFolder(@"C:\music\Band - Album\CD 2\01 A.mp3", @"C:\music"));
    Assert.Equal("", MusicFiles.AlbumFolder(@"C:\music\01 A.mp3", @"C:\music"));
  }

  [Fact]
  public void ScanningGroupsSongsIntoAlbumsInTrackOrderWithPlayLinks()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["Band - First (2001)", "02 Second Song.wav"]);
    Audio.WriteWav(music["Band - First (2001)", "01 First Song.wav"]);
    Audio.WriteWav(music["Other", "Record", "01 Only.wav"]);
    File.WriteAllText(music["Other", "Record", "cover.jpg"], "not audio");

    var albums = MusicLibrary.Scan(music.Path, new());
    Assert.Equal(["Band / First", "Other / Record"], albums.Select(a => $"{a.Artist} / {a.Name}"));
    var first = albums[0];
    Assert.Equal(["First Song", "Second Song"], first.Tracks.Select(t => t.Title));
    Assert.Equal("/music/Band%20-%20First%20%282001%29/01%20First%20Song.wav", first.Tracks[0].Url);
    Assert.False(first.Tracks[0].Transcode);
    Assert.Equal("WAV · 16-bit / 8 kHz", first.Format!.Label);
    Assert.Equal(@"Band - First (2001)\01 First Song.wav", first.Tracks[0].Path);
  }

  [Fact]
  public void RescansReuseRememberedTagsAndForgetRemovedSongs()
  {
    using var music = new TempDir();
    var a = Audio.WriteWav(music["Band - Album", "01 A.wav"]);
    var b = Audio.WriteWav(music["Band - Album", "02 B.wav"]);
    var index = new ConcurrentDictionary<string, IndexEntry>(StringComparer.OrdinalIgnoreCase);
    MusicLibrary.Scan(music.Path, index);
    var remembered = index[a];

    MusicLibrary.Scan(music.Path, index);
    Assert.Same(remembered, index[a]);

    Audio.WriteWav(a, seconds: 0.3);   // replaced with a longer recording
    MusicLibrary.Scan(music.Path, index);
    Assert.NotSame(remembered, index[a]);

    File.Delete(b);
    MusicLibrary.Scan(music.Path, index);
    Assert.False(index.ContainsKey(b));
  }

  [Fact]
  public async Task TheIndexNoticesChangesSavesItsTagsAndLoadsThemNextTime()
  {
    using var music = new TempDir();
    using var cache = new TempDir();
    var file = cache["library-index.json"];
    Audio.WriteWav(music["Band - Album", "01 A.wav"]);
    var library = new MusicLibrary(music.Path, file);

    Assert.True((await library.Refresh()).Changed);
    Assert.False((await library.Refresh()).Changed);
    Audio.WriteWav(music["Band - Album", "02 B.wav"]);
    var after = await library.Refresh();
    Assert.True(after.Changed);
    Assert.Equal(2, after.Albums[0].Tracks.Count);

    await library.Saved;   // the save runs in the background
    var again = new MusicLibrary(music.Path, file);
    Assert.Contains("\"files\"", File.ReadAllText(file));
    Assert.Equal(after.Albums[0].Added, (await again.Get())[0].Added);
  }

  [Fact]
  public async Task SeveralScansAskedForAtOnceShareOne()
  {
    using var music = new TempDir();
    using var cache = new TempDir();
    Audio.WriteWav(music["Band - Album", "01 A.wav"]);
    var library = new MusicLibrary(music.Path, cache["index.json"]);
    var both = await Task.WhenAll(library.Get(), library.Get());
    Assert.Same(both[0], both[1]);
    await library.Saved;
  }

  [Fact]
  public async Task AnAlbumKeepsItsAddedDateWhenItsSongsAreRewritten()
  {
    using var music = new TempDir();
    var song = Audio.WriteWav(music["Band - Album", "01 Song.wav"]);
    var index = new ConcurrentDictionary<string, IndexEntry>(StringComparer.OrdinalIgnoreCase);
    var first = MusicLibrary.Scan(music.Path, index)[0];
    Assert.True(first.Added > 0);
    // Rewritten later (new size and dates), as saving tags does.
    await Task.Delay(30);
    File.Delete(song);
    Audio.WriteWav(song, seconds: 0.2);
    Assert.Equal(first.Added, MusicLibrary.Scan(music.Path, index)[0].Added);
  }

  [Fact]
  public void GenresAreCollectedPerAlbumAndPopRockCountsAsTwo()
  {
    // Genres given as already-read tags, so no real tag reading is needed.
    using var music = new TempDir();
    var a = Audio.WriteWav(music["Band - Album", "01 A.wav"]);
    var b = Audio.WriteWav(music["Band - Album", "02 B.wav"]);
    var index = new ConcurrentDictionary<string, IndexEntry>(StringComparer.OrdinalIgnoreCase);
    foreach (var (file, genres) in new[] { (a, "Pop, Rock"), (b, "rock; Metal") })
    {
      var info = new FileInfo(file);
      index[file] = new IndexEntry(info.Length, info.LastWriteTimeUtc.Ticks, 1,
        new SongInfo { Album = "Album", AlbumArtist = "Band", Title = Path.GetFileName(file), Genres = [genres] });
    }
    Assert.Equal(["Pop", "Rock", "Metal"], MusicLibrary.Scan(music.Path, index)[0].Genres!);
  }

  [Fact]
  public void WavFilesAreReadAsLosslessPcm()
  {
    using var music = new TempDir();
    var info = SongInfo.Read(Audio.WriteWav(music["a.wav"], seconds: 1, sampleRate: 44100));
    Assert.Equal("WAV", info.Codec);
    Assert.True(info.Lossless);
    Assert.Equal(44100, info.SampleRate);
    Assert.Equal(16, info.BitsPerSample);
    Assert.InRange(info.Duration ?? 0, 0.99, 1.01);
  }

  [Fact]
  public void AppleLosslessCookiesGiveTheRealSampleRate()
  {
    // An "alac" sample entry's cookie, as it sits inside a file's moov box.
    var cookie = new byte[36];
    BinaryPrimitives.WriteUInt32BigEndian(cookie, 36);
    "alac"u8.CopyTo(cookie.AsSpan(4));
    cookie[17] = 24;   // bit depth
    BinaryPrimitives.WriteUInt32BigEndian(cookie.AsSpan(32), 96000);
    byte[] moov = [.. new byte[50], .. cookie, .. new byte[8]];
    Assert.Equal((96000, 24), Mp4Header.FindAlacCookie(moov));
    Assert.Null(Mp4Header.FindAlacCookie(new byte[100]));
  }
}
