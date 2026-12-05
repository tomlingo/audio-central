// An audio output that plays to nowhere, at the speed of real playback (or faster).
// Tests use it, and so can a test server (HOST_PLAYBACK=silent), so that trying out
// the computer's speakers doesn't make a sound.

using NAudio.Wave;

namespace AudioCentral.Playback;

public sealed class SilentOutput(double speed = 1) : IWavePlayer
{
  IWaveProvider? source;
  Thread? thread;
  volatile PlaybackState state = PlaybackState.Stopped;

  public event EventHandler<StoppedEventArgs>? PlaybackStopped;
  public float Volume { get; set; } = 1;
  public PlaybackState PlaybackState => state;
  public WaveFormat OutputWaveFormat => source?.WaveFormat ?? WaveFormat.CreateIeeeFloatWaveFormat(48000, 2);

  public void Init(IWaveProvider waveProvider) => source = waveProvider;

  public void Play()
  {
    if (source is null) throw new InvalidOperationException("Not initialised");
    if (state == PlaybackState.Paused)
    {
      state = PlaybackState.Playing;
      return;
    }
    if (state == PlaybackState.Playing) return;
    state = PlaybackState.Playing;
    thread = new Thread(Run) { IsBackground = true, Name = "Silent output" };
    thread.Start();
  }

  public void Pause()
  {
    if (state == PlaybackState.Playing) state = PlaybackState.Paused;
  }

  public void Stop()
  {
    if (state == PlaybackState.Stopped) return;
    state = PlaybackState.Stopped;
    if (thread != Thread.CurrentThread) thread?.Join();
  }

  // Takes sound as fast as real playback would (or faster), in 10 millisecond pieces.
  void Run()
  {
    var format = source!.WaveFormat;
    var buffer = new byte[Math.Max(format.BlockAlign, format.AverageBytesPerSecond / 100 / format.BlockAlign * format.BlockAlign)];
    var clock = System.Diagnostics.Stopwatch.StartNew();
    var played = TimeSpan.Zero;     // how much sound has been taken
    var pausedFor = TimeSpan.Zero;
    Exception? error = null;
    try
    {
      while (state != PlaybackState.Stopped)
      {
        if (state == PlaybackState.Paused)
        {
          var pausedAt = clock.Elapsed;
          while (state == PlaybackState.Paused) Thread.Sleep(5);
          pausedFor += clock.Elapsed - pausedAt;
          continue;
        }
        var ahead = played / speed - (clock.Elapsed - pausedFor);
        if (ahead > TimeSpan.Zero)
        {
          Thread.Sleep(ahead);
          continue;
        }
        var n = source.Read(buffer);
        if (n == 0)
        {
          state = PlaybackState.Stopped;
          break;
        }
        played += TimeSpan.FromSeconds((double)n / format.AverageBytesPerSecond);
      }
    }
    catch (Exception e)
    {
      error = e;
      state = PlaybackState.Stopped;
    }
    PlaybackStopped?.Invoke(this, new StoppedEventArgs(error));
  }

  public void Dispose() => Stop();
}
