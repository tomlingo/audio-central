// Watches the CD drive on the host, identifies audio CDs with MusicBrainz, and rips
// them into the music folder as AAC or FLAC, with tags and cover art.
//
// The audio is read straight from the drive (see CdDrive) and encoded as it's read,
// one track at a time, so there's no temporary copy of the disc. FLAC is encoded here
// (see FlacEncoder); AAC by ffmpeg, as Windows' own AAC encoder stops at 192 kbps.
// Tags and the cover are then written with TagLib#.

using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using AudioCentral.Audio;
using AudioCentral.Library;

namespace AudioCentral.Cd;

public sealed record CdFormat(string Ext, string Label, bool NeedsFfmpeg);

public sealed class CdTrack
{
  public int Number { get; init; }
  public string Title { get; set; } = "";
  public string? Artist { get; set; }
  public int StartSector { get; init; }
  public int EndSector { get; init; }
  public double Start => (double)StartSector / CdToc.SectorsPerSecond;
  public double End => (double)EndSector / CdToc.SectorsPerSecond;
  public double Duration => (double)(EndSector - StartSector) / CdToc.SectorsPerSecond;
}

public sealed class CdDisc
{
  public required string DiscId { get; init; }
  public required CdToc Toc { get; init; }
  public bool Identified { get; set; }
  public string Artist { get; set; } = "Unknown Artist";
  public string Album { get; set; } = "";
  public string? Year { get; set; }
  public string? ReleaseId { get; set; }
  public string? ReleaseGroupId { get; set; }
  public int? DiscNumber { get; set; }
  public int? DiscTotal { get; set; }
  public required List<CdTrack> Tracks { get; init; }
}

public sealed partial class CdRipper : IDisposable
{
  public static readonly IReadOnlyDictionary<string, CdFormat> Formats = new Dictionary<string, CdFormat>
  {
    ["aac"] = new(".m4a", "AAC 256 kbps", NeedsFfmpeg: true),
    ["flac"] = new(".flac", "FLAC (lossless)", NeedsFfmpeg: false),
  };

  // The formats this computer can rip to: AAC needs ffmpeg.
  IEnumerable<KeyValuePair<string, CdFormat>> Available => Formats.Where(f => ffmpeg is not null || !f.Value.NeedsFfmpeg);

  static readonly TimeSpan LookupTimeout = TimeSpan.FromSeconds(15);
  static readonly TimeSpan PollEvery = TimeSpan.FromSeconds(4);

  readonly string? ffmpeg;
  readonly Func<string> musicDir;
  readonly Settings settings;
  readonly Action<object> onChange;
  readonly Action<string> onRipped;
  readonly Func<string?> findDrive;
  readonly Func<string, ICdDrive> openDrive;
  readonly HttpClient http;
  readonly Lock gate = new();
  readonly SemaphoreSlim pollTurn = new(1, 1);
  readonly HashSet<string> rippedDiscIds = [];   // auto-rip each disc only once per server run
  readonly Timer? timer;

  ICdDrive? drive;
  string status;
  string message = "";
  CdDisc? disc;
  uint? mediaChanges;     // the drive's count of disc changes, to notice a new disc cheaply
  string? discSignature;
  Rip? rip;
  Process? proc;

  sealed class Rip(int total, string folder)
  {
    public string Phase { get; set; } = "ripping";
    public int Track { get; set; }
    public int Total { get; } = total;
    public int Percent { get; set; }
    public string Folder { get; } = folder;
    public volatile bool Cancelled;
  }

  public bool Supported { get; }
  public string Status => status;

  // findDrive/openDrive/http are for tests; by default the computer's own drive and
  // MusicBrainz are used. poll: whether to watch the drive on a timer.
  public CdRipper(string? ffmpegPath, Func<string> getMusicDir, Settings settings, Action<object> onChange, Action<string> onRipped,
    Func<string?>? findDrive = null, Func<string, ICdDrive>? openDrive = null, HttpClient? http = null, bool poll = true)
  {
    ffmpeg = ffmpegPath;
    musicDir = getMusicDir;
    this.settings = settings;
    this.onChange = onChange;
    this.onRipped = onRipped;
    this.findDrive = findDrive ?? CdDrives.Find;
    this.openDrive = openDrive ?? (name => new WindowsCdDrive(name));
    this.http = http ?? MakeClient();
    // CD_RIPPING=off turns CD handling off, e.g. for a second copy of the server that
    // shouldn't touch the drive.
    Supported = !string.Equals(Environment.GetEnvironmentVariable("CD_RIPPING"), "off", StringComparison.OrdinalIgnoreCase);
    status = Supported ? "no-drive" : "unsupported";
    if (Supported && poll) timer = new Timer(_ => _ = Poll(), null, TimeSpan.Zero, PollEvery);
  }

  static HttpClient MakeClient()
  {
    var client = new HttpClient { Timeout = LookupTimeout };
    client.DefaultRequestHeaders.UserAgent.ParseAdd(AppVersion.UserAgent);
    return client;
  }

  public (string Format, bool AutoRip, bool Eject) Options()
  {
    var format = settings.GetString("cdFormat");
    var auto = settings.Get("cdAutoRip");
    var available = Available.Select(f => f.Key).ToList();
    return (format is not null && available.Contains(format) ? format : available[0], Truthy(auto), !settings.Get("cdEject").IsFalse());
  }

  // As JavaScript's Boolean(): settings written by hand may hold any kind of value.
  static bool Truthy(JsonNode? v) => v switch
  {
    null => false,
    JsonValue x when x.TryGetValue(out bool b) => b,
    JsonValue x when x.Num() is double d => d != 0,
    JsonValue x when x.TryGetValue(out string? s) => s.Length > 0,
    _ => true,
  };

  public async Task SetOptions(JsonNode? format, JsonNode? autoRip, JsonNode? eject)
  {
    if (format is not null)
    {
      if (format is not JsonValue f || !f.TryGetValue(out string? name) || !Formats.ContainsKey(name)) throw new ArgumentException("Unknown format");
      if (!Available.Any(a => a.Key == name)) throw new ArgumentException($"{Formats[name].Label} needs ffmpeg, which isn't installed");
      await settings.Set("cdFormat", name);
    }
    if (autoRip is not null) await settings.Set("cdAutoRip", Truthy(autoRip));
    if (eject is not null) await settings.Set("cdEject", Truthy(eject));
    Changed();
    if (Options().AutoRip) MaybeAutoRip();
  }

  public object State()
  {
    lock (gate)
    {
      var (format, autoRip, eject) = Options();
      return new
      {
        supported = Supported,
        drive = drive?.Name,
        status,
        message,
        disc = disc is null ? null : DiscJson(disc),
        rip = rip is null ? null : new { phase = rip.Phase, track = rip.Track, total = rip.Total, percent = rip.Percent, folder = rip.Folder },
        options = new { format, autoRip, eject },
        formats = Available.ToDictionary(f => f.Key, f => f.Value.Label),
      };
    }
  }

  // Like the Node server: disc numbers are only given for identified discs.
  static JsonObject DiscJson(CdDisc d)
  {
    var o = new JsonObject
    {
      ["discId"] = d.DiscId, ["identified"] = d.Identified, ["artist"] = d.Artist, ["album"] = d.Album, ["year"] = d.Year,
      ["releaseId"] = d.ReleaseId, ["releaseGroupId"] = d.ReleaseGroupId,
      ["tracks"] = new JsonArray(d.Tracks.Select(t => (JsonNode)new JsonObject
      {
        ["number"] = t.Number, ["title"] = t.Title, ["artist"] = t.Artist, ["start"] = t.Start, ["end"] = t.End, ["duration"] = t.Duration,
      }).ToArray()),
    };
    if (d.Identified)
    {
      o["discNumber"] = d.DiscNumber;
      o["discTotal"] = d.DiscTotal;
    }
    return o;
  }

  void Changed()
  {
    try
    {
      onChange(State());
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Couldn't report the CD state: {e.Message}");
    }
  }

  void SetStatus(string to, string why = "")
  {
    lock (gate)
    {
      status = to;
      message = why;
    }
    Changed();
  }

  // ---- Finding the drive and noticing discs ----

  public async Task Poll()
  {
    if (!await pollTurn.WaitAsync(0)) return;
    try
    {
      if (status is "ripping" or "reading") return;
      if (drive is null)
      {
        var name = findDrive();
        if (name is null) return;
        drive = openDrive(name);
        Console.WriteLine($"CD drive: {drive.Name}");
        mediaChanges = null;
        discSignature = null;
        SetStatus("empty");
      }

      CdToc? toc;
      try
      {
        var changes = await Task.Run(drive.MediaChanges);
        if (changes is not null && changes == mediaChanges && discSignature is not null) return;
        mediaChanges = changes;
        toc = changes is null ? null : await Task.Run(drive.ReadToc);
      }
      catch (Exception e) when (findDrive() is null)
      {
        // The drive was unplugged.
        Console.WriteLine($"CD drive gone: {e.Message}");
        drive = null;
        disc = null;
        discSignature = null;
        SetStatus("no-drive");
        return;
      }
      catch (Exception e)
      {
        Console.Error.WriteLine($"CD drive: {e.Message}");
        toc = null;
      }

      var signature = toc?.Signature ?? "";
      if (signature == discSignature) return;
      discSignature = signature;
      if (toc is null)
      {
        disc = null;
        SetStatus("empty");
        return;
      }
      if (toc.AudioTracks().Count == 0)
      {
        disc = null;
        SetStatus("not-audio", "The disc in the drive is not an audio CD");
        return;
      }
      await ReadDisc(toc);
    }
    finally
    {
      pollTurn.Release();
    }
  }

  // ---- Identifying the disc ----

  async Task ReadDisc(CdToc toc)
  {
    disc = null;
    SetStatus("reading", "Reading the disc…");
    try
    {
      var found = await Identify(toc);
      lock (gate) disc = found;
      SetStatus("ready");
      MaybeAutoRip();
    }
    catch (Exception e)
    {
      SetStatus("error", $"Couldn't read the disc: {e.Message}");
    }
  }

  // Try the online lookup again for a disc that wasn't identified.
  public async Task LookUpAgain()
  {
    if (status != "ready" || disc is null || disc.Identified) return;
    SetStatus("reading", "Looking up the disc…");
    var found = await Identify(disc.Toc);
    lock (gate) disc = found;
    SetStatus("ready", found.Identified ? "" : "Still not found online");
  }

  // MusicBrainz disc ID: a SHA-1 of the track layout, in MusicBrainz' base64 variant.
  // Track positions are in CD sectors (75 per second), counted from the 2-second lead-in.
  public static (string DiscId, string TocParam) DiscId(CdToc toc)
  {
    var audio = toc.AudioTracks();
    var offsets = audio.Select(t => t.Start + 150).ToList();
    var leadOut = audio[^1].End + 150;
    var text = new StringBuilder();
    text.Append($"{1:X2}{audio.Count:X2}{leadOut:X8}");
    for (var i = 0; i < 99; i++) text.Append($"{(i < offsets.Count ? offsets[i] : 0):X8}");
    var id = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(text.ToString())))
      .Replace('+', '.').Replace('/', '_').Replace('=', '-');
    return (id, string.Join("+", new[] { 1, audio.Count, leadOut }.Concat(offsets)));
  }

  public async Task<CdDisc> Identify(CdToc toc)
  {
    var (discId, tocParam) = DiscId(toc);
    var tracks = toc.AudioTracks().Select((t, i) => new CdTrack
    {
      Number = i + 1, Title = $"Track {i + 1:00}", StartSector = t.Start, EndSector = t.End,
    }).ToList();
    var found = new CdDisc { DiscId = discId, Toc = toc, Album = $"Unknown Album {discId[..6]}", Tracks = tracks };

    try
    {
      var url = $"https://musicbrainz.org/ws/2/discid/{Uri.EscapeDataString(discId)}?toc={tocParam}&inc=recordings+artist-credits+release-groups&fmt=json";
      // MusicBrainz answers 503 when it's busy or we asked too soon; wait and retry.
      HttpResponseMessage? res = null;
      foreach (var wait in new[] { 0, 1500, 3000, 6000 })
      {
        if (wait > 0) await Task.Delay(wait);
        res?.Dispose();
        using var req = new HttpRequestMessage(HttpMethod.Get, url);
        req.Headers.Accept.ParseAdd("application/json");
        res = await http.SendAsync(req);
        if ((int)res.StatusCode != 503) break;
      }
      using (res)
      {
        if (!res!.IsSuccessStatusCode) throw new HttpRequestException($"MusicBrainz returned {(int)res.StatusCode}");
        var data = JsonNode.Parse(await res.Content.ReadAsStringAsync());
        ApplyRelease(found, data);
      }
      Console.WriteLine(found.Identified
        ? $"CD: {found.Artist} - {found.Album} ({tracks.Count} tracks)"
        : $"CD: not found on MusicBrainz (disc ID {discId})");
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"CD lookup failed: {e.Message}");
    }
    return found;
  }

  static string Credit(JsonNode? credits) =>
    string.Concat((credits as JsonArray ?? []).Select(a => a?["name"].Text() + a?["joinphrase"].Text()));

  // Takes the first release with a disc of the right number of tracks.
  internal static void ApplyRelease(CdDisc d, JsonNode? data)
  {
    var count = d.Tracks.Count;
    bool Fits(JsonNode? m) => m?["track-count"].Num() == count;
    var release = (data?["releases"] as JsonArray ?? []).FirstOrDefault(r => (r?["media"] as JsonArray ?? []).Any(Fits));
    if (release is null) return;
    var media = release["media"]!.AsArray();
    var medium = media.FirstOrDefault(m => (m?["discs"] as JsonArray ?? []).Any(x => x?["id"].Text() == d.DiscId)) ?? media.First(Fits);
    d.Identified = true;
    d.Artist = NonEmpty(Credit(release["artist-credit"])) ?? d.Artist;
    d.Album = NonEmpty(release["title"].Text()) ?? d.Album;
    var date = release["date"].Text();
    d.Year = NonEmpty(date.Length >= 4 ? date[..4] : date);
    d.ReleaseId = release["id"].Str();
    d.ReleaseGroupId = release["release-group"]?["id"].Str();
    d.DiscNumber = media.Count > 1 ? (int?)medium!["position"].Num() : null;
    d.DiscTotal = media.Count > 1 ? media.Count : null;
    var listed = medium!["tracks"] as JsonArray ?? [];
    for (var i = 0; i < listed.Count && i < d.Tracks.Count; i++)
    {
      var t = listed[i];
      d.Tracks[i].Title = NonEmpty(t?["title"].Text()) ?? d.Tracks[i].Title;
      var artist = Credit(t?["artist-credit"]);
      d.Tracks[i].Artist = artist.Length > 0 && artist != d.Artist ? artist : null;
    }
  }

  static string? NonEmpty(string? s) => string.IsNullOrEmpty(s) ? null : s;

  // ---- Ripping ----

  void MaybeAutoRip()
  {
    if (!Options().AutoRip || status != "ready" || disc is null) return;
    if (rippedDiscIds.Contains(disc.DiscId)) return;
    _ = Start().ContinueWith(_ => { });
  }

  string AlbumFolder(CdDisc d) =>
    Path.Combine(musicDir(), AlbumNames.SafeName($"{d.Artist} - {d.Album}{(d.Year is not null ? $" ({d.Year})" : "")}"));

  static string TrackFile(CdDisc d, CdTrack t, CdFormat format)
  {
    var number = t.Number.ToString().PadLeft(d.Tracks.Count >= 100 ? 3 : 2, '0');
    var discPrefix = d.DiscNumber is int n ? $"{n}-" : "";
    return $"{discPrefix}{number} {AlbumNames.SafeName(t.Title)}{format.Ext}";
  }

  // Checks a rip can start; throws InvalidOperationException (with what to tell the
  // user) when it can't. The rip itself carries on in the background.
  public Task Start()
  {
    CdDisc d;
    string folder;
    string formatName;
    bool eject;
    lock (gate)
    {
      if (status == "ripping") throw new InvalidOperationException("Already ripping");
      if (status != "ready" || disc is null) throw new InvalidOperationException("No audio CD ready to rip");
      d = disc;
      (formatName, _, eject) = Options();
      folder = AlbumFolder(d);
      rippedDiscIds.Add(d.DiscId);
      rip = new Rip(d.Tracks.Count, folder);
      status = "ripping";
      message = $"Ripping to {Formats[formatName].Label}";
    }
    Changed();
    return Task.Run(() => RipDisc(d, folder, Formats[formatName], eject));
  }

  async Task RipDisc(CdDisc d, string folder, CdFormat format, bool eject)
  {
    var r = rip!;
    try
    {
      Directory.CreateDirectory(folder);
      var cover = await SaveCover(d, folder);
      var todo = d.Tracks
        .Select(t => (Track: t, File: Path.Combine(folder, TrackFile(d, t, format))))
        .Where(x => !File.Exists(x.File))      // skip tracks ripped earlier
        .ToList();
      var totalSectors = todo.Sum(x => (long)(x.Track.EndSector - x.Track.StartSector));
      long doneSectors = 0;
      var lastUpdate = Stopwatch.StartNew();
      foreach (var (track, file) in todo)
      {
        if (r.Cancelled) break;
        r.Track = track.Number;
        Changed();
        await RipTrack(d, track, file, format, cover, r, sectors =>
        {
          doneSectors += sectors;
          r.Percent = totalSectors == 0 ? 100 : (int)Math.Clamp(Math.Round(doneSectors * 100.0 / totalSectors), 0, 100);
          if (lastUpdate.Elapsed.TotalSeconds >= 1)
          {
            lastUpdate.Restart();
            Changed();
          }
        });
      }

      if (r.Cancelled)
      {
        lock (gate) rip = null;
        SetStatus("ready", "Ripping cancelled");
        return;
      }
      Console.WriteLine($"CD: ripped {d.Artist} - {d.Album} to {folder}");
      lock (gate) rip = null;
      SetStatus("done", $"Ripped “{d.Album}” to {folder}");
      onRipped(folder);
      if (eject) Eject();
    }
    catch (Exception e)
    {
      var cancelled = r.Cancelled;
      lock (gate) rip = null;
      if (cancelled) SetStatus("ready", "Ripping cancelled");
      else
      {
        Console.Error.WriteLine($"CD: ripping failed: {e.Message}");
        SetStatus("error", $"Ripping failed: {e.Message}");
      }
      onRipped(folder);
    }
    finally
    {
      // Remove the album folder again if nothing was ripped into it.
      try
      {
        if (Directory.Exists(folder))
        {
          foreach (var part in Directory.EnumerateFiles(folder, "*.part")) await DeleteWhenFree(part);
        }
        if (Directory.Exists(folder) && Directory.EnumerateFileSystemEntries(folder).All(f => CoverName().IsMatch(Path.GetFileName(f))))
        {
          Directory.Delete(folder, recursive: true);
        }
      }
      catch
      {
        // Leave it.
      }
    }
  }

  [System.Text.RegularExpressions.GeneratedRegex(@"^cover\.(jpg|png)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)]
  private static partial System.Text.RegularExpressions.Regex CoverName();

  // Reads one track from the drive and encodes it as it goes, then tags it.
  async Task RipTrack(CdDisc d, CdTrack track, string file, CdFormat format, string? cover, Rip r, Action<int> progress)
  {
    var partial = file + ".part";
    try
    {
      if (format.NeedsFfmpeg) await EncodeWithFfmpeg(track, partial, r, progress);
      else EncodeFlac(track, partial, r, progress);
      if (r.Cancelled) throw new OperationCanceledException("cancelled");
      SongTags.WriteRipped(partial, format.Ext, new RippedTags(track.Title, track.Artist ?? d.Artist, d.Artist, d.Album,
        track.Number, d.Tracks.Count, d.Year, d.DiscNumber, d.DiscTotal, d.ReleaseId), cover);
      File.Move(partial, file);
    }
    catch
    {
      await DeleteWhenFree(partial);
      throw;
    }
  }

  // Deletes a file that may still be open for a moment: by ffmpeg just after it's
  // stopped, or by a virus scanner looking at the new file. Gives up after two seconds.
  static async Task DeleteWhenFree(string file)
  {
    for (var attempt = 1; ; attempt++)
    {
      try
      {
        File.Delete(file);
        return;
      }
      catch (Exception e) when (e is IOException or UnauthorizedAccessException)
      {
        if (attempt == 20)
        {
          Console.Error.WriteLine($"CD: couldn't remove {file}: {e.Message}");
          return;
        }
        await Task.Delay(100);
      }
    }
  }

  // Reads the track's sectors in pieces, handing each to write.
  async Task ReadTrack(CdTrack track, Rip r, Action<int> progress, Func<ReadOnlyMemory<byte>, ValueTask<bool>> write)
  {
    var buffer = new byte[WindowsCdDrive.SectorsPerRead * CdToc.BytesPerSector];
    for (var at = track.StartSector; at < track.EndSector && !r.Cancelled;)
    {
      var count = Math.Min(WindowsCdDrive.SectorsPerRead, track.EndSector - at);
      var bytes = buffer.AsMemory(0, count * CdToc.BytesPerSector);
      ReadSectors(at, count, bytes.Span);
      if (!await write(bytes)) return;
      at += count;
      progress(count);
    }
  }

  void EncodeFlac(CdTrack track, string partial, Rip r, Action<int> progress)
  {
    using var output = new FileStream(partial, FileMode.Create, FileAccess.ReadWrite, FileShare.None, 1 << 16);
    using var flac = new FlacEncoder(output, 44100, 2, 16);
    ReadTrack(track, r, progress, bytes =>
    {
      flac.Write(bytes.Span);
      return ValueTask.FromResult(true);
    }).GetAwaiter().GetResult();
    if (!r.Cancelled) flac.Finish();
  }

  async Task EncodeWithFfmpeg(CdTrack track, string partial, Rip r, Action<int> progress)
  {
    var info = Ffmpeg.Start(ffmpeg!, [
      "-hide_banner", "-loglevel", "error", "-nostats", "-y",
      "-f", "s16le", "-ar", "44100", "-ac", "2", "-i", "pipe:0",
      "-c:a", "aac", "-b:a", "256k", "-f", "ipod", partial,
    ]);
    info.RedirectStandardInput = true;
    using var p = Process.Start(info) ?? throw new InvalidOperationException("ffmpeg didn't start");
    lock (gate) proc = p;
    var errors = p.StandardError.ReadToEndAsync();
    try
    {
      var input = p.StandardInput.BaseStream;
      await ReadTrack(track, r, progress, async bytes =>
      {
        try
        {
          await input.WriteAsync(bytes);
          return true;
        }
        catch (IOException) when (!r.Cancelled)
        {
          return false;     // ffmpeg stopped: what it said follows
        }
      });
      try
      {
        input.Close();
      }
      catch (IOException)
      {
        // ffmpeg already stopped.
      }
      await p.WaitForExitAsync();
      if (r.Cancelled) return;
      if (p.ExitCode != 0)
      {
        var said = (await errors).Trim().Split('\n').LastOrDefault(l => l.Trim().Length > 0)?.Trim();
        throw new InvalidOperationException(said ?? $"ffmpeg exited with {p.ExitCode}");
      }
    }
    catch
    {
      try
      {
        if (!p.HasExited) p.Kill();
        await p.WaitForExitAsync();
      }
      catch
      {
        // Already gone.
      }
      throw;
    }
    finally
    {
      lock (gate) proc = null;
    }
  }

  // A scratched disc may not read first time: each piece is tried a few times, then
  // a sector at a time, before giving up.
  void ReadSectors(int start, int count, Span<byte> into)
  {
    var d = drive ?? throw new IOException("the CD drive is gone");
    for (var attempt = 1; ; attempt++)
    {
      try
      {
        d.Read(start, count, into);
        return;
      }
      catch (Exception) when (attempt < 3)
      {
      }
      catch (Exception) when (count > 1)
      {
        for (var i = 0; i < count; i++) ReadSectors(start + i, 1, into.Slice(i * CdToc.BytesPerSector, CdToc.BytesPerSector));
        return;
      }
      catch (Exception e)
      {
        var at = TimeSpan.FromSeconds((double)start / CdToc.SectorsPerSecond);
        throw new IOException($"couldn't read the disc at {(int)at.TotalMinutes}:{at.Seconds:00} ({e.Message})", e);
      }
    }
  }

  public void Cancel()
  {
    Process? p;
    lock (gate)
    {
      if (rip is null) return;
      rip.Cancelled = true;
      p = proc;
    }
    try
    {
      p?.Kill();
    }
    catch
    {
      // Already gone.
    }
  }

  // Front cover from the Cover Art Archive, saved as cover.jpg (never overwriting one).
  async Task<string?> SaveCover(CdDisc d, string folder)
  {
    var existing = new[] { "cover.jpg", "cover.png", "folder.jpg" }.Select(n => Path.Combine(folder, n)).FirstOrDefault(File.Exists);
    if (existing is not null) return existing;
    var urls = new List<string>();
    if (d.ReleaseId is not null) urls.Add($"https://coverartarchive.org/release/{d.ReleaseId}/front-500");
    if (d.ReleaseGroupId is not null) urls.Add($"https://coverartarchive.org/release-group/{d.ReleaseGroupId}/front-500");
    foreach (var url in urls)
    {
      try
      {
        using var res = await http.GetAsync(url);
        if (!res.IsSuccessStatusCode || res.Content.Headers.ContentType?.MediaType != "image/jpeg") continue;
        var file = Path.Combine(folder, "cover.jpg");
        var bytes = await res.Content.ReadAsByteArrayAsync();
        await using (var f = new FileStream(file, FileMode.CreateNew)) await f.WriteAsync(bytes);
        return file;
      }
      catch
      {
        // Try the next source; ripping goes ahead without a cover if none works.
      }
    }
    return null;
  }

  public void Eject()
  {
    var d = drive;
    if (d is null) return;
    _ = Task.Run(() =>
    {
      try
      {
        d.Eject();
      }
      catch (Exception e)
      {
        Console.Error.WriteLine($"Couldn't eject the CD: {e.Message}");
      }
    });
  }

  public void Dispose()
  {
    timer?.Dispose();
    Cancel();
  }
}
