// Where Audio Central keeps its own files: never next to the program, which may be
// installed somewhere read-only (Program Files).
//
//   %LOCALAPPDATA%\Audio Central\  (settings.json, data\, cache\)
//
// AUDIO_CENTRAL_HOME puts everything in one folder instead, and DATA_DIR, CACHE_DIR
// and SETTINGS_FILE still override each part (the tests and test servers use them).
// These are the same places the Node server used, so its data carries over.

namespace AudioCentral;

public sealed record AppPaths(string Base, string DataDir, string CacheDir, string SettingsFile)
{
  public static AppPaths From(Func<string, string?> env)
  {
    string? Env(string name) => string.IsNullOrEmpty(env(name)) ? null : env(name);
    var home = Env("AUDIO_CENTRAL_HOME");
    var baseDir = home is not null
      ? Path.GetFullPath(home)
      : Path.Combine(Env("LOCALAPPDATA") ?? Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Audio Central");
    return new AppPaths(
      baseDir,
      Env("DATA_DIR") ?? Path.Combine(baseDir, "data"),
      Env("CACHE_DIR") ?? Path.Combine(baseDir, "cache"),
      Env("SETTINGS_FILE") ?? Path.Combine(baseDir, "settings.json"));
  }

  public static AppPaths FromEnvironment() => From(Environment.GetEnvironmentVariable);

  // The music folder to suggest before one is chosen: the user's own Music folder.
  public static string DefaultMusicDir() =>
    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Music");

  // The web app's folder: AUDIO_CENTRAL_PUBLIC, else a "public" folder next to the
  // program (installed) or in a folder above it (running from the repository).
  public static string? FindPublicDir()
  {
    var chosen = Environment.GetEnvironmentVariable("AUDIO_CENTRAL_PUBLIC");
    if (!string.IsNullOrEmpty(chosen)) return Path.GetFullPath(chosen);
    for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
    {
      var candidate = Path.Combine(dir.FullName, "public");
      if (File.Exists(Path.Combine(candidate, "index.html"))) return candidate;
    }
    return null;
  }
}
