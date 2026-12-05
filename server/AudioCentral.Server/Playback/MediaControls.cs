// Windows' own media controls for music on the computer's speakers: the keyboard's
// media keys, the volume flyout and the lock screen show what's playing, with its
// cover, and can pause, skip and seek.

using Windows.Media;
using Windows.Media.Playback;
using Windows.Storage.Streams;

namespace AudioCentral.Playback;

public sealed class MediaControls : IDisposable
{
  readonly MediaPlayer player;
  readonly SystemMediaTransportControls controls;
  readonly HostPlayer host;
  // Finds a song's cover, or null.
  readonly Func<string, Task<byte[]?>> cover;
  readonly Lock gate = new();
  string? shownPath;
  int shown;

  public MediaControls(HostPlayer host, Func<string, Task<byte[]?>> cover)
  {
    this.host = host;
    this.cover = cover;
    // A media player that plays nothing lends its controls, so a program without a
    // window can have them.
    player = new MediaPlayer();
    player.CommandManager.IsEnabled = false;
    controls = player.SystemMediaTransportControls;
    controls.IsEnabled = false;
    controls.IsPlayEnabled = true;
    controls.IsPauseEnabled = true;
    controls.IsStopEnabled = true;
    controls.ButtonPressed += (sender, e) => _ = Pressed(e.Button);
    controls.PlaybackPositionChangeRequested += (sender, e) => _ = Act(() => host.Seek(e.RequestedPlaybackPosition.TotalSeconds));
  }

  Task Pressed(SystemMediaTransportControlsButton button) => button switch
  {
    SystemMediaTransportControlsButton.Play => Act(host.Resume),
    SystemMediaTransportControlsButton.Pause => Act(host.Pause),
    SystemMediaTransportControlsButton.Stop => Act(host.Stop),
    SystemMediaTransportControlsButton.Next => Act(host.Next),
    SystemMediaTransportControlsButton.Previous => Act(host.Previous),
    _ => Task.CompletedTask,
  };

  static async Task Act(Func<Task> action)
  {
    try
    {
      await action();
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Media key: {e.Message}");
    }
  }

  // Shows the speakers' state; called whenever it changes.
  public void Show(HostState state)
  {
    lock (gate) ShowNow(state);
  }

  void ShowNow(HostState state)
  {
    try
    {
      if (state.Track is not { } track)
      {
        shownPath = null;
        controls.PlaybackStatus = MediaPlaybackStatus.Closed;
        controls.DisplayUpdater.ClearAll();
        controls.DisplayUpdater.Update();
        controls.IsEnabled = false;
        return;
      }
      controls.IsEnabled = true;
      controls.IsNextEnabled = state.Index + 1 < state.QueueLength;
      controls.IsPreviousEnabled = true;
      controls.PlaybackStatus = state.Playing ? MediaPlaybackStatus.Playing : state.Paused ? MediaPlaybackStatus.Paused : MediaPlaybackStatus.Stopped;
      var end = TimeSpan.FromSeconds(track.Duration ?? state.Position);
      controls.UpdateTimelineProperties(new SystemMediaTransportControlsTimelineProperties
      {
        StartTime = TimeSpan.Zero,
        MinSeekTime = TimeSpan.Zero,
        EndTime = end,
        MaxSeekTime = end,
        Position = TimeSpan.FromSeconds(state.Position),
      });
      if (track.Path != shownPath)
      {
        shownPath = track.Path;
        var d = controls.DisplayUpdater;
        d.Type = MediaPlaybackType.Music;
        d.MusicProperties.Title = track.Title;
        d.MusicProperties.Artist = track.Artist;
        d.Thumbnail = null;
        d.Update();
        _ = ShowCover(track.Path, ++shown);
      }
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Couldn't update Windows' media controls: {e.Message}");
    }
  }

  async Task ShowCover(string songPath, int which)
  {
    try
    {
      var bytes = await cover(songPath);
      if (bytes is null || which != shown) return;
      var image = new InMemoryRandomAccessStream();
      using (var writer = new DataWriter(image))
      {
        writer.WriteBytes(bytes);
        await writer.StoreAsync();
        writer.DetachStream();
      }
      image.Seek(0);
      if (which != shown) return;
      controls.DisplayUpdater.Thumbnail = RandomAccessStreamReference.CreateFromStream(image);
      controls.DisplayUpdater.Update();
    }
    catch (Exception e)
    {
      Console.Error.WriteLine($"Couldn't show the cover in Windows' media controls: {e.Message}");
    }
  }

  public void Dispose()
  {
    try
    {
      controls.IsEnabled = false;
      player.Dispose();
    }
    catch
    {
      // Shutting down.
    }
  }
}
