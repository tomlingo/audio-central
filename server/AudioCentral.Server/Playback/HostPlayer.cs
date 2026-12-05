// Plays music through the speakers of the computer running Audio Central, with
// Windows audio (WASAPI, through NAudio). The queue lives on the server, so an album
// keeps playing with every page closed.
//
// Pausing, seeking and volume act on the playing song directly, and the next song
// starts as soon as one ends.

using System.Text.Json.Nodes;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace AudioCentral.Playback;

public sealed record HostTrack(string Path, string Title, string Artist, double? Duration);

public sealed record HostState(string Name, bool Available, HostTrack? Track, int Index, int QueueLength, string? Playlist,
  bool Playing, bool Paused, double Position, int Volume, string? Error);

public sealed class HostPlayer : IAsyncDisposable
{
  // makeOutput: where the sound goes (null when the computer can't play: then
  // `available` is false). onChange(state) is called whenever playback changes
  // (several changes at once are reported once), so pages can be told instead of
  // asking every second.
  public HostPlayer(string musicDir, Func<Task<IWavePlayer>>? makeOutput, string? ffmpeg, string name, Action<HostState> onChange)
  {
    Root = musicDir;
    this.makeOutput = makeOutput;
    this.ffmpeg = ffmpeg;
    Name = name;
    this.onChange = onChange;
  }

  readonly Func<Task<IWavePlayer>>? makeOutput;
  readonly string? ffmpeg;
  readonly Action<HostState> onChange;
  // One change at a time (the routes, the media keys and songs ending).
  readonly SemaphoreSlim turn = new(1, 1);
  int changePending;

  string root = "";
  List<HostTrack> queue = [];
  int index = -1;
  string? playlist;
  Song? song;               // the song that's open, playing or paused
  bool paused;
  double offset;            // the position when no song is open
  int volume = 80;          // 0-100
  string? error;

  // The playing song: Windows decodes it, the volume is applied, and it goes out.
  sealed class Song(WaveStream reader, VolumeSampleProvider level, IWavePlayer output) : IAsyncDisposable
  {
    public WaveStream Reader { get; } = reader;
    public VolumeSampleProvider Level { get; } = level;
    public IWavePlayer Output { get; } = output;

    public async ValueTask DisposeAsync()
    {
      // Stopping waits for the audio thread, so it's never done on that thread.
      await Task.Run(() =>
      {
        Output.Dispose();
        Reader.Dispose();
      });
    }
  }

  public string Name { get; }
  public bool Available => makeOutput is not null;

  public string Root
  {
    get => root;
    set => root = Path.GetFullPath(value);
  }

  HostTrack? Current => index >= 0 && index < queue.Count ? queue[index] : null;

  public double Position()
  {
    var track = Current;
    if (track is null) return 0;
    // A paused song's reader only moves when it's next read, so it's kept here.
    var pos = song is { } s && !paused ? s.Reader.CurrentTime.TotalSeconds : offset;
    return track.Duration is double d ? Math.Min(pos, d) : pos;
  }

  public HostState State()
  {
    var track = Current;
    return new HostState(Name, Available, track, index, queue.Count, track is null ? null : playlist,
      song is not null && !paused, paused, Math.Round(Position(), 3), volume, error);
  }

  // Only songs inside the music folder can be played.
  string? SourcePath(string relPath)
  {
    string full;
    try
    {
      full = Path.GetFullPath(Path.Combine(root, relPath));
    }
    catch
    {
      return null;
    }
    return full.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase) && File.Exists(full) ? full : null;
  }

  void Changed()
  {
    if (Interlocked.Exchange(ref changePending, 1) == 1) return;
    _ = Task.Run(() =>
    {
      Volatile.Write(ref changePending, 0);
      try
      {
        onChange(State());
      }
      catch (Exception e)
      {
        Console.Error.WriteLine($"Couldn't report the speakers' state: {e.Message}");
      }
    });
  }

  async Task Do(Func<Task> action)
  {
    await turn.WaitAsync();
    try
    {
      await action();
    }
    finally
    {
      turn.Release();
      Changed();
    }
  }

  // playlist: the id of the playlist the songs come from, or null for an album.
  // Pages use it to highlight what is playing.
  public Task Play(JsonNode? songs, int at, string? fromPlaylist) => Do(async () =>
  {
    if (!Available) throw new InvalidOperationException("This computer can't play music");
    var tracks = (songs as JsonArray ?? [])
      .OfType<JsonObject>()
      .Where(t => t["path"] is JsonValue && SourcePath(t["path"].Text()) is not null)
      .Select(t => new HostTrack(t["path"].Text(), t["title"].Text(), t["artist"].Text(), t["duration"].Num() is > 0 and var d ? d : null))
      .ToList();
    if (at < 0 || at >= tracks.Count) throw new InvalidOperationException("Song not found");
    queue = tracks;
    index = at;
    playlist = string.IsNullOrEmpty(fromPlaylist) ? null : fromPlaylist;
    await Start(0);
  });

  public Task Pause() => Do(() =>
  {
    if (song is not null && !paused)
    {
      offset = Position();
      song.Output.Pause();
      paused = true;
    }
    return Task.CompletedTask;
  });

  public Task Resume() => Do(async () =>
  {
    if (Current is null) return;
    if (song is not null)
    {
      if (paused) song.Output.Play();
      paused = false;
    }
    else
    {
      await Start(offset);
    }
  });

  // Resume if paused, pause if playing (the media keys' play/pause).
  public async Task Toggle()
  {
    if (song is not null && !paused) await Pause();
    else await Resume();
  }

  public Task Seek(double seconds) => Do(() =>
  {
    var track = Current;
    if (track is null) return Task.CompletedTask;
    var pos = Math.Max(0, Math.Min(double.IsFinite(seconds) ? seconds : 0, track.Duration ?? double.MaxValue));
    if (song is not null)
    {
      pos = Math.Min(pos, song.Reader.TotalTime.TotalSeconds);
      song.Reader.CurrentTime = TimeSpan.FromSeconds(pos);
    }
    offset = pos;
    return Task.CompletedTask;
  });

  public Task SetVolume(double level) => Do(() =>
  {
    volume = double.IsFinite(level) ? (int)Math.Clamp(Math.Round(level, MidpointRounding.AwayFromZero), 0, 100) : volume;
    if (song is not null) song.Level.Volume = Gain(volume);
    return Task.CompletedTask;
  });

  public Task Next() => Do(NextNow);

  async Task NextNow()
  {
    if (index + 1 < queue.Count)
    {
      index++;
      await Start(0);
    }
    else
    {
      await StopNow();
    }
  }

  // Back to the previous song, or to the start of this one if it has been playing
  // for more than a few seconds (like most music players).
  public Task Previous() => Do(async () =>
  {
    if (Current is null) return;
    if (Position() <= 3 && index > 0) index--;
    await Start(0);
  });

  public Task Stop() => Do(StopNow);

  async Task StopNow()
  {
    await Close();
    queue = [];
    index = -1;
    offset = 0;
    paused = false;
  }

  async Task Close()
  {
    var s = song;
    song = null;
    if (s is not null) await s.DisposeAsync();
  }

  // The volume is applied as a curve, so equal steps of the slider sound like equal
  // steps in loudness.
  static float Gain(int volume) => (float)Math.Pow(volume / 100.0, 2);

  async Task Start(double at)
  {
    await Close();
    var track = Current!;
    offset = at;
    paused = false;
    error = null;
    var file = SourcePath(track.Path);
    WaveStream? reader = null;
    IWavePlayer? output = null;
    try
    {
      if (file is null) throw new FileNotFoundException("The song is no longer in the music folder");
      reader = SongDecoder.Open(file, ffmpeg);
      if (at > 0) reader.CurrentTime = TimeSpan.FromSeconds(Math.Min(at, reader.TotalTime.TotalSeconds));
      var level = new VolumeSampleProvider(reader.ToSampleProvider()) { Volume = Gain(volume) };
      output = await makeOutput!();
      output.Init(level);
      var s = new Song(reader, level, output);
      // Raised on the audio thread, so dealt with elsewhere.
      output.PlaybackStopped += (_, e) => _ = Task.Run(() => Ended(s, e.Exception));
      song = s;
      output.Play();
    }
    catch (Exception e)
    {
      song = null;
      if (output is not null) await Task.Run(output.Dispose);
      reader?.Dispose();
      Console.Error.WriteLine($"Couldn't play {track.Path} on the speakers: {e.Message}");
      error = $"Couldn't play \"{track.Title}\" on the host";
    }
  }

  // A song finished (or the sound device failed): on to the next one in the album.
  async Task Ended(Song s, Exception? failure)
  {
    await Do(async () =>
    {
      if (song != s) return;      // stopped on purpose
      if (failure is null)
      {
        await Close();
        await NextNow();
        return;
      }
      offset = Position();
      await Close();
      Console.Error.WriteLine($"Playing on the speakers stopped: {failure.Message}");
      error = $"Couldn't play \"{Current?.Title}\" on the host";
    });
  }

  public async ValueTask DisposeAsync()
  {
    await turn.WaitAsync();
    await Close();
  }
}
