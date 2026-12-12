// The API as a page sees it: the real program, started on a spare port with throwaway
// folders, a silent output and no CD drive.

using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;

namespace AudioCentral.Tests;

// One running server, shared by the tests below.
public sealed class RunningServer : IAsyncLifetime
{
  public const string Folder = "Test Artist - Test Album";
  public const string Song = Folder + @"\01 First.wav";

  readonly TempDir home = new();
  readonly StringBuilder output = new();
  Process? process;

  public TempDir Music { get; } = new();
  public int Port { get; private set; }
  public HttpClient Http { get; private set; } = new();

  public async Task InitializeAsync()
  {
    Audio.WriteWav(Music[Folder, "01 First.wav"], seconds: 1);
    Audio.WriteWav(Music[Folder, "02 Second.wav"], seconds: 1);
    File.WriteAllText(Music["private.txt"], "not music");

    Port = SparePort();
    Http = new HttpClient { BaseAddress = new Uri($"http://localhost:{Port}") };
    var info = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, "AudioCentral.exe"))
    {
      UseShellExecute = false,
      RedirectStandardOutput = true,
      RedirectStandardError = true,
    };
    foreach (var name in new[] { "DATA_DIR", "CACHE_DIR", "SETTINGS_FILE", "AUDIO_CENTRAL_PUBLIC" }) info.Environment.Remove(name);
    info.Environment["PORT"] = Port.ToString();
    info.Environment["AUDIO_CENTRAL_HOME"] = home.Path;
    info.Environment["MUSIC_DIR"] = Music.Path;
    info.Environment["CD_RIPPING"] = "off";
    info.Environment["HOST_PLAYBACK"] = "silent";
    info.Environment["TRAY"] = "off";
    info.Environment["UPDATES"] = "off";
    process = Process.Start(info)!;
    process.OutputDataReceived += (_, e) => Heard(e.Data);
    process.ErrorDataReceived += (_, e) => Heard(e.Data);
    process.BeginOutputReadLine();
    process.BeginErrorReadLine();

    var clock = Stopwatch.StartNew();
    while (true)
    {
      try
      {
        using var answer = await Http.GetAsync("/api/settings");
        if (answer.IsSuccessStatusCode) return;
      }
      catch (HttpRequestException)
      {
        // Not listening yet.
      }
      if (process.HasExited || clock.Elapsed > TimeSpan.FromSeconds(30))
      {
        // xUnit doesn't tidy up after a start that failed.
        await DisposeAsync();
        lock (output) throw new InvalidOperationException($"The server didn't start:\n{output}");
      }
      await Task.Delay(50);
    }
  }

  void Heard(string? line)
  {
    lock (output) output.AppendLine(line);
  }

  static int SparePort()
  {
    using var listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    return ((IPEndPoint)listener.LocalEndpoint).Port;
  }

  public Task DisposeAsync()
  {
    Http.Dispose();
    if (process is not null)
    {
      if (!process.HasExited) process.Kill(entireProcessTree: true);
      process.WaitForExit();
      process.Dispose();
    }
    home.Dispose();
    Music.Dispose();
    return Task.CompletedTask;
  }
}

public class HttpTests(RunningServer server) : IClassFixture<RunningServer>
{
  static readonly string SongUrl = "/music/" + string.Join('/', RunningServer.Song.Split('\\').Select(Uri.EscapeDataString));

  HttpClient Http => server.Http;

  static async Task<JsonNode> Read(HttpResponseMessage answer, HttpStatusCode expected = HttpStatusCode.OK)
  {
    var text = await answer.Content.ReadAsStringAsync();
    Assert.True(answer.StatusCode == expected, $"{(int)answer.StatusCode} instead of {(int)expected}: {text}");
    return JsonNode.Parse(text)!;
  }

  async Task<JsonNode> Get(string url) => await Read(await Http.GetAsync(url));
  async Task<JsonNode> Post(string url, object body, HttpStatusCode expected = HttpStatusCode.OK) =>
    await Read(await Http.PostAsJsonAsync(url, body), expected);

  [Fact]
  public async Task TheWebAppIsServed()
  {
    var answer = await Http.GetAsync("/");
    Assert.Equal("text/html", answer.Content.Headers.ContentType?.MediaType);
    Assert.Contains("js/core.js", await answer.Content.ReadAsStringAsync());
  }

  [Fact]
  public async Task TheLibraryListsAlbumsAndTheirSongs()
  {
    var album = Assert.Single((await Get("/api/library"))["albums"]!.AsArray())!;
    Assert.Equal("Test Album", album["album"].Str());
    Assert.Equal("Test Artist", album["artist"].Str());
    Assert.Equal(RunningServer.Folder, album["folder"].Str());
    Assert.Equal(2, album["tracks"]!.AsArray().Count);
    Assert.Equal(RunningServer.Song, album["tracks"]![0]!["path"].Str());
  }

  [Fact]
  public async Task PartOfASongCanBeFetchedForSeeking()
  {
    var whole = await Http.GetByteArrayAsync(SongUrl);
    Assert.Equal(await File.ReadAllBytesAsync(server.Music[RunningServer.Folder, "01 First.wav"]), whole);

    using var request = new HttpRequestMessage(HttpMethod.Get, SongUrl);
    request.Headers.Range = new RangeHeaderValue(100, 199);
    using var part = await Http.SendAsync(request);
    Assert.Equal(HttpStatusCode.PartialContent, part.StatusCode);
    Assert.Equal("audio/wav", part.Content.Headers.ContentType?.MediaType);
    Assert.Equal($"bytes 100-199/{whole.Length}", part.Content.Headers.ContentRange?.ToString());
    Assert.Equal(whole[100..200], await part.Content.ReadAsByteArrayAsync());
  }

  [Theory]
  [InlineData("/music/private.txt")]
  [InlineData("/music/..%5C..%5Csecret.wav")]
  [InlineData("/music/missing.wav")]
  [InlineData("/stream/missing.m4a")]
  public async Task OnlySongsInTheMusicFolderAreServed(string url)
  {
    Assert.Equal(HttpStatusCode.NotFound, (await Http.GetAsync(url)).StatusCode);
  }

  [Fact]
  public async Task APlaylistIsMadeChangedAndDeleted()
  {
    var song = new { path = RunningServer.Song, title = "First", artist = "Test Artist", album = "Test Album" };
    var id = (await Post("/api/playlists", new { name = "Party" }))["id"].Str();
    Assert.Equal(1, (int)(await Post($"/api/playlists/{id}/tracks", new { tracks = new[] { song } }))["added"]!);
    // The same song isn't added twice.
    Assert.Equal(0, (int)(await Post($"/api/playlists/{id}/tracks", new { tracks = new[] { song } }))["added"]!);
    await Read(await Http.PatchAsJsonAsync($"/api/playlists/{id}", new { name = "Quiet" }));

    async Task<JsonNode?> Find() => (await Get("/api/playlists"))["playlists"]!.AsArray().FirstOrDefault(p => p!["id"].Str() == id);
    var saved = await Find();
    Assert.Equal("Quiet", saved?["name"].Str());
    Assert.Equal(RunningServer.Song, Assert.Single(saved!["tracks"]!.AsArray())!["path"].Str());

    await Read(await Http.DeleteAsync($"/api/playlists/{id}"));
    Assert.Null(await Find());
  }

  [Fact]
  public async Task ProblemsAreAnsweredWithAnError()
  {
    Assert.Equal("A playlist needs a name", (await Post("/api/playlists", new { name = " " }, HttpStatusCode.BadRequest))["error"].Str());
    Assert.Equal("No such playlist", (await Read(await Http.DeleteAsync("/api/playlists/0123456789ab"), HttpStatusCode.NotFound))["error"].Str());
  }

  [Fact]
  public async Task OpenPagesHearAboutChanges()
  {
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
    using var events = new StreamReader(await Http.GetStreamAsync("/api/events?id=test-page&name=Test&kind=computer", timeout.Token));
    async Task WaitFor(string name)
    {
      while (await events.ReadLineAsync(timeout.Token) != $"event: {name}") { }
    }
    await WaitFor("hello");
    var id = (await Post("/api/playlists", new { name = "Heard" }))["id"].Str();
    await WaitFor("playlists-changed");
    await Http.DeleteAsync($"/api/playlists/{id}");
  }

  [Fact]
  public async Task ChangesFromOtherWebsitesAreRefused()
  {
    using var request = new HttpRequestMessage(HttpMethod.Post, "/api/cache/clear");
    request.Headers.Add("Origin", "https://evil.example");
    await Read(await Http.SendAsync(request), HttpStatusCode.Forbidden);
  }

  [Fact]
  public async Task SettingsAreForTheHostComputerOnly()
  {
    var here = await Get("/api/settings");
    Assert.True(here["isHost"].IsTrue());
    Assert.Equal(server.Music.Path, here["musicDir"].Str());

    // Using the computer's address on the network looks like another device.
    var address = Dns.GetHostAddresses(Dns.GetHostName(), AddressFamily.InterNetwork).FirstOrDefault(a => !IPAddress.IsLoopback(a));
    if (address is null) return;   // not on a network
    using var elsewhere = new HttpClient { BaseAddress = new Uri($"http://{address}:{server.Port}") };
    var there = await Read(await elsewhere.GetAsync("/api/settings"));
    Assert.False(there["isHost"].IsTrue());
    Assert.Null(there["musicDir"]);
    foreach (var url in new[] { "/api/folders", "/api/backups", $"/api/albums/tags?folder={Uri.EscapeDataString(RunningServer.Folder)}" })
    {
      await Read(await elsewhere.GetAsync(url), HttpStatusCode.Forbidden);
    }
    foreach (var url in new[] { "/api/settings", "/api/library/rescan", "/api/cache/clear", "/api/art/cover", "/api/albums/tags", "/api/backups/restore", "/api/cd/options", "/api/update/check", "/api/update/install" })
    {
      await Read(await elsewhere.PostAsJsonAsync(url, new { }), HttpStatusCode.Forbidden);
    }
  }

  [Fact]
  public async Task TheComputerPlaysASong()
  {
    var state = await Post("/api/host/play", new { queue = new[] { new { path = RunningServer.Song, title = "First" } }, index = 0 });
    Assert.Equal(RunningServer.Song, state["track"]?["path"].Str());
    state = await Post("/api/host/stop", new { });
    Assert.False(state["playing"].IsTrue());
  }
}
