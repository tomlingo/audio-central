// Converts songs browsers can't play (Apple Lossless) into FLAC files kept in a cache
// folder. FLAC is lossless too, so nothing is lost, and every browser plays it.
// Windows decodes the song and Audio Central's own encoder writes the FLAC, which
// can be played while it's still being written. A cached copy is a normal file, so
// the browser can seek in it.
//
// Status of a song: 'needed' (not converted), 'converting', or 'cached'.

using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using AudioCentral.Audio;
using AudioCentral.Playback;
using NAudio.Wave;

namespace AudioCentral;

public sealed partial class Transcoder
{
  [GeneratedRegex("^[0-9a-f]{40}\\.flac$")]
  private static partial Regex CachedName();

  // AAC copies, from before the cache switched to FLAC.
  [GeneratedRegex("^[0-9a-f]{40}\\.m4a$")]
  private static partial Regex OldCachedName();

  readonly string cacheDir;
  readonly Action<string, string> onStatus;
  readonly ConcurrentDictionary<string, Task<string>> jobs = new(StringComparer.OrdinalIgnoreCase);
  string root;

  // onStatus(path, status) is called when a song starts converting and when it's done
  // ('cached') or failed ('needed'); path is relative to the music folder.
  public Transcoder(string musicDir, string cacheDir, Action<string, string>? onStatus = null)
  {
    root = Path.GetFullPath(musicDir);
    this.cacheDir = Path.GetFullPath(cacheDir);
    this.onStatus = onStatus ?? ((_, _) => { });

    Directory.CreateDirectory(this.cacheDir);
    // Clear half-written files left by a server that stopped mid-conversion, and AAC
    // copies from before the cache switched to FLAC.
    foreach (var file in Directory.EnumerateFiles(this.cacheDir))
    {
      if (file.EndsWith(".part") || OldCachedName().IsMatch(Path.GetFileName(file)))
      {
        try
        {
          File.Delete(file);
        }
        catch (IOException)
        {
          // In use; tried again next time.
        }
      }
    }
  }

  public string Root
  {
    get => root;
    set => root = Path.GetFullPath(value);
  }

  // Absolute path of a song, or null if it falls outside the music folder.
  public string? SourcePath(string relPath)
  {
    var full = Path.GetFullPath(Path.Combine(root, relPath));
    return full.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase) ? full : null;
  }

  // The modified time as Node reported it (milliseconds, with fractions), so the
  // cache names match and songs converted by the Node server are used as they are.
  internal static string NodeMtimeMs(DateTime utc)
  {
    var ticks = utc.Ticks - DateTime.UnixEpoch.Ticks;
    var seconds = Math.DivRem(ticks, TimeSpan.TicksPerSecond, out var rest);
    if (rest < 0)
    {
      seconds--;
      rest += TimeSpan.TicksPerSecond;
    }
    var ms = seconds * 1e3 + rest * 100 / 1e6;
    return ms.ToString("R", CultureInfo.InvariantCulture);
  }

  // The cache file's name comes from the song's path, size and modified time, so an
  // edited or replaced song gets converted again. Throws if the song is missing.
  public string? CachePath(string relPath)
  {
    var source = SourcePath(relPath);
    if (source is null) return null;
    var info = new FileInfo(source);
    if (!info.Exists) throw new FileNotFoundException("Not found", source);
    var key = $"{Path.GetRelativePath(root, source)}|{info.Length}|{NodeMtimeMs(info.LastWriteTimeUtc)}";
    var hash = System.Convert.ToHexStringLower(SHA1.HashData(Encoding.UTF8.GetBytes(key)));
    return Path.Combine(cacheDir, $"{hash}.flac");
  }

  public string Status(string relPath)
  {
    try
    {
      var cached = CachePath(relPath);
      if (cached is null) return "needed";
      if (jobs.ContainsKey(cached)) return "converting";
      return File.Exists(cached) ? "cached" : "needed";
    }
    catch
    {
      return "needed";
    }
  }

  // The cached file, converting it first if needed. Calls for a song that is already
  // converting share the same conversion.
  public Task<string> Ensure(string relPath)
  {
    var cached = CachePath(relPath) ?? throw new ProblemException("Not found", 404);
    if (File.Exists(cached)) return Task.FromResult(cached);
    Task<string> job;
    var started = false;
    lock (jobs)
    {
      if (!jobs.TryGetValue(cached, out job!))
      {
        job = Task.Run(() => Convert(SourcePath(relPath)!, cached));
        jobs[cached] = job;
        started = true;
      }
    }
    if (started)
    {
      var songPath = Path.GetRelativePath(root, SourcePath(relPath)!);
      onStatus(songPath, "converting");
      job.ContinueWith(t =>
      {
        jobs.TryRemove(cached, out _);
        onStatus(songPath, t.IsCompletedSuccessfully ? "cached" : "needed");
      });
    }
    return job;
  }

  static string Convert(string source, string target)
  {
    var partial = target + ".part";
    try
    {
      using (var reader = SongDecoder.Open(source))
      {
        var format = reader.WaveFormat;
        if (format.Encoding != WaveFormatEncoding.Pcm) throw new NotSupportedException($"Windows decoded the song as {format.Encoding}, not PCM");
        // Written straight through, a frame at a time, so a listener can read it as it grows.
        using var file = new FileStream(partial, FileMode.Create, FileAccess.Write, FileShare.Read | FileShare.Delete, bufferSize: 0);
        using var flac = new FlacEncoder(file, format.SampleRate, format.Channels, format.BitsPerSample);
        var buffer = new byte[format.BlockAlign * 8192];
        int n;
        while ((n = reader.Read(buffer, 0, buffer.Length)) > 0) flac.Write(buffer.AsSpan(0, n));
        flac.Finish();
      }
      File.Move(partial, target, overwrite: true);
      return target;
    }
    catch
    {
      try
      {
        File.Delete(partial);
      }
      catch (IOException)
      {
        // Cleared next time the server starts.
      }
      throw;
    }
  }

  // Converted songs in the cache folder (not the CD ripper's or cover art's files).
  List<FileInfo> CachedFiles() =>
    new DirectoryInfo(cacheDir).EnumerateFiles().Where(f => CachedName().IsMatch(f.Name)).ToList();

  // How many songs are cached and how much space they take.
  public object Summary()
  {
    var files = CachedFiles();
    return new { songs = files.Count, bytes = files.Sum(f => f.Length) };
  }

  // Deletes every converted song. Songs converting right now finish normally.
  public object Clear()
  {
    int removed = 0, failed = 0;
    long bytes = 0;
    foreach (var file in CachedFiles())
    {
      try
      {
        var size = file.Length;
        file.Delete();
        removed++;
        bytes += size;
      }
      catch
      {
        failed++;
      }
    }
    return new { removed, bytes, failed };
  }

  // GET /stream/<path>. A cached song is served as a file (with range support, so
  // seeking works). Otherwise it's converted into the cache, and played from the
  // cache file as it's written.
  public async Task Handle(HttpContext context, string relPath)
  {
    string? cached;
    try
    {
      cached = CachePath(relPath);
    }
    catch (FileNotFoundException)
    {
      cached = null;
    }
    if (cached is null)
    {
      context.Response.StatusCode = 404;
      return;
    }
    if (File.Exists(cached))
    {
      await Results.File(cached, "audio/flac", enableRangeProcessing: true).ExecuteAsync(context);
      return;
    }
    var job = Ensure(relPath);
    _ = job.ContinueWith(t =>
    {
      if (t.Exception is not null) Console.Error.WriteLine($"Conversion failed for {relPath}: {t.Exception.InnerException?.Message}");
    });
    await StreamWhileConverting(job, cached, context);
  }

  // Plays a song while it's being converted, following the cache file as it grows.
  // Seeking needs the finished copy.
  static async Task StreamWhileConverting(Task<string> job, string cached, HttpContext context)
  {
    var ct = context.RequestAborted;
    FileStream? part = null;
    while (part is null)
    {
      if (ct.IsCancellationRequested) return;
      if (File.Exists(cached))
      {
        await Results.File(cached, "audio/flac", enableRangeProcessing: true).ExecuteAsync(context);
        return;
      }
      if (job.IsFaulted)
      {
        context.Response.StatusCode = 500;
        await context.Response.WriteAsync("Conversion failed", ct);
        return;
      }
      try
      {
        part = new FileStream(cached + ".part", FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, bufferSize: 0);
      }
      catch (FileNotFoundException)
      {
        // Not started yet, or just finished: look again.
        await Task.WhenAny(job, Task.Delay(20, ct));
      }
    }

    using (part)
    {
      context.Response.ContentType = "audio/flac";
      context.Response.Headers.CacheControl = "no-store";
      var buffer = new byte[1 << 16];
      try
      {
        while (true)
        {
          var finished = job.IsCompleted;
          var n = await part.ReadAsync(buffer, ct);
          if (n > 0)
          {
            await context.Response.Body.WriteAsync(buffer.AsMemory(0, n), ct);
            continue;
          }
          if (finished)
          {
            // A conversion that failed part way must not look like a whole song.
            if (job.IsFaulted) context.Abort();
            return;
          }
          await Task.WhenAny(job, Task.Delay(50, ct));
        }
      }
      catch (Exception e) when (e is OperationCanceledException or IOException)
      {
        // The listener skipped ahead or closed the page.
      }
    }
  }
}
