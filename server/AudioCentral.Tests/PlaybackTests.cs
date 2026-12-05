// Playing on the computer's speakers, tried with an output that plays to nowhere
// (faster than real time), so the tests make no sound.

using System.Diagnostics;
using System.Text.Json.Nodes;
using AudioCentral.Playback;
using NAudio.Wave;

namespace AudioCentral.Tests;

public class HostPlayerTests
{
  static (HostPlayer Player, List<HostState> Changes) Player(TempDir music, double speed = 20, bool available = true)
  {
    var changes = new List<HostState>();
    Func<Task<IWavePlayer>>? output = available ? () => Task.FromResult<IWavePlayer>(new SilentOutput(speed)) : null;
    var player = new HostPlayer(music.Path, output, Ffmpeg.Find([]), "TEST-PC", s =>
    {
      lock (changes) changes.Add(s);
    });
    return (player, changes);
  }

  static JsonNode Queue(params string[] paths) =>
    new JsonArray(paths.Select(p => (JsonNode)new JsonObject { ["path"] = p, ["title"] = Path.GetFileNameWithoutExtension(p), ["artist"] = "Band", ["duration"] = 1 }).ToArray());

  static async Task Until(Func<bool> done, double seconds = 5)
  {
    var clock = Stopwatch.StartNew();
    while (!done())
    {
      if (clock.Elapsed.TotalSeconds > seconds) throw new TimeoutException("Gave up waiting");
      await Task.Delay(20);
    }
  }

  [Fact]
  public async Task PlaysEachSongInTurnThenStops()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["Band", "Album", "01 One.wav"], seconds: 1);
    Audio.WriteWav(music["Band", "Album", "02 Two.wav"], seconds: 1);
    var (player, changes) = Player(music);
    await player.Play(Queue("Band/Album/01 One.wav", "Band/Album/02 Two.wav"), 0, "pl1");

    var s = player.State();
    Assert.True(s.Playing);
    Assert.False(s.Paused);
    Assert.Equal("Band/Album/01 One.wav", s.Track!.Path);
    Assert.Equal("pl1", s.Playlist);
    Assert.Equal(2, s.QueueLength);
    Assert.Equal("TEST-PC", s.Name);
    Assert.True(s.Available);

    await Until(() => player.State().Track is null);
    s = player.State();
    Assert.False(s.Playing);
    Assert.Equal(-1, s.Index);
    Assert.Null(s.Playlist);
    Assert.Null(s.Error);
    await Until(() => { lock (changes) return changes.Count > 0 && changes[^1].Track is null; });
    lock (changes) Assert.Contains(changes, c => c.Index == 1 && c.Playing);
    await player.DisposeAsync();
  }

  [Fact]
  public async Task PausesSeeksAndResumes()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["A", "song.wav"], seconds: 20);
    var (player, _) = Player(music, speed: 1);
    await player.Play(Queue("A/song.wav"), 0, null);
    await player.Pause();
    var s = player.State();
    Assert.False(s.Playing);
    Assert.True(s.Paused);

    // The queue said the song was 1 second long, so seeking stops there.
    await player.Seek(4);
    Assert.Equal(1, player.State().Position, 1);
    Assert.True(player.State().Paused);

    await player.Resume();
    s = player.State();
    Assert.True(s.Playing);
    Assert.False(s.Paused);
    await player.Stop();
    Assert.Null(player.State().Track);
    await player.DisposeAsync();
  }

  [Fact]
  public async Task SeeksWithinALongSong()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["A", "song.wav"], seconds: 20);
    var (player, _) = Player(music, speed: 1);
    var queue = new JsonArray(new JsonObject { ["path"] = "A/song.wav", ["title"] = "Song", ["artist"] = "Band", ["duration"] = 20 });
    await player.Play(queue, 0, null);
    await player.Seek(12);
    Assert.InRange(player.State().Position, 12, 13);
    await player.Seek(-5);
    Assert.InRange(player.State().Position, 0, 1);

    // Previous goes to the start of the song once it's more than 3 seconds in.
    await player.Seek(10);
    await player.Previous();
    Assert.InRange(player.State().Position, 0, 1);
    Assert.Equal(0, player.State().Index);
    await player.DisposeAsync();
  }

  [Fact]
  public async Task PreviousGoesBackNearTheStart()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["A", "1.wav"], seconds: 5);
    Audio.WriteWav(music["A", "2.wav"], seconds: 5);
    var (player, _) = Player(music, speed: 1);
    await player.Play(Queue("A/1.wav", "A/2.wav"), 1, null);
    await player.Previous();
    Assert.Equal(0, player.State().Index);
    await player.Next();
    Assert.Equal(1, player.State().Index);
    await player.Next();
    Assert.Null(player.State().Track);
    await player.DisposeAsync();
  }

  [Fact]
  public async Task KeepsTheVolumeInRange()
  {
    using var music = new TempDir();
    var (player, _) = Player(music);
    Assert.Equal(80, player.State().Volume);
    await player.SetVolume(150);
    Assert.Equal(100, player.State().Volume);
    await player.SetVolume(-3);
    Assert.Equal(0, player.State().Volume);
    await player.SetVolume(42.5);
    Assert.Equal(43, player.State().Volume);
    await player.SetVolume(double.NaN);
    Assert.Equal(43, player.State().Volume);
  }

  [Fact]
  public async Task PlaysOnlySongsInTheMusicFolder()
  {
    using var music = new TempDir();
    using var elsewhere = new TempDir();
    Audio.WriteWav(elsewhere["secret.wav"]);
    var (player, _) = Player(music);
    var outside = Path.GetRelativePath(music.Path, elsewhere["secret.wav"]).Replace('\\', '/');
    var e = await Assert.ThrowsAsync<InvalidOperationException>(() => player.Play(Queue(outside), 0, null));
    Assert.Equal("Song not found", e.Message);
    await Assert.ThrowsAsync<InvalidOperationException>(() => player.Play(Queue("missing.wav"), 0, null));
    await Assert.ThrowsAsync<InvalidOperationException>(() => player.Play(new JsonObject(), 0, null));
    Assert.Null(player.State().Track);
  }

  [Fact]
  public async Task SaysWhenTheComputerCantPlay()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["a.wav"]);
    var (player, _) = Player(music, available: false);
    Assert.False(player.State().Available);
    await Assert.ThrowsAsync<InvalidOperationException>(() => player.Play(Queue("a.wav"), 0, null));
  }

  [Fact]
  public async Task ReportsASongThatWontPlay()
  {
    using var music = new TempDir();
    File.WriteAllText(music["broken.mp3"], "not really a song");
    var changes = new List<HostState>();
    var player = new HostPlayer(music.Path, () => Task.FromResult<IWavePlayer>(new SilentOutput(20)), null, "TEST-PC", changes.Add);
    await player.Play(Queue("broken.mp3"), 0, null);
    var s = player.State();
    Assert.False(s.Playing);
    Assert.Equal("Couldn't play \"broken\" on the host", s.Error);
    Assert.Equal("broken.mp3", s.Track!.Path);
  }

  [Fact]
  public async Task CanRenameAndRetagASongWhileItPlays()
  {
    using var music = new TempDir();
    Audio.WriteWav(music["A", "song.wav"], seconds: 20);
    var (player, _) = Player(music, speed: 1);
    await player.Play(Queue("A/song.wav"), 0, null);
    File.Move(music["A", "song.wav"], music["A", "renamed.wav"]);
    // Saving tags replaces the file with a new copy.
    Audio.WriteWav(music["A", "new.wav"], seconds: 1);
    await AudioCentral.Library.SongTags.Replace(music["A", "new.wav"], music["A", "renamed.wav"]);
    Assert.Equal(1, new FileInfo(music["A", "renamed.wav"]).Length / 16000.0, 1);
    Assert.True(player.State().Playing);
    await player.Stop();
    Assert.Equal(["renamed.wav"], Directory.GetFiles(music["A"]).Select(Path.GetFileName));
    await player.DisposeAsync();
  }
}

public class SongDecoderTests
{
  static readonly string? FfmpegPath = Ffmpeg.Find([]);

  [Fact]
  public void FfmpegDecodesAndSeeks()
  {
    using var dir = new TempDir();
    var wav = Audio.WriteWav(dir["source.wav"], seconds: 2);
    var song = dir["song.opus"];
    using (var run = Process.Start(Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-i", wav, "-c:a", "libopus", song]))!)
    {
      run.WaitForExit();
      Assert.Equal(0, run.ExitCode);
    }

    using var stream = new FfmpegStream(FfmpegPath!, song);
    Assert.Equal(2, stream.TotalTime.TotalSeconds, 1);
    var buffer = new byte[stream.WaveFormat.AverageBytesPerSecond];
    var total = 0L;
    int n;
    while ((n = stream.Read(buffer)) > 0) total += n;
    Assert.Equal(2.0, (double)total / stream.WaveFormat.AverageBytesPerSecond, 1);

    stream.CurrentTime = TimeSpan.FromSeconds(1.5);
    total = 0;
    while ((n = stream.Read(buffer)) > 0) total += n;
    Assert.Equal(0.5, (double)total / stream.WaveFormat.AverageBytesPerSecond, 1);
  }

  [Fact]
  public void WindowsDecodesCommonKinds()
  {
    using var dir = new TempDir();
    var wav = Audio.WriteWav(dir["source.wav"], seconds: 1);
    foreach (var (ext, codec) in new[] { (".mp3", "libmp3lame"), (".m4a", "aac"), (".flac", "flac"), (".alac.m4a", "alac") })
    {
      var song = dir[$"song{ext}"];
      using (var run = Process.Start(Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-i", wav, "-c:a", codec, song]))!)
      {
        run.WaitForExit();
        Assert.Equal(0, run.ExitCode);
      }
      // No ffmpeg to fall back on: Windows must read it.
      using var reader = SongDecoder.Open(song, null);
      // MP3 adds a little silence at each end.
      Assert.InRange(reader.TotalTime.TotalSeconds, 0.95, 1.3);
      Assert.True(reader.Read(new byte[4096]) > 0, ext);
    }
  }
}
