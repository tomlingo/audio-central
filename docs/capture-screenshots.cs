// Takes the README's screenshots and preview animation from a running Audio Central.
//
//   dotnet run docs\capture-screenshots.cs [http://localhost:3000] [shot names...]
//
// Drives Microsoft Edge (or Chrome) without a window through its DevTools protocol.
// Pictures go to docs\images\. The phones picture and the animation need ffmpeg on the
// PATH. Use a copy of your data (AUDIO_CENTRAL_HOME) if you don't want the
// screenshots' plays counted.

#:property PublishAot=false

using System.Diagnostics;
using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;

const int DebugPort = 9333;
const string IphoneAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

var output = Path.Combine((string)AppContext.GetData("EntryPointFileDirectoryPath")!, "images");
var address = (args.FirstOrDefault() ?? "http://localhost:3000").TrimEnd('/');
var only = args.Skip(1).ToList();
using var socket = new ClientWebSocket();
var lastId = 0;

// ---- The pictures ----

var shots = new (string Name, Func<Task> Take)[]
{
  // The carousel: an artist's album open, with its songs, one playing.
  ("hero", async () =>
  {
    await Viewport(1440, 900);
    await Open(("layout", "carousel"), ("tab", "albums"), ("deviceName", "Living room PC"));
    await Key("ArrowRight", 600);   // Artists
    await Key("Enter", 900);
    await OpenGroupNamed("Khruangbin");
    await Key("Enter", 1200);       // the album's songs
    await PlayAlbum("Khruangbin - Mordechai (2020)", song: 2);
    await Run("stopSongKeys()");
    await Shot("carousel");
  }),

  // Browsing in levels: the choices at the top.
  ("browse", async () =>
  {
    await Viewport(1440, 900);
    await Open(("layout", "carousel"), ("tab", "albums"));
    await Key("ArrowRight", 800);
    await Shot("browse");
  }),

  // Home's shelves.
  ("home", async () =>
  {
    await Viewport(1440, 900);
    await Open(("layout", "grid"), ("tab", "home"));
    await Shot("home");
  }),

  // The grid, with an album playing.
  ("grid", async () =>
  {
    await Viewport(1440, 900);
    await Open(("layout", "grid"), ("tab", "albums"));
    await PlayAlbum("DARKSIDE - Psychic (2013)", song: 1, at: 138);
    await Run("""
      const a = browse.albums.find(x => x.album.folder === 'DARKSIDE - Psychic (2013)');
      setItemOpen(a.details, false, { animate: false });
      window.scrollTo(0, 0);
      """);
    await Task.Delay(1000);
    await Shot("grid");
  }),

  // The full-screen player.
  ("player", async () =>
  {
    await Viewport(1440, 900);
    await Open(("layout", "grid"), ("tab", "albums"));
    await PlayAlbum("DARKSIDE - Psychic (2013)", song: 1, at: 138, full: true);
    await Run("fullPlayer.el?.classList.remove('idle'); document.documentElement.classList.remove('fp-idle');");
    await Shot("player");
  }),

  // Phones: the albums, an album, and the player, side by side.
  ("phones", async () =>
  {
    const string album = "Buena Vista Social Club - Buena Vista Social Club (1997)";
    await Viewport(390, 844, scale: 2, phone: true);
    await Open(("layout", "list"), ("tab", "home"));
    var a = await Shot("phone-home");
    await Open(("layout", "list"), ("tab", "albums"));
    await Run($$"""
      const a = browse.albums.find(x => x.album.folder === {{Quote(album)}});
      openOnly(a.details, { animate: false });
      a.details.scrollIntoView({ block: 'start' });
      """);
    await Task.Delay(1200);
    var b = await Shot("phone-album");
    await PlayAlbum(album, at: 64, full: true);
    var c = await Shot("phone-player");
    // Side by side on the page's own background, with a gap between.
    const string pad = "pad=iw+80:ih+80:40:40:color=0x2c2f35";
    await Ffmpeg("-i", a, "-i", b, "-i", c,
      "-filter_complex", $"[0]{pad}[a];[1]{pad}[b];[2]{pad}[c];[a][b][c]hstack=3,scale=iw/2:-1",
      "-q:v", "3", Path.Combine(output, "phones.jpg"));
    foreach (var file in new[] { a, b, c }) File.Delete(file);
    Console.WriteLine(@"  docs\images\phones.jpg");
  }),

  // A short animation of browsing the carousel with the keyboard.
  ("preview", async () =>
  {
    await Viewport(1280, 800);
    await Open(("layout", "carousel"), ("tab", "albums"));
    var frames = Directory.CreateTempSubdirectory("ac-frames-").FullName;
    var n = 0;
    async Task Record(int ms)
    {
      var clock = Stopwatch.StartNew();
      while (clock.ElapsedMilliseconds < ms)
      {
        var frame = Stopwatch.StartNew();
        await File.WriteAllBytesAsync(Path.Combine(frames, $"f{n++:0000}.png"), await Capture("png"));
        await Task.Delay((int)Math.Max(0, 100 - frame.ElapsedMilliseconds));   // about 10 a second
      }
    }
    await Record(800);
    foreach (var (key, hold) in new[]
    {
      ("ArrowRight", 900), ("Enter", 1300), ("ArrowRight", 700), ("ArrowRight", 700), ("ArrowRight", 900),
      ("Enter", 1400), ("Enter", 1600), ("ArrowDown", 500), ("ArrowDown", 500), ("ArrowDown", 900), ("Escape", 1200), ("ArrowUp", 1300),
    })
    {
      await Key(key);
      await Record(hold);
    }
    var gif = Path.Combine(output, "preview.gif");
    await Ffmpeg("-framerate", "10", "-i", Path.Combine(frames, "f%04d.png"),
      "-vf", "scale=880:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=160:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
      "-loop", "0", gif);
    Directory.Delete(frames, recursive: true);
    Console.WriteLine($@"  docs\images\preview.gif ({new FileInfo(gif).Length / 1048576.0:0.0} MB, {n} frames)");
  }),
};

// ---- Go ----

if (only.Except(shots.Select(s => s.Name)).ToList() is { Count: > 0 } unknown)
{
  Console.Error.WriteLine($"No picture called {string.Join(", ", unknown)}. There are: {string.Join(", ", shots.Select(s => s.Name))}");
  return 1;
}
Directory.CreateDirectory(output);
var profile = Directory.CreateTempSubdirectory("ac-shots-").FullName;
using var browser = Process.Start(FindBrowser(),
[
  "--headless=new", $"--remote-debugging-port={DebugPort}", $"--user-data-dir={profile}",
  "--autoplay-policy=no-user-gesture-required", "--hide-scrollbars", "--no-first-run",
  "--force-color-profile=srgb", "about:blank",
]);
try
{
  await socket.ConnectAsync(new Uri(await PageSocket()), default);
  await Send("Page.enable");
  await Send("Runtime.enable");
  foreach (var (name, take) in shots)
  {
    if (only.Count > 0 && !only.Contains(name)) continue;
    Console.WriteLine(name);
    await take();
  }
}
finally
{
  browser.Kill(entireProcessTree: true);
  await Task.Delay(500);
  try { Directory.Delete(profile, recursive: true); } catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
}
return 0;

// ---- The browser ----

// Microsoft Edge, which every Windows computer has, or Google Chrome.
static string FindBrowser() => new[]
{
  @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
  @"C:\Program Files\Google\Chrome\Application\chrome.exe",
}.FirstOrDefault(File.Exists) ?? throw new FileNotFoundException("Needs Microsoft Edge or Google Chrome");

static async Task<string> PageSocket()
{
  using var http = new HttpClient();
  for (var i = 0; i < 50; i++)
  {
    try
    {
      var pages = await http.GetFromJsonAsync<JsonArray>($"http://127.0.0.1:{DebugPort}/json/list");
      if (pages?.FirstOrDefault(p => (string?)p!["type"] == "page") is JsonNode page) return (string)page["webSocketDebuggerUrl"]!;
    }
    catch (HttpRequestException)
    {
      // Not up yet.
    }
    await Task.Delay(200);
  }
  throw new TimeoutException("The browser did not start");
}

// One request at a time: sends it, and reads until its answer (events are skipped).
async Task<JsonNode> Send(string method, object? parameters = null)
{
  var id = ++lastId;
  await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new { id, method, @params = parameters ?? new { } }), WebSocketMessageType.Text, true, default);
  var buffer = new byte[64 * 1024];
  while (true)
  {
    using var message = new MemoryStream();
    WebSocketReceiveResult part;
    do
    {
      part = await socket.ReceiveAsync(buffer, default);
      if (part.MessageType == WebSocketMessageType.Close) throw new IOException("The browser closed");
      message.Write(buffer, 0, part.Count);
    } while (!part.EndOfMessage);
    var answer = JsonNode.Parse(message.ToArray())!;
    if ((int?)answer["id"] != id) continue;
    if (answer["error"] is JsonNode error) throw new InvalidOperationException($"{method}: {error["message"]}");
    return answer["result"]!;
  }
}

static async Task Ffmpeg(params string[] arguments)
{
  using var process = Process.Start("ffmpeg", ["-y", "-loglevel", "error", .. arguments]);
  await process.WaitForExitAsync();
  if (process.ExitCode != 0) throw new InvalidOperationException("ffmpeg failed");
}

// ---- Helpers on the page ----

static string Quote(string text) => JsonSerializer.Serialize(text);

// Runs code in the page (its own functions are all there: setTab, setLayout...).
async Task<JsonNode?> Run(string code)
{
  var r = await Send("Runtime.evaluate", new { expression = $"(async () => {{ {code}\n }})()", awaitPromise = true, returnByValue = true });
  if (r["exceptionDetails"] is JsonNode problem)
  {
    throw new InvalidOperationException((string?)problem["exception"]?["description"] ?? (string?)problem["text"]);
  }
  return r["result"]?["value"];
}

async Task Viewport(int width, int height, int scale = 1, bool phone = false)
{
  await Send("Emulation.setDeviceMetricsOverride", new { width, height, deviceScaleFactor = scale, mobile = phone });
  await Send("Emulation.setTouchEmulationEnabled", phone ? new { enabled = true, maxTouchPoints = 5 } : new { enabled = false });
  await Send("Emulation.setUserAgentOverride", new { userAgent = phone ? IphoneAgent : "" });
}

// Opens the app fresh with these remembered choices (layout, tab...).
async Task Open(params (string Name, string Value)[] choices)
{
  await Send("Page.navigate", new { url = $"{address}/" });
  await Task.Delay(800);
  await Run("localStorage.clear(); " + string.Concat(choices.Select(c => $"localStorage.setItem({Quote(c.Name)}, {Quote(c.Value)});")));
  await Send("Page.navigate", new { url = $"{address}/" });
  // Ready once the library and playlists have drawn.
  for (var i = 0; i < 60; i++)
  {
    if ((bool?)await Run("return document.querySelectorAll('#library > details.album').length > 0 && typeof connectEvents === 'function'") == true) break;
    await Task.Delay(250);
  }
  await Task.Delay(1200);
}

async Task<byte[]> Capture(string format) => Convert.FromBase64String((string)(await Send("Page.captureScreenshot",
  format == "jpeg" ? new { format, quality = 88 } : new { format }))["data"]!);

async Task<string> Shot(string name)
{
  var file = Path.Combine(output, $"{name}.jpg");
  await File.WriteAllBytesAsync(file, await Capture("jpeg"));
  Console.WriteLine($@"  docs\images\{name}.jpg");
  return file;
}

async Task Key(string key, int wait = 0)
{
  await Run($$"""
    document.activeElement?.blur();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: {{Quote(key)}}, bubbles: true, cancelable: true }));
    """);
  await Task.Delay(wait);
}

// In the carousel: go to the artist (or genre...) named, and open it.
async Task OpenGroupNamed(string name)
{
  await Run($$"""
    const cards = [...browse.groupList.querySelectorAll('.carousel-card')];
    const at = cards.findIndex(c => c.textContent.startsWith({{Quote(name)}}));
    if (at < 0) throw new Error('No group named ' + {{Quote(name)}});
    setCarouselFocus(browse.groupList, at);
    """);
  await Task.Delay(700);
  await Key("Enter", 900);
}

// Starts an album (by its folder) playing, then pauses a little way in.
async Task PlayAlbum(string folder, int song = 0, int at = 75, bool full = false)
{
  await Run($$"""
    const a = browse.albums.find(x => x.album.folder === {{Quote(folder)}});
    // Songs are drawn when their album opens.
    if (!a.details.open) openOnly(a.details, { animate: false });
    await new Promise(r => setTimeout(r, 300));
    const rows = songsByPath.get(a.album.tracks[{{song}}].path).rows;
    rows[0].querySelector('.play-btn').click();
    await new Promise(r => setTimeout(r, 1500));
    audio.currentTime = {{at}};
    await new Promise(r => setTimeout(r, 400));
    audio.pause();
    setFullPlayer({{(full ? "true" : "false")}});
    """);
  await Task.Delay(800);
}
