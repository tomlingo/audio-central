// Audio Central's version, and how it introduces itself to MusicBrainz, which asks
// every client to name itself and its version.

using System.Reflection;

namespace AudioCentral;

public static class AppVersion
{
  public static readonly string Version =
    typeof(AppVersion).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0]
    ?? "unknown";

  public static readonly string UserAgent =
    $"AudioCentral/{Version} (self-hosted music player; https://github.com/tomlingo/audio-central)";
}
