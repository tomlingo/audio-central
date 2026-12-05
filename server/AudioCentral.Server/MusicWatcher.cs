// Watches the music folder: songs added, removed or replaced (in Explorer, by another
// program...) show up on every page a moment later. Cover images, the CD ripper's
// half-written files and other non-audio files don't count.

using AudioCentral.Library;

namespace AudioCentral;

public sealed class MusicWatcher(Action changed, TimeSpan? wait = null) : IDisposable
{
  readonly TimeSpan wait = wait ?? TimeSpan.FromSeconds(2);
  readonly Lock gate = new();
  FileSystemWatcher? watcher;
  Timer? timer;

  public void Watch(string dir)
  {
    lock (gate)
    {
      watcher?.Dispose();
      watcher = null;
      try
      {
        watcher = new FileSystemWatcher(dir)
        {
          IncludeSubdirectories = true,
          NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size,
          InternalBufferSize = 64 * 1024,
        };
        watcher.Created += (_, e) => Seen(e.Name);
        watcher.Deleted += (_, e) => Seen(e.Name);
        watcher.Changed += (_, e) => Seen(e.Name);
        watcher.Renamed += (_, e) => { Seen(e.OldName); Seen(e.Name); };
        // Too many changes at once to list: rescan anyway.
        watcher.Error += (_, _) => Later();
        watcher.EnableRaisingEvents = true;
      }
      catch (Exception e)
      {
        Console.Error.WriteLine($"Not watching {dir} for changes: {e.Message}");
      }
    }
  }

  void Seen(string? name)
  {
    var ext = Path.GetExtension(name ?? "");
    // Folders have no extension: a folder moved in or out may hold songs.
    if (!string.IsNullOrEmpty(name) && ext.Length > 0 && !MusicFiles.IsAudio(name)) return;
    Later();
  }

  // Waits for things to settle, then says so once.
  void Later()
  {
    lock (gate)
    {
      timer?.Dispose();
      timer = new Timer(_ => changed(), null, wait, Timeout.InfiniteTimeSpan);
    }
  }

  public void Dispose()
  {
    lock (gate)
    {
      watcher?.Dispose();
      timer?.Dispose();
    }
  }
}
