// Opens a song for playing on the computer's speakers.
//
// Windows decodes it: Media Foundation reads MP3, AAC, Apple Lossless, FLAC, WMA and
// WAV, and Ogg Vorbis and Opus with Microsoft's Web Media Extensions. The file is
// opened so that it can still be renamed or have its tags saved while it plays.

using NAudio.Wave;

namespace AudioCentral.Playback;

public static class SongDecoder
{
  public static WaveStream Open(string file)
  {
    FileStream? stream = null;
    try
    {
      stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
      var reader = new StreamMediaFoundationReader(stream, new MediaFoundationReader.MediaFoundationReaderSettings { RepositionInRead = true },
        null, Path.GetFileName(file));
      return new Owning(reader, stream);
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
