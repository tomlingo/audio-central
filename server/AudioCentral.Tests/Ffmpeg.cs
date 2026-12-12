// Finds and starts ffmpeg, which the tests use to make songs and to check what Audio
// Central encoded. Audio Central itself doesn't use it.

using System.Diagnostics;

namespace AudioCentral.Tests;

public static class Ffmpeg
{
  // Find ffmpeg: FFMPEG_PATH, then PATH, then the folder winget installs it in.
  public static string? Find()
  {
    var chosen = Environment.GetEnvironmentVariable("FFMPEG_PATH");
    if (!string.IsNullOrEmpty(chosen)) return chosen;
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
