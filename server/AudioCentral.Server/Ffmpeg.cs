// Finds ffmpeg, which Audio Central uses only to encode AAC when ripping CDs. The
// installer includes a small build that does just that.

using System.Diagnostics;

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
