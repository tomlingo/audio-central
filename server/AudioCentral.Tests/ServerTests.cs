// The cross-site check, the conversion cache, settings files, and docs\API.md
// keeping up with the routes.

using System.Text.RegularExpressions;

namespace AudioCentral.Tests;

public class SecurityTests
{
  [Theory]
  [InlineData("GET", "cross-site", "https://evil.example", "pc:3000", true)]
  [InlineData("POST", null, null, "pc:3000", true)]                               // curl
  [InlineData("POST", "same-origin", "http://pc:3000", "pc:3000", true)]
  [InlineData("POST", "none", null, "pc:3000", true)]
  [InlineData("POST", "cross-site", null, "pc:3000", false)]
  [InlineData("POST", "same-site", null, "pc:3000", false)]
  [InlineData("POST", null, "https://evil.example", "pc:3000", false)]
  [InlineData("DELETE", null, "not a url", "pc:3000", false)]
  [InlineData("POST", null, "null", "pc:3000", true)]
  public void ChangesMustComeFromAudioCentralsOwnPages(string method, string? site, string? origin, string host, bool allowed)
  {
    Assert.Equal(allowed, Security.IsAllowed(method, site, origin, host));
  }
}

public class TranscoderTests
{
  static (TempDir Music, TempDir Cache, Transcoder T) Setup()
  {
    var music = new TempDir();
    var cache = new TempDir();
    Directory.CreateDirectory(music["Album"]);
    File.WriteAllText(music["Album", "song.m4a"], "pretend audio");
    return (music, cache, new Transcoder(music.Path, cache.Path));
  }

  [Fact]
  public void SongsOutsideTheMusicFolderAreRefused()
  {
    var (music, cache, t) = Setup();
    using (music) using (cache)
    {
      Assert.Null(t.SourcePath(@"..\secret.txt"));
      Assert.Null(t.SourcePath("Album/../../secret.txt"));
      Assert.Equal(music["Album", "song.m4a"], t.SourcePath(@"Album\song.m4a"));
    }
  }

  [Fact]
  public void TheCachedCopyIsNamedFromTheSongAndChangesWhenTheSongDoes()
  {
    var (music, cache, t) = Setup();
    using (music) using (cache)
    {
      var first = t.CachePath(@"Album\song.m4a")!;
      Assert.Equal(first, t.CachePath(@"Album\song.m4a"));
      Assert.Matches("^[0-9a-f]{40}\\.flac$", Path.GetFileName(first));
      File.WriteAllText(music["Album", "song.m4a"], "a different, longer recording");
      Assert.NotEqual(first, t.CachePath(@"Album\song.m4a"));
      Assert.Equal("needed", t.Status(@"Album\song.m4a"));
      Assert.Equal("needed", t.Status(@"Album\missing.m4a"));
    }
  }

  [Fact]
  public void ModifiedTimesAreWrittenAsNodeWroteThem()
  {
    // Node gives milliseconds with fractions, rounded as doubles are. These are what
    // Node printed for the same times.
    Assert.Equal("1733300000123.4568", Transcoder.NodeMtimeMs(DateTime.UnixEpoch.AddTicks(17_333_000_001_234_567)));
    Assert.Equal("1795999997169.3489", Transcoder.NodeMtimeMs(new DateTime(639315967971693489, DateTimeKind.Utc)));
    Assert.Equal("1733300000123", Transcoder.NodeMtimeMs(DateTime.UnixEpoch.AddMilliseconds(1_733_300_000_123)));
  }

  [Fact]
  public void ClearingRemovesConvertedSongsOnly()
  {
    var (music, cache, t) = Setup();
    using (music) using (cache)
    {
      foreach (var name in new[] { new string('a', 40), new string('b', 40) }) File.WriteAllText(cache[$"{name}.flac"], new string('x', 10));
      File.WriteAllText(cache["art-lookups.json"], "{}");
      File.WriteAllText(cache["notes.flac"], "not ours");
      Assert.Equal("{\"songs\":2,\"bytes\":20}", System.Text.Json.JsonSerializer.Serialize(t.Summary()));
      Assert.Equal("{\"removed\":2,\"bytes\":20,\"failed\":0}", System.Text.Json.JsonSerializer.Serialize(t.Clear()));
      Assert.Equal(["art-lookups.json", "notes.flac"], Directory.EnumerateFiles(cache.Path).Select(Path.GetFileName).Order());
    }
  }

  [Fact]
  public void HalfWrittenAndOldAacCopiesAreClearedAtStart()
  {
    using var music = new TempDir();
    using var cache = new TempDir();
    File.WriteAllText(cache[$"{new string('c', 40)}.flac.part"], "");
    File.WriteAllText(cache[$"{new string('d', 40)}.m4a"], "");
    File.WriteAllText(cache[$"{new string('e', 40)}.flac"], "");
    File.WriteAllText(cache["cover.m4a"], "not ours");
    _ = new Transcoder(music.Path, cache.Path);
    Assert.Equal(["cover.m4a", $"{new string('e', 40)}.flac"], Directory.EnumerateFiles(cache.Path).Select(Path.GetFileName).Order());
  }

  static readonly string? FfmpegPath = Ffmpeg.Find();

  // An Apple Lossless song (made with ffmpeg) and its samples.
  static byte[] MakeAppleLossless(string file, int seconds, string sampleFormat)
  {
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    var info = Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", $"sine=frequency=440:duration={seconds}:sample_rate=48000",
      "-af", "aformat=channel_layouts=stereo,volume=0.5", "-c:a", "alac", "-sample_fmt", sampleFormat, file]);
    using (var run = System.Diagnostics.Process.Start(info)!)
    {
      run.WaitForExit();
      Assert.Equal(0, run.ExitCode);
    }
    return Decode(file, sampleFormat == "s16p" ? "s16le" : "s24le");
  }

  static byte[] Decode(string file, string format)
  {
    using var run = System.Diagnostics.Process.Start(Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-i", file, "-f", format, "pipe:1"]))!;
    _ = run.StandardError.ReadToEndAsync();
    using var output = new MemoryStream();
    run.StandardOutput.BaseStream.CopyTo(output);
    run.WaitForExit();
    return output.ToArray();
  }

  [Theory]
  [InlineData("s16p", "s16le")]
  [InlineData("s32p", "s24le")]     // ffmpeg's 24-bit Apple Lossless
  public async Task AppleLosslessBecomesFlacWithTheSameSamples(string alacFormat, string pcmFormat)
  {
    if (FfmpegPath is null) return;   // ffmpeg is needed to make and check the songs
    using var music = new TempDir();
    using var cache = new TempDir();
    var samples = MakeAppleLossless(music["Album", "song.m4a"], 3, alacFormat);
    var statuses = new List<string>();
    var t = new Transcoder(music.Path, cache.Path, (_, status) => { lock (statuses) statuses.Add(status); });
    var cached = await t.Ensure(@"Album\song.m4a");
    Assert.EndsWith(".flac", cached);
    Assert.Equal(samples, Decode(cached, pcmFormat));
    // The conversion is cleared away just after the file is ready.
    await Wait.Until(() => { lock (statuses) return statuses.Count > 1; });
    Assert.Equal("cached", t.Status(@"Album\song.m4a"));
    Assert.Equal(["converting", "cached"], statuses);
  }

  [Fact]
  public async Task ASongPlaysWhileItsConverted()
  {
    if (FfmpegPath is null) return;
    using var music = new TempDir();
    using var cache = new TempDir();
    var samples = MakeAppleLossless(music["Album", "song.m4a"], 20, "s16p");
    var t = new Transcoder(music.Path, cache.Path);

    // Two listeners at once: both get the whole song, from one conversion.
    async Task<(byte[], string?)> Listen()
    {
      var context = new Microsoft.AspNetCore.Http.DefaultHttpContext();
      context.RequestServices = Microsoft.Extensions.DependencyInjection.ServiceCollectionContainerBuilderExtensions.BuildServiceProvider(
        Microsoft.Extensions.DependencyInjection.LoggingServiceCollectionExtensions.AddLogging(new Microsoft.Extensions.DependencyInjection.ServiceCollection()));
      var body = new MemoryStream();
      context.Response.Body = body;
      await t.Handle(context, @"Album\song.m4a");
      return (body.ToArray(), context.Response.ContentType);
    }
    var both = await Task.WhenAll(Listen(), Listen());
    foreach (var (bytes, type) in both)
    {
      Assert.Equal("audio/flac", type);
      var file = cache[$"heard-{Guid.NewGuid():N}.flac"];
      File.WriteAllBytes(file, bytes);
      Assert.Equal(samples, Decode(file, "s16le"));
    }
    Assert.Single(Directory.EnumerateFiles(cache.Path, "*.flac"), f => !Path.GetFileName(f).StartsWith("heard-"));
  }

  [Fact]
  public async Task ASongWindowsCantReadIsntCached()
  {
    var (music, cache, t) = Setup();
    using (music) using (cache)
    {
      await Assert.ThrowsAnyAsync<Exception>(() => t.Ensure(@"Album\song.m4a"));
      await Wait.Until(() => t.Status(@"Album\song.m4a") != "converting");   // cleared away just after it fails
      Assert.Equal("needed", t.Status(@"Album\song.m4a"));
      Assert.Empty(Directory.EnumerateFiles(cache.Path));
    }
  }
}

public class SettingsTests
{
  [Fact]
  public async Task SettingsAreSavedAndReadBack()
  {
    using var dir = new TempDir();
    var settings = new Settings(dir["settings.json"]);
    Assert.Null(settings.GetString("musicDir"));
    await settings.Set("musicDir", @"D:\Music");
    await settings.Set("cdAutoRip", true);
    var again = new Settings(dir["settings.json"]);
    Assert.Equal(@"D:\Music", again.GetString("musicDir"));
    Assert.True(again.Get("cdAutoRip").IsTrue());
  }

  [Fact]
  public void FoldersAreListedByNameLeavingOutSystemOnes()
  {
    using var dir = new TempDir();
    foreach (var name in new[] { "b", "A", ".hidden", "$Recycle", "System Volume Information" }) Directory.CreateDirectory(dir[name]);
    File.WriteAllText(dir["file.txt"], "");
    var listed = System.Text.Json.JsonSerializer.SerializeToNode(Settings.ListFolders(dir.Path + "\\"))!;
    Assert.Equal(dir.Path, listed["path"].Str());
    Assert.Equal(Path.GetDirectoryName(dir.Path), listed["parent"].Str());
    Assert.Equal(["A", "b"], listed["folders"]!.AsArray().Select(f => f!["name"].Str()));

    var drives = System.Text.Json.JsonSerializer.SerializeToNode(Settings.ListFolders(""))!;
    Assert.Contains(drives["folders"]!.AsArray(), d => d!["path"].Str() == @"C:\");
    var root = System.Text.Json.JsonSerializer.SerializeToNode(Settings.ListFolders(@"C:\"))!;
    Assert.Equal("", root["parent"].Str());
  }

  [Fact]
  public void DataLivesInLocalAppDataUnlessAFolderIsChosen()
  {
    var env = new Dictionary<string, string?> { ["LOCALAPPDATA"] = @"C:\Users\x\AppData\Local" };
    var normal = AppPaths.From(k => env.GetValueOrDefault(k));
    Assert.Equal(@"C:\Users\x\AppData\Local\Audio Central\data", normal.DataDir);
    Assert.Equal(@"C:\Users\x\AppData\Local\Audio Central\settings.json", normal.SettingsFile);

    env["AUDIO_CENTRAL_HOME"] = @"C:\test-home";
    env["CACHE_DIR"] = @"C:\elsewhere";
    var chosen = AppPaths.From(k => env.GetValueOrDefault(k));
    Assert.Equal(@"C:\test-home\data", chosen.DataDir);
    Assert.Equal(@"C:\elsewhere", chosen.CacheDir);
  }
}

public partial class DocsTests
{
  [GeneratedRegex("""app\.Map(Get|Post|Patch|Put|Delete)\("([^"]+)"|app\.MapMethods\("([^"]+)", \["(GET)""")]
  private static partial Regex ServerRoute();

  [GeneratedRegex(@"\b(GET|POST|PATCH|PUT|DELETE) (/[^\s`?|]+)")]
  private static partial Regex DocumentedRoute();

  static string RepoFile(params string[] parts)
  {
    for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
    {
      if (File.Exists(Path.Combine(dir.FullName, "docs", "API.md"))) return Path.Combine([dir.FullName, .. parts]);
    }
    throw new FileNotFoundException("Can't find the repository");
  }

  // "GET /api/library" from app.MapGet("/api/library", ...). {id} is written :id in
  // the docs, and {**file} is <path>.
  [Fact]
  public void EveryRouteIsDescribedInTheApiDocs()
  {
    var server = File.ReadAllText(RepoFile("server", "AudioCentral.Server", "Program.cs"));
    var docs = File.ReadAllText(RepoFile("docs", "API.md"));
    var routes = ServerRoute().Matches(server).Select(m =>
    {
      var method = (m.Groups[1].Success ? m.Groups[1].Value : m.Groups[4].Value).ToUpperInvariant();
      var route = m.Groups[2].Success ? m.Groups[2].Value : m.Groups[3].Value;
      route = Regex.Replace(route.Replace("{**file}", "<path>"), @"\{(\w+)\}", ":$1");
      return $"{method} {route}";
    }).ToHashSet();
    var documented = DocumentedRoute().Matches(docs).Select(m => $"{m.Groups[1].Value} {m.Groups[2].Value}").ToHashSet();
    Assert.NotEmpty(routes);
    var missing = routes.Where(r => !documented.Contains(r)).ToList();
    Assert.True(missing.Count == 0, $"Describe these in docs/API.md: {string.Join(", ", missing)}");
  }
}
