// Opens a song for playing on the computer's speakers.
//
// Windows decodes it (Media Foundation reads MP3, AAC, Apple Lossless, FLAC, WMA and
// WAV). The file is opened so that it can still be renamed or have its tags saved
// while it plays. Anything Windows can't decode (Ogg Vorbis or Opus without the
// extensions installed, say) is decoded by ffmpeg instead.

using System.Diagnostics;
using NAudio.Wave;

namespace AudioCentral.Playback;

public static class SongDecoder
{
  public static WaveStream Open(string file, string? ffmpeg)
  {
    FileStream? stream = null;
    try
    {
      stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
      var reader = new StreamMediaFoundationReader(stream, new MediaFoundationReader.MediaFoundationReaderSettings { RepositionInRead = true },
        null, Path.GetFileName(file));
      return new Owning(reader, stream);
    }
    catch (Exception) when (ffmpeg is not null)
    {
      stream?.Dispose();
      return new FfmpegStream(ffmpeg, file);
    }
    catch
    {
      stream?.Dispose();
      throw;
    }
  }

  // A reader that closes the file it reads when it's disposed.
  sealed class Owning(WaveStream inner, Stream file) : WaveStream
  {
    public override WaveFormat WaveFormat => inner.WaveFormat;
    public override long Length => inner.Length;
    public override long Position { get => inner.Position; set => inner.Position = value; }
    public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
    public override int Read(Span<byte> buffer) => inner.Read(buffer);

    protected override void Dispose(bool disposing)
    {
      if (disposing)
      {
        inner.Dispose();
        file.Dispose();
      }
      base.Dispose(disposing);
    }
  }
}

// A song decoded by ffmpeg into 48 kHz stereo samples. Moving to another position
// starts ffmpeg again from there.
public sealed class FfmpegStream : WaveStream
{
  readonly string ffmpeg, file;
  readonly long length;
  long position;
  Process? proc;
  Stream? pipe;

  public FfmpegStream(string ffmpeg, string file)
  {
    this.ffmpeg = ffmpeg;
    this.file = file;
    double seconds;
    using (var tags = TagLib.File.Create(file, TagLib.ReadStyle.Average)) seconds = tags.Properties?.Duration.TotalSeconds ?? 0;
    length = (long)(seconds * WaveFormat.AverageBytesPerSecond) / WaveFormat.BlockAlign * WaveFormat.BlockAlign;
  }

  public override WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(48000, 2);
  public override long Length => length;

  public override long Position
  {
    get => position;
    set
    {
      Shut();
      position = Math.Clamp(value, 0, length) / WaveFormat.BlockAlign * WaveFormat.BlockAlign;
    }
  }

  public override int Read(byte[] buffer, int offset, int count) => Read(buffer.AsSpan(offset, count));

  public override int Read(Span<byte> buffer)
  {
    if (pipe is null) Start();
    var total = 0;
    while (total < buffer.Length)
    {
      var n = pipe!.Read(buffer[total..]);
      if (n == 0) break;
      total += n;
    }
    position += total;
    return total;
  }

  void Start()
  {
    var seconds = (double)position / WaveFormat.AverageBytesPerSecond;
    var info = Ffmpeg.Start(ffmpeg, ["-hide_banner", "-loglevel", "error", "-ss", seconds.ToString(System.Globalization.CultureInfo.InvariantCulture),
      "-i", file, "-vn", "-f", "f32le", "-ac", "2", "-ar", "48000", "pipe:1"]);
    proc = Process.Start(info) ?? throw new InvalidOperationException("ffmpeg didn't start");
    _ = proc.StandardError.ReadToEndAsync();
    pipe = proc.StandardOutput.BaseStream;
  }

  void Shut()
  {
    if (proc is null) return;
    try
    {
      if (!proc.HasExited) proc.Kill();
    }
    catch
    {
      // Already gone.
    }
    proc.Dispose();
    proc = null;
    pipe = null;
  }

  protected override void Dispose(bool disposing)
  {
    if (disposing) Shut();
    base.Dispose(disposing);
  }
}
