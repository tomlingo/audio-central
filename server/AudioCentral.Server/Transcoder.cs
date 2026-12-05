// Converts songs browsers can't play (Apple Lossless) into AAC files kept in a cache
// folder. A cached copy is a normal file, so the browser can seek in it.
//
// Status of a song: 'needed' (not converted), 'converting', or 'cached'.

using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace AudioCentral;

public static class Ffmpeg
{
  // Find ffmpeg: FFMPEG_PATH, then a copy installed with Audio Central (in an ffmpeg
  // folder next to the program or the web app), then PATH, then the folder winget
  // installs it in.
  public static string? Find(IEnumerable<string> appDirs)
  {
    var chosen = Environment.GetEnvironmentVariable("FFMPEG_PATH");
    if (!string.IsNullOrEmpty(chosen)) return chosen;
    foreach (var dir in appDirs)
    {
      var bundled = Path.Combine(dir, "ffmpeg", "ffmpeg.exe");
      if (File.Exists(bundled)) return bundled;
    }
    try
    {
      using var probe = Process.Start(new ProcessStartInfo("ffmpeg", "-version")
      {
        RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true,
      });
      if (probe is not null)
      {
        probe.StandardOutput.ReadToEnd();
        probe.WaitForExit();
        if (probe.ExitCode == 0) return "ffmpeg";
      }
    }
    catch
    {
      // Not on PATH.
    }
    var packages = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "WinGet", "Packages");
    try
    {
      foreach (var pkg in Directory.EnumerateDirectories(packages, "Gyan.FFmpeg*"))
      {
        foreach (var build in Directory.EnumerateDirectories(pkg))
        {
          var exe = Path.Combine(build, "bin", "ffmpeg.exe");
          if (File.Exists(exe)) return exe;
        }
      }
    }
    catch
    {
      // No winget packages folder.
    }
    return null;
  }

  public static ProcessStartInfo Start(string ffmpeg, IEnumerable<string> args)
  {
    var info = new ProcessStartInfo(ffmpeg)
    {
      UseShellExecute = false,
      CreateNoWindow = true,
      RedirectStandardOutput = true,
      RedirectStandardError = true,
    };
    foreach (var arg in args) info.ArgumentList.Add(arg);
    return info;
  }
}

public sealed partial class Transcoder
{
  // AAC settings for the cache: 256 kbps sounds the same as the original to nearly
  // everyone and is about a sixth the size of FLAC. Audio only, skipping cover art.
  static readonly string[] AacArgs = ["-map", "0:a:0", "-c:a", "aac", "-b:a", "256k"];

  [GeneratedRegex("^[0-9a-f]{40}\\.m4a$")]
  private static partial Regex CachedName();

  readonly string cacheDir;
  readonly Action<string, string> onStatus;
  readonly ConcurrentDictionary<string, Task<string>> jobs = new(StringComparer.OrdinalIgnoreCase);
  string root;

  public string? FfmpegPath { get; }

  // onStatus(path, status) is called when a song starts converting and when it's done
  // ('cached') or failed ('needed'); path is relative to the music folder.
  public Transcoder(string musicDir, string cacheDir, string? ffmpegPath, Action<string, string>? onStatus = null)
  {
    root = Path.GetFullPath(musicDir);
    this.cacheDir = Path.GetFullPath(cacheDir);
    FfmpegPath = ffmpegPath;
    this.onStatus = onStatus ?? ((_, _) => { });

    Directory.CreateDirectory(this.cacheDir);
    // Clear half-written files left by a server that stopped mid-conversion, and FLAC
    // copies from before the cache switched to AAC.
    foreach (var file in Directory.EnumerateFiles(this.cacheDir))
    {
      if (file.EndsWith(".part") || file.EndsWith(".flac")) File.Delete(file);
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
    return Path.Combine(cacheDir, $"{hash}.m4a");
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

  async Task<string> Convert(string source, string target)
  {
    if (FfmpegPath is null) throw new InvalidOperationException("ffmpeg is not installed");
    var partial = target + ".part";
    using var ffmpeg = Process.Start(Ffmpeg.Start(FfmpegPath, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-i", source,
      .. AacArgs,
      "-movflags", "+faststart",   // index at the front, so playback can start right away
      "-f", "mp4",
      partial,
    ]))!;
    var errors = ffmpeg.StandardError.ReadToEndAsync();
    await ffmpeg.StandardOutput.ReadToEndAsync();
    await ffmpeg.WaitForExitAsync();
    if (ffmpeg.ExitCode == 0)
    {
      File.Move(partial, target, overwrite: true);
      return target;
    }
    File.Delete(partial);
    throw new InvalidOperationException($"ffmpeg exited with {ffmpeg.ExitCode}: {(await errors).Trim()}");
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
  // seeking works). Otherwise it's converted into the cache in the background while a
  // live conversion plays straight away.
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
      await Results.File(cached, "audio/mp4", enableRangeProcessing: true).ExecuteAsync(context);
      return;
    }
    if (FfmpegPath is null)
    {
      context.Response.StatusCode = 500;
      await context.Response.WriteAsync("ffmpeg is not installed");
      return;
    }
    _ = Ensure(relPath).ContinueWith(t =>
    {
      if (t.Exception is not null) Console.Error.WriteLine($"Conversion failed for {relPath}: {t.Exception.InnerException?.Message}");
    });
    await StreamLive(SourcePath(relPath)!, context);
  }

  // Plays a song while it is being converted: ffmpeg encodes to AAC on the fly and
  // the browser plays it as it arrives. Seeking needs the cached copy.
  async Task StreamLive(string source, HttpContext context)
  {
    Process ffmpeg;
    try
    {
      ffmpeg = Process.Start(Ffmpeg.Start(FfmpegPath!, [
        "-hide_banner", "-loglevel", "error",
        "-i", source,
        .. AacArgs,
        "-f", "adts",   // raw AAC frames, which play while still downloading
        "pipe:1",
      ]))!;
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Live conversion failed: {e.Message}");
      context.Response.StatusCode = 500;
      await context.Response.WriteAsync("Conversion failed");
      return;
    }
    using (ffmpeg)
    {
      _ = ffmpeg.StandardError.ReadToEndAsync();
      context.Response.ContentType = "audio/aac";
      context.Response.Headers.CacheControl = "no-store";
      try
      {
        await ffmpeg.StandardOutput.BaseStream.CopyToAsync(context.Response.Body, context.RequestAborted);
      }
      catch (Exception e) when (e is OperationCanceledException or IOException)
      {
        // The listener skipped ahead or closed the page.
      }
      finally
      {
        // Stop encoding when the listener has gone.
        if (!ffmpeg.HasExited) ffmpeg.Kill();
      }
    }
  }
}
