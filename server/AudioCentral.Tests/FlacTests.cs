// The FLAC encoder: what it writes must decode to exactly what went in.

using System.Diagnostics;
using System.Security.Cryptography;
using AudioCentral.Audio;

namespace AudioCentral.Tests;

public class FlacTests
{
  static readonly string? FfmpegPath = Ffmpeg.Find([]);

  // Music-like test audio: tones, noise, silence, a loud stretch at the limits, and
  // channels that are alike but not the same.
  static byte[] MakePcm(int samples, int channels, int bits, int seed = 1)
  {
    var random = new Random(seed);
    var bytes = bits / 8;
    var pcm = new byte[samples * channels * bytes];
    var max = (1 << (bits - 1)) - 1;
    for (var i = 0; i < samples; i++)
    {
      var t = (double)i / 44100;
      var part = i * 6 / Math.Max(1, samples);
      for (var c = 0; c < channels; c++)
      {
        double v = part switch
        {
          0 => 0.5 * Math.Sin(2 * Math.PI * 440 * t) + 0.2 * Math.Sin(2 * Math.PI * (660 + c * 3) * t),
          1 => (random.NextDouble() * 2 - 1) * 0.3,
          2 => 0,
          3 => i % 50 < 25 ? 1 : -1.01,     // clipped square wave, at both limits
          4 => 0.4 * Math.Sin(2 * Math.PI * 100 * t) + (random.NextDouble() - 0.5) * 0.01,
          _ => c == 0 ? 0.3 * Math.Sin(2 * Math.PI * 220 * t) : -0.3 * Math.Sin(2 * Math.PI * 220 * t),
        };
        var s = (int)Math.Clamp(Math.Round(v * max), -max - 1, max);
        var at = (i * channels + c) * bytes;
        for (var b = 0; b < bytes; b++) pcm[at + b] = (byte)(s >> (8 * b));
      }
    }
    return pcm;
  }

  static byte[] Decode(string file, int bits)
  {
    var info = Ffmpeg.Start(FfmpegPath!, ["-hide_banner", "-loglevel", "error", "-i", file, "-f", bits == 16 ? "s16le" : "s24le", "pipe:1"]);
    using var p = Process.Start(info)!;
    var errors = p.StandardError.ReadToEndAsync();
    using var output = new MemoryStream();
    p.StandardOutput.BaseStream.CopyTo(output);
    p.WaitForExit();
    Assert.True(p.ExitCode == 0, errors.Result);
    Assert.Equal("", errors.Result.Trim());    // no CRC or other errors
    return output.ToArray();
  }

  [Theory]
  [InlineData(16, 2, 44100, 100_000)]
  [InlineData(24, 2, 96000, 50_001)]
  [InlineData(16, 1, 48000, 4096 * 3)]
  [InlineData(24, 6, 48000, 9_000)]
  [InlineData(16, 2, 44100, 100)]       // shorter than one block
  [InlineData(16, 2, 37800, 10_000)]    // a rate without its own code
  public void EncodesExactly(int bits, int channels, int rate, int samples)
  {
    if (FfmpegPath is null) return;     // ffmpeg is needed to check the result
    using var dir = new TempDir();
    var pcm = MakePcm(samples, channels, bits);
    var file = dir["song.flac"];
    using (var stream = File.Create(file))
    using (var flac = new FlacEncoder(stream, rate, channels, bits))
    {
      // In uneven pieces, as audio arrives from a drive or decoder.
      for (var at = 0; at < pcm.Length;)
      {
        var take = Math.Min(pcm.Length - at, 1 + (int)((long)at * 7919 % 20000));
        flac.Write(pcm.AsSpan(at, take));
        at += take;
      }
      flac.Finish();
    }
    Assert.Equal(pcm, Decode(file, bits));

    // The header has the length and checksum filled in.
    var head = File.ReadAllBytes(file).AsSpan(8, 34);
    var total = ((long)(head[13] & 0x0F) << 32) | (uint)(head[14] << 24 | head[15] << 16 | head[16] << 8 | head[17]);
    Assert.Equal(samples, total);
    Assert.Equal(MD5.HashData(pcm), head[18..34].ToArray());
    Assert.Equal(rate, (head[10] << 12) | (head[11] << 4) | (head[12] >> 4));
  }

  [Fact]
  public void WhatsWrittenSoFarPlaysWithoutTheHeaderFilledIn()
  {
    if (FfmpegPath is null) return;
    using var dir = new TempDir();
    var pcm = MakePcm(30_000, 2, 16);
    var file = dir["live.flac"];
    using (var stream = new NoSeeking(File.Create(file)))
    using (var flac = new FlacEncoder(stream, 44100, 2, 16))
    {
      flac.Write(pcm);
      flac.Finish();
    }
    Assert.Equal(pcm, Decode(file, 16));
  }

  [Fact]
  public void CompressesMusicLikeAudio()
  {
    var pcm = MakePcm(200_000, 2, 16);
    using var stream = new MemoryStream();
    using (var flac = new FlacEncoder(stream, 44100, 2, 16))
    {
      flac.Write(pcm);
      flac.Finish();
    }
    Assert.True(stream.Length < pcm.Length * 0.6, $"{stream.Length} of {pcm.Length}");
  }

  [Fact]
  public void RefusesWhatFlacCantHold()
  {
    Assert.Throws<NotSupportedException>(() => new FlacEncoder(new MemoryStream(), 44100, 2, 32));
    Assert.Throws<NotSupportedException>(() => new FlacEncoder(new MemoryStream(), 44100, 9, 16));
  }

  sealed class NoSeeking(Stream inner) : Stream
  {
    public override bool CanRead => false;
    public override bool CanSeek => false;
    public override bool CanWrite => true;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override void Flush() => inner.Flush();
    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => inner.Write(buffer, offset, count);
    public override void Write(ReadOnlySpan<byte> buffer) => inner.Write(buffer);

    protected override void Dispose(bool disposing)
    {
      if (disposing) inner.Dispose();
      base.Dispose(disposing);
    }
  }
}
