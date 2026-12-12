// Songs joined into one stream: what comes out must be the songs end to end, with
// nothing added, lost or changed at the joins.

using System.Diagnostics;
using System.Runtime.InteropServices;
using AudioCentral.Audio;
using AudioCentral.Playback;

namespace AudioCentral.Tests;

public class JoinedTests
{
  static readonly string? FfmpegPath = Ffmpeg.Find();

  // One long piece of music-like 16-bit stereo, to cut into songs.
  static short[] Music(int samples)
  {
    var random = new Random(5);
    var pcm = new short[samples * 2];
    double low = 0;
    for (var i = 0; i < samples; i++)
    {
      low = low * 0.9 + (random.NextDouble() - 0.5) * 0.1;      // soft noise, different everywhere
      var tone = 0.3 * Math.Sin(i * 0.05) + 0.2 * Math.Sin(i * 0.013);
      pcm[i * 2] = (short)((tone + low) * 20000);
      pcm[i * 2 + 1] = (short)((tone - low) * 20000);
    }
    return pcm;
  }

  static void SaveFlac(string file, ReadOnlySpan<short> pcm)
  {
    using var stream = File.Create(file);
    using var flac = new FlacEncoder(stream, 44100, 2, 16);
    flac.Write(MemoryMarshal.AsBytes(pcm));
    flac.Finish();
  }

  static void SaveMp3(string file, ReadOnlySpan<short> pcm)
  {
    using var stream = File.Create(file);
    using var mp3 = new Mp3Encoder(stream, 44100);
    mp3.Write(MemoryMarshal.AsBytes(pcm));
    mp3.Finish();
  }

  static short[] Decode(string file)
  {
    using var p = Process.Start(Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "warning", "-i", file, "-f", "s16le", "pipe:1"]))!;
    var errors = p.StandardError.ReadToEndAsync();
    using var output = new MemoryStream();
    p.StandardOutput.BaseStream.CopyTo(output);
    p.WaitForExit();
    Assert.Equal("", errors.Result.Trim());
    return MemoryMarshal.Cast<byte, short>(output.ToArray()).ToArray();
  }

  // The stream's files, saved as a browser would fetch them. Plays from the list.
  static short[] Play(JoinedSongs joined, string dir, IEnumerable<int>? order = null)
  {
    Directory.CreateDirectory(dir);
    foreach (var i in order ?? Enumerable.Range(0, joined.PieceCount)) File.WriteAllBytes(Path.Combine(dir, $"{i}.m4s"), joined.Piece(i));
    File.WriteAllBytes(Path.Combine(dir, "header.mp4"), joined.Header());
    File.WriteAllText(Path.Combine(dir, "songs.m3u8"), joined.Playlist());
    return Decode(Path.Combine(dir, "songs.m3u8"));
  }

  static readonly int[] Cuts = [0, 400_001, 400_777, 900_123, 1_300_000];

  [Fact]
  public void FlacSongsJoinExactly()
  {
    if (FfmpegPath is null) return;
    using var dir = new TempDir();
    var music = Music(Cuts[^1]);
    var files = new List<string>();
    for (var i = 0; i + 1 < Cuts.Length; i++)
    {
      files.Add(dir[$"{i}.flac"]);
      SaveFlac(files[i], music.AsSpan(Cuts[i] * 2, (Cuts[i + 1] - Cuts[i]) * 2));
    }
    using var joined = new JoinedSongs(files);
    Assert.Equal(Cuts[..^1].Select(c => c / 44100.0), joined.Songs.Select(s => s.Start));
    Assert.Equal(music, Play(joined, dir["forwards"]));
    // Pieces asked for in any order, as when seeking, are the same.
    using var again = new JoinedSongs(files);
    Assert.Equal(music, Play(again, dir["backwards"], Enumerable.Range(0, again.PieceCount).Reverse()));
  }

  [Fact]
  public void Mp3SongsJoinWithoutTheSilenceTheEncoderAdds()
  {
    if (FfmpegPath is null) return;
    using var dir = new TempDir();
    var music = Music(Cuts[^1]);
    int[] cuts = [0, Cuts[1], Cuts[3], Cuts[4]];
    var files = new List<string>();
    for (var i = 0; i + 1 < cuts.Length; i++)
    {
      files.Add(dir[$"{i}.mp3"]);
      SaveMp3(files[i], music.AsSpan(cuts[i] * 2, (cuts[i + 1] - cuts[i]) * 2));
    }
    using var joined = new JoinedSongs(files);
    Assert.Equal(cuts[..^1].Select(c => c / 44100.0), joined.Songs.Select(s => s.Start));
    var played = Play(joined, dir["out"]);
    Assert.Equal(music.Length, played.Length);
    // MP3 isn't exact, but in every song the closest match must be with no shift.
    for (var i = 0; i + 1 < cuts.Length; i++)
    {
      double Difference(int shift)
      {
        double sum = 0;
        for (var s = cuts[i] + 5000; s < cuts[i] + 15000; s++) sum += Math.Pow(played[(s + shift) * 2] - music[s * 2], 2);
        return sum;
      }
      Assert.Equal(0, Enumerable.Range(-1500, 3001).MinBy(Difference));
    }
    // Nor may there be a quiet moment either side of a join: no short stretch there is
    // much further from the music than the rest of the song is.
    double Error(int from) => Enumerable.Range(from, 64).Sum(s => Math.Pow(played[s * 2] - music[s * 2], 2));
    var usual = Enumerable.Range(0, 500).Select(i => Error(50_000 + i * 64)).Max();
    foreach (var join in cuts[1..^1])
    {
      var worst = Enumerable.Range(-40, 80).Select(i => Error(join + i * 64)).Max();
      Assert.True(worst < usual * 10, $"{worst:E2} at {join}, usually up to {usual:E2}");
    }
  }

  [Fact]
  public void SongsAreJoinedUpToOneThatDoesntMatch()
  {
    using var dir = new TempDir();
    var music = Music(50_000);
    SaveFlac(dir["a.flac"], music);
    using (var stream = File.Create(dir["b.flac"]))
    using (var flac = new FlacEncoder(stream, 48000, 2, 16))
    {
      flac.Write(MemoryMarshal.AsBytes(music.AsSpan()));
      flac.Finish();
    }
    File.Copy(dir["a.flac"], dir["c.flac"]);
    File.WriteAllText(dir["broken.flac"], "not a song");
    Assert.Throws<ProblemException>(() => new JoinedSongs([dir["a.flac"], dir["b.flac"]]));
    Assert.Throws<ProblemException>(() => new JoinedSongs([]));
    Assert.Equal([dir["a.flac"], dir["c.flac"]], JoinedSongs.Choose([dir["a.flac"], dir["c.flac"], dir["b.flac"], dir["a.flac"]]));
    Assert.Equal([dir["b.flac"]], JoinedSongs.Choose([dir["b.flac"], dir["a.flac"]]));
    Assert.Empty(JoinedSongs.Choose([dir["broken.flac"], dir["a.flac"]]));
    using var list = new JoinedSongsList();
    Assert.Null(list.Open([dir["broken.flac"]]));
    var joined = list.Open([dir["a.flac"], dir["c.flac"], dir["b.flac"]])!;
    Assert.Equal(2, joined.Songs.Count());
    Assert.Same(joined, list.Find(joined.Id));
  }
}
