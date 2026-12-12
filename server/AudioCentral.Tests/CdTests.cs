// CD ripping, with a pretend drive (this computer needn't have one) and a pretend
// MusicBrainz.

using System.Diagnostics;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using AudioCentral.Cd;

namespace AudioCentral.Tests;

// A drive holding a disc whose audio is made up, the same every time it's read.
sealed class FakeDrive(CdToc? toc) : ICdDrive
{
  public string Name => "Q:";
  public CdToc? Toc = toc;
  public uint Changes = 1;
  public int Ejected;
  public TimeSpan ReadDelay = TimeSpan.Zero;
  // Sectors that fail to read: how many more times each fails.
  public Dictionary<int, int> BadSectors = [];

  public uint? MediaChanges() => Toc is null ? null : Changes;
  public CdToc? ReadToc() => Toc;

  public void Read(int start, int sectors, Span<byte> into)
  {
    if (ReadDelay > TimeSpan.Zero) Thread.Sleep(ReadDelay);
    for (var s = start; s < start + sectors; s++)
    {
      if (BadSectors.TryGetValue(s, out var left) && left > 0)
      {
        BadSectors[s] = left - 1;
        throw new IOException("bad sector");
      }
    }
    for (var s = 0; s < sectors; s++) Sector(start + s).CopyTo(into.Slice(s * CdToc.BytesPerSector, CdToc.BytesPerSector));
  }

  public void Eject() => Ejected++;

  // A quiet tone that changes from sector to sector.
  public static byte[] Sector(int n)
  {
    var bytes = new byte[CdToc.BytesPerSector];
    for (var i = 0; i < 588; i++)
    {
      var sample = (short)(Math.Sin((n * 588 + i) * 0.05) * 3000 + n % 7);
      BitConverter.TryWriteBytes(bytes.AsSpan(i * 4), sample);
      BitConverter.TryWriteBytes(bytes.AsSpan(i * 4 + 2), (short)-sample);
    }
    return bytes;
  }

  public static byte[] Audio(int start, int end)
  {
    var all = new byte[(end - start) * CdToc.BytesPerSector];
    for (var s = start; s < end; s++) Sector(s).CopyTo(all, (s - start) * CdToc.BytesPerSector);
    return all;
  }
}

sealed class FakeWeb(Func<HttpRequestMessage, HttpResponseMessage> answer) : HttpMessageHandler
{
  public readonly List<string> Asked = [];

  protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
  {
    lock (Asked) Asked.Add(request.RequestUri!.ToString());
    return Task.FromResult(answer(request));
  }
}

public class CdDiscTests
{
  [Fact]
  public void DiscIdMatchesMusicBrainzExample()
  {
    // The example in MusicBrainz' documentation of disc IDs.
    int[] offsets = [150, 15363, 32314, 46592, 63414, 80489];
    var toc = new CdToc(offsets.Select((o, i) => new CdTocTrack(i + 1, o - 150, true)).ToList(), 95462 - 150);
    var (id, param) = CdRipper.DiscId(toc);
    Assert.Equal("49HHV7Eb8UKF3aQiNmu1GR8vKTY-", id);
    Assert.Equal("1+6+95462+150+15363+32314+46592+63414+80489", param);
  }

  // A CDROM_TOC as Windows' CD driver gives it.
  static byte[] RawToc(params (int Number, bool Audio, int Lba)[] entries)
  {
    var toc = new byte[4 + 100 * 8];
    toc[2] = 1;
    toc[3] = (byte)(entries.Length - 1);
    for (var i = 0; i < entries.Length; i++)
    {
      var (number, audio, lba) = entries[i];
      var at = lba + 150;
      var e = toc.AsSpan(4 + i * 8);
      e[1] = (byte)(0x10 | (audio ? 0 : 0x04));   // address type 1, data flag
      e[2] = (byte)number;
      e[5] = (byte)(at / 75 / 60);
      e[6] = (byte)(at / 75 % 60);
      e[7] = (byte)(at % 75);
    }
    return toc;
  }

  [Fact]
  public void ReadsTheDriversTableOfContents()
  {
    var toc = WindowsCdDrive.ParseToc(RawToc((1, true, 0), (2, true, 15213), (3, true, 32164), (0xAA, true, 95312)));
    Assert.Equal([0, 15213, 32164], toc.Tracks.Select(t => t.Start));
    Assert.All(toc.Tracks, t => Assert.True(t.Audio));
    Assert.Equal(95312, toc.LeadOut);
    Assert.Equal([(1, 0, 15213), (2, 15213, 32164), (3, 32164, 95312)], toc.AudioTracks());
  }

  [Fact]
  public void AnEnhancedCdsAudioEndsBeforeItsDataSession()
  {
    var toc = WindowsCdDrive.ParseToc(RawToc((1, true, 0), (2, true, 20000), (3, false, 60000), (0xAA, true, 90000)));
    Assert.False(toc.Tracks[2].Audio);
    Assert.Equal([(1, 0, 20000), (2, 20000, 48600)], toc.AudioTracks());
  }

  static CdDisc Disc(int tracks) => new()
  {
    DiscId = "abc", Toc = new CdToc([], 0), Album = "Unknown Album abc",
    Tracks = Enumerable.Range(1, tracks).Select(n => new CdTrack { Number = n, Title = $"Track {n:00}" }).ToList(),
  };

  [Fact]
  public void TakesTheReleaseWithTheRightDisc()
  {
    var d = Disc(2);
    var data = JsonNode.Parse("""
      { "releases": [
        { "id": "wrong", "title": "Other", "media": [{ "track-count": 5 }] },
        { "id": "rel", "title": "Album", "date": "1997-06-16", "release-group": { "id": "group" },
          "artist-credit": [{ "name": "Band", "joinphrase": " & " }, { "name": "Friends" }],
          "media": [
            { "position": 1, "track-count": 2, "discs": [{ "id": "other" }], "tracks": [{ "title": "Wrong" }, { "title": "Wrong" }] },
            { "position": 2, "track-count": 2, "discs": [{ "id": "abc" }], "tracks": [
              { "title": "First", "artist-credit": [{ "name": "Band" }, { "name": " & Friends" }] },
              { "title": "Second", "artist-credit": [{ "name": "Guest" }] } ] } ] } ] }
      """);
    CdRipper.ApplyRelease(d, data);
    Assert.True(d.Identified);
    Assert.Equal("Band & Friends", d.Artist);
    Assert.Equal("Album", d.Album);
    Assert.Equal("1997", d.Year);
    Assert.Equal("rel", d.ReleaseId);
    Assert.Equal("group", d.ReleaseGroupId);
    Assert.Equal(2, d.DiscNumber);
    Assert.Equal(2, d.DiscTotal);
    Assert.Equal(["First", "Second"], d.Tracks.Select(t => t.Title));
    Assert.Equal([null, "Guest"], d.Tracks.Select(t => t.Artist));
  }

  [Fact]
  public void AnUnknownDiscKeepsItsPlaceholderNames()
  {
    var d = Disc(3);
    CdRipper.ApplyRelease(d, JsonNode.Parse("""{ "releases": [{ "id": "x", "media": [{ "track-count": 9 }] }] }"""));
    Assert.False(d.Identified);
    Assert.Equal("Track 03", d.Tracks[2].Title);
  }
}

public class CdRipTests : IDisposable
{
  static readonly string? FfmpegPath = Ffmpeg.Find();
  readonly TempDir home = new();
  readonly TempDir music = new();
  readonly List<JsonNode> states = [];
  readonly List<string> ripped = [];

  // Three tracks: 2, 1 and 1.5 seconds.
  static CdToc ThreeTracks() => new([new(1, 0, true), new(2, 150, true), new(3, 225, true)], 337);

  public void Dispose()
  {
    home.Dispose();
    music.Dispose();
  }

  // A real (tiny) JPEG for the cover.
  static readonly byte[] Jpeg = MakeJpeg();

  static byte[] MakeJpeg()
  {
    using var dir = new TempDir();
    var file = dir["cover.jpg"];
    using var p = Process.Start(Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", file]))!;
    p.WaitForExit();
    return File.ReadAllBytes(file);
  }

  static HttpResponseMessage Found(string discId) => new(HttpStatusCode.OK)
  {
    Content = new StringContent($$"""
      { "releases": [{ "id": "rel-1", "title": "Songs: Live?", "date": "2001", "release-group": { "id": "rg-1" },
        "artist-credit": [{ "name": "The Band" }],
        "media": [{ "position": 1, "track-count": 3, "discs": [{ "id": "{{discId}}" }],
          "tracks": [{ "title": "One" }, { "title": "Two/Three", "artist-credit": [{ "name": "Guest" }] }, { "title": "Four" }] }] }] }
      """, Encoding.UTF8, "application/json"),
  };

  (CdRipper Ripper, FakeDrive Drive, FakeWeb Web) Ripper(CdToc? toc, string format = "flac", bool known = true, bool autoRip = false, bool? eject = null)
  {
    var settings = new Settings(home["settings.json"]);
    settings.Set("cdFormat", format).Wait();
    settings.Set("cdAutoRip", autoRip).Wait();
    if (eject is bool e) settings.Set("cdEject", e).Wait();
    var drive = new FakeDrive(toc);
    var web = new FakeWeb(req =>
    {
      var url = req.RequestUri!.ToString();
      if (url.StartsWith("https://musicbrainz.org/ws/2/discid/"))
      {
        return known ? Found(Uri.UnescapeDataString(req.RequestUri.AbsolutePath.Split('/')[^1])) : new HttpResponseMessage(HttpStatusCode.NotFound);
      }
      if (url == "https://coverartarchive.org/release/rel-1/front-500")
      {
        var image = new ByteArrayContent(Jpeg);
        image.Headers.ContentType = new("image/jpeg");
        return new HttpResponseMessage(HttpStatusCode.OK) { Content = image };
      }
      return new HttpResponseMessage(HttpStatusCode.NotFound);
    });
    var ripper = new CdRipper(() => music.Path, settings,
      s => { lock (states) states.Add(JsonSerializer.SerializeToNode(s, Json.Options)!); },
      f => { lock (ripped) ripped.Add(f); },
      () => "Q:", _ => drive, new HttpClient(web), poll: false);
    return (ripper, drive, web);
  }

  JsonNode State(CdRipper r) => JsonSerializer.SerializeToNode(r.State(), Json.Options)!;

  async Task Until(Func<bool> done, double seconds = 20)
  {
    var clock = Stopwatch.StartNew();
    while (!done())
    {
      if (clock.Elapsed.TotalSeconds > seconds)
      {
        lock (states) throw new TimeoutException($"Gave up waiting: {states.LastOrDefault()?.ToJsonString()}");
      }
      await Task.Delay(20);
    }
  }

  static byte[] Decode(string file)
  {
    var info = Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-i", file, "-f", "s16le", "-ac", "2", "-ar", "44100", "pipe:1"]);
    using var p = Process.Start(info)!;
    using var output = new MemoryStream();
    p.StandardOutput.BaseStream.CopyTo(output);
    p.WaitForExit();
    Assert.Equal(0, p.ExitCode);
    return output.ToArray();
  }

  [Fact]
  public async Task RipsAKnownDiscToFlacExactly()
  {
    var (ripper, drive, web) = Ripper(ThreeTracks(), eject: true);
    await ripper.Poll();
    var s = State(ripper);
    Assert.Equal("ready", s["status"].Text());
    Assert.Equal("Q:", s["drive"].Text());
    Assert.Equal("The Band", s["disc"]!["artist"].Text());
    Assert.Equal("2001", s["disc"]!["year"].Text());
    Assert.Equal(2.0, s["disc"]!["tracks"]![0]!["duration"].Num());
    Assert.Equal(3.0, s["disc"]!["tracks"]![1]!["end"].Num());
    Assert.Contains("toc=1+3+487+150+300+375", web.Asked[0]);

    await ripper.Start();
    await Until(() => ripper.Status == "done");
    var folder = music["The Band - Songs_ Live_ (2001)"];
    Assert.Equal(["01 One.flac", "02 Two_Three.flac", "03 Four.flac", "cover.jpg"],
      Directory.GetFiles(folder).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    Assert.Equal([folder], ripped);
    Assert.Equal($"Ripped “Songs: Live?” to {folder}", State(ripper)["message"].Text());
    await Until(() => drive.Ejected == 1);

    // Every sample, exactly as read.
    Assert.Equal(FakeDrive.Audio(0, 150), Decode(Path.Combine(folder, "01 One.flac")));
    Assert.Equal(FakeDrive.Audio(150, 225), Decode(Path.Combine(folder, "02 Two_Three.flac")));
    Assert.Equal(FakeDrive.Audio(225, 337), Decode(Path.Combine(folder, "03 Four.flac")));

    using var tags = TagLib.File.Create(Path.Combine(folder, "02 Two_Three.flac"));
    Assert.Equal("Two/Three", tags.Tag.Title);
    Assert.Equal(["Guest"], tags.Tag.Performers);
    Assert.Equal(["The Band"], tags.Tag.AlbumArtists);
    Assert.Equal("Songs: Live?", tags.Tag.Album);
    Assert.Equal(2u, tags.Tag.Track);
    Assert.Equal(3u, tags.Tag.TrackCount);
    Assert.Equal(2001u, tags.Tag.Year);
    Assert.Equal("rel-1", tags.Tag.MusicBrainzReleaseId);
    Assert.Single(tags.Tag.Pictures);
    lock (states) Assert.Contains(states, x => x["rip"]?["phase"].Text() == "ripping");
  }

  [Fact]
  public async Task RipsToMp3WithAPlaceholderNameWhenTheDiscIsUnknown()
  {
    var (ripper, drive, _) = Ripper(ThreeTracks(), format: "mp3", known: false, eject: false);
    await ripper.Poll();
    var s = State(ripper);
    Assert.False(s["disc"]!["identified"]!.GetValue<bool>());
    Assert.Null(s["disc"]!["discNumber"]);
    Assert.False(s["disc"]!.AsObject().ContainsKey("discNumber"));
    var discId = s["disc"]!["discId"].Text();

    await ripper.Start();
    await Until(() => ripper.Status == "done");
    var folder = music[$"Unknown Artist - Unknown Album {discId[..6]}"];
    Assert.Equal(["01 Track 01.mp3", "02 Track 02.mp3", "03 Track 03.mp3"], Directory.GetFiles(folder).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    using var song = TagLib.File.Create(Path.Combine(folder, "01 Track 01.mp3"));
    Assert.Equal(2.0, song.Properties.Duration.TotalSeconds, 0.1);
    Assert.Equal(0, drive.Ejected);
  }

  [Fact]
  public async Task RipsAKnownDiscToMp3WithItsTagsAndCover()
  {
    var (ripper, _, _) = Ripper(ThreeTracks(), format: "mp3", eject: false);
    await ripper.Poll();
    await ripper.Start();
    await Until(() => ripper.Status is "done" or "error");
    Assert.Equal("done", ripper.Status);
    using var tags = TagLib.File.Create(music["The Band - Songs_ Live_ (2001)", "02 Two_Three.mp3"]);
    Assert.Equal("Two/Three", tags.Tag.Title);
    Assert.Equal(["Guest"], tags.Tag.Performers);
    Assert.Equal(["The Band"], tags.Tag.AlbumArtists);
    Assert.Equal(2u, tags.Tag.Track);
    Assert.Equal(3u, tags.Tag.TrackCount);
    Assert.Equal(2001u, tags.Tag.Year);
    Assert.Equal("rel-1", tags.Tag.MusicBrainzReleaseId);
    Assert.Equal(Jpeg, tags.Tag.Pictures.Single().Data.Data);
    Assert.Equal(1.0, tags.Properties.Duration.TotalSeconds, 0.1);
    var header = tags.Properties.Codecs.OfType<TagLib.Mpeg.AudioHeader>().Single();
    Assert.True(header.XingHeader.Present);

    // Once the silence the header describes is left out, it's as long as what was read,
    // to the sample, and sounds the same.
    var was = FakeDrive.Audio(150, 225);
    var now = Decode(music["The Band - Songs_ Live_ (2001)", "02 Two_Three.mp3"]);
    Assert.Equal(was.Length, now.Length);
    double error = 0, signal = 0;
    for (var i = 0; i < was.Length; i += 2)
    {
      double a = BitConverter.ToInt16(was, i), b = BitConverter.ToInt16(now, i);
      error += (a - b) * (a - b);
      signal += a * a;
    }
    Assert.True(error < signal / 1000, $"The MP3 differs from the disc: {10 * Math.Log10(signal / error):0.0} dB");
  }

  // Settings from before MP3 replaced AAC, and rips made then.
  [Fact]
  public async Task AacSettingsRipToMp3AndOldAacTracksAreKept()
  {
    var (ripper, _, _) = Ripper(ThreeTracks(), format: "aac", eject: false);
    var s = State(ripper);
    Assert.Equal("mp3", s["options"]!["format"].Text());
    Assert.Equal(["mp3", "flac"], s["formats"]!.AsObject().Select(f => f.Key));
    Assert.Equal("Unknown format", (await Assert.ThrowsAsync<ArgumentException>(() => ripper.SetOptions("aac", null, null))).Message);

    var folder = Directory.CreateDirectory(music["The Band - Songs_ Live_ (2001)"]).FullName;
    File.WriteAllText(Path.Combine(folder, "01 One.m4a"), "kept");
    await ripper.Poll();
    await ripper.Start();
    Assert.Equal("done", ripper.Status);
    Assert.Equal(["01 One.m4a", "02 Two_Three.mp3", "03 Four.mp3", "cover.jpg"],
      Directory.GetFiles(folder).Select(Path.GetFileName).Order(StringComparer.Ordinal));
    Assert.Equal("kept", File.ReadAllText(Path.Combine(folder, "01 One.m4a")));
  }

  [Fact]
  public async Task AutoRipsANewDiscOnce()
  {
    var (ripper, drive, _) = Ripper(ThreeTracks(), autoRip: true);
    await ripper.Poll();
    // The last thing a rip does, just after its status says "done".
    await Until(() => { lock (ripped) return ripped.Count > 0; });
    Assert.Equal("done", ripper.Status);
    Assert.Single(ripped);

    // The same disc out and in again isn't ripped again.
    drive.Toc = null;
    await ripper.Poll();
    Assert.Equal("empty", ripper.Status);
    drive.Toc = ThreeTracks();
    drive.Changes++;
    await ripper.Poll();
    Assert.Equal("ready", ripper.Status);
    await Task.Delay(200);
    Assert.Single(ripped);
  }

  [Fact]
  public async Task SkipsTracksRippedBefore()
  {
    var (ripper, _, _) = Ripper(ThreeTracks());
    var folder = Directory.CreateDirectory(music["The Band - Songs_ Live_ (2001)"]).FullName;
    File.WriteAllText(Path.Combine(folder, "01 One.flac"), "kept");
    await ripper.Poll();
    await ripper.Start();
    await Until(() => ripper.Status == "done");
    Assert.Equal("kept", File.ReadAllText(Path.Combine(folder, "01 One.flac")));
    Assert.True(File.Exists(Path.Combine(folder, "03 Four.flac")));
  }

  [Theory]
  [InlineData("flac")]
  [InlineData("mp3")]
  public async Task CancellingLeavesNothingBehind(string format)
  {
    var (ripper, drive, _) = Ripper(ThreeTracks(), format: format);
    drive.ReadDelay = TimeSpan.FromMilliseconds(100);
    await ripper.Poll();
    var running = ripper.Start();
    Assert.Equal("Already ripping", Assert.Throws<InvalidOperationException>(() => { _ = ripper.Start(); }).Message);
    await Task.Delay(300);
    ripper.Cancel();
    await running;
    Assert.Equal("ready", ripper.Status);
    Assert.Equal("Ripping cancelled", State(ripper)["message"].Text());
    Assert.Null(State(ripper)["rip"]);
    Assert.Empty(Directory.GetFileSystemEntries(music.Path));
  }

  [Fact]
  public async Task ReadsAScratchedDiscAgain()
  {
    var (ripper, drive, _) = Ripper(ThreeTracks(), eject: false);
    drive.BadSectors = new() { [40] = 4, [200] = 2 };
    await ripper.Poll();
    await ripper.Start();
    await Until(() => ripper.Status is "done" or "error");
    Assert.Equal("done", ripper.Status);
    var folder = music["The Band - Songs_ Live_ (2001)"];
    Assert.Equal(FakeDrive.Audio(0, 150), Decode(Path.Combine(folder, "01 One.flac")));
  }

  [Fact]
  public async Task SaysWhereADiscCantBeRead()
  {
    var (ripper, drive, _) = Ripper(ThreeTracks(), eject: false);
    drive.BadSectors = new() { [160] = 1000 };
    await ripper.Poll();
    await ripper.Start();
    await Until(() => ripper.Status is "done" or "error");
    Assert.Equal("error", ripper.Status);
    Assert.StartsWith("Ripping failed: couldn't read the disc at 0:02", State(ripper)["message"].Text());
    // Track 1 was ripped before the bad part, so it's kept.
    Assert.Equal(["01 One.flac", "cover.jpg"],
      Directory.GetFiles(music["The Band - Songs_ Live_ (2001)"]).Select(Path.GetFileName).Order(StringComparer.Ordinal));
  }

  [Fact]
  public async Task TellsDataDiscsAndEmptyDrivesApart()
  {
    var (ripper, drive, _) = Ripper(null);
    Assert.Equal("no-drive", ripper.Status);
    await ripper.Poll();
    Assert.Equal("empty", ripper.Status);
    drive.Toc = new CdToc([new(1, 0, false)], 5000);
    await ripper.Poll();
    Assert.Equal("not-audio", ripper.Status);
    Assert.Equal("The disc in the drive is not an audio CD", State(ripper)["message"].Text());
    Assert.Equal("No audio CD ready to rip", Assert.Throws<InvalidOperationException>(() => { _ = ripper.Start(); }).Message);
  }

  [Fact]
  public async Task KeepsItsOptions()
  {
    var (ripper, _, _) = Ripper(null);
    var o = State(ripper)["options"]!;
    Assert.Equal("flac", o["format"].Text());
    Assert.False(o["autoRip"]!.GetValue<bool>());
    Assert.True(o["eject"]!.GetValue<bool>());
    await ripper.SetOptions("mp3", 1, false);
    o = State(ripper)["options"]!;
    Assert.Equal("mp3", o["format"].Text());
    Assert.True(o["autoRip"]!.GetValue<bool>());
    Assert.False(o["eject"]!.GetValue<bool>());
    await Assert.ThrowsAsync<ArgumentException>(() => ripper.SetOptions("ogg", null, null));
    Assert.Equal(new JsonObject { ["mp3"] = "MP3 VBR (V0)", ["flac"] = "FLAC (lossless)" }.ToJsonString(), State(ripper)["formats"]!.ToJsonString());
  }
}
