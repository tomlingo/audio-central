// Exactly where the music starts and ends in a decoded song, in samples.
//
// MP3 encoders add a little silence at each end. LAME and others note how much in the first frame, so it can be left out.

using System.Buffers.Binary;
using AudioCentral.Playback;

namespace AudioCentral.Audio;

// Skip: samples to leave out at the start. Length: samples of music after that.
public readonly record struct SongLength(long Skip, long Length)
{
  // MP3 decoders run 529 samples behind. Windows' leaves out 528 of them itself.
  const int DecoderDelay = 1;

  public static SongLength Of(string file)
  {
    using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
    {
      var known = Path.GetExtension(file).ToLowerInvariant() switch
      {
        ".flac" => Flac(stream),
        ".mp3" => Mp3(stream),
        _ => null,
      };
      if (known is SongLength length) return length;
    }
    // The file doesn't say: decode it and count.
    using var reader = SongDecoder.Open(file);
    var buffer = new byte[reader.WaveFormat.BlockAlign * 8192];
    long bytes = 0;
    int n;
    while ((n = reader.Read(buffer, 0, buffer.Length)) > 0) bytes += n;
    return new SongLength(0, bytes / reader.WaveFormat.BlockAlign);
  }

  // Past any ID3 tag at the start.
  static void SkipId3(Stream s)
  {
    var head = new byte[10];
    if (s.ReadAtLeast(head, 10, false) == 10 && head.AsSpan(0, 3).SequenceEqual("ID3"u8))
    {
      s.Position = 10 + (head[6] << 21 | head[7] << 14 | head[8] << 7 | head[9]) + ((head[5] & 0x10) != 0 ? 10 : 0);
    }
    else
    {
      s.Position = 0;
    }
  }

  static SongLength? Flac(Stream s)
  {
    SkipId3(s);
    var head = new byte[26];
    if (s.ReadAtLeast(head, head.Length, false) < head.Length || !head.AsSpan(0, 4).SequenceEqual("fLaC"u8)) return null;
    var total = (long)(head[21] & 0x0F) << 32 | BinaryPrimitives.ReadUInt32BigEndian(head.AsSpan(22));
    return total > 0 ? new SongLength(0, total) : null;
  }

  static SongLength? Mp3(Stream s)
  {
    SkipId3(s);
    var frame = new byte[200];
    if (s.ReadAtLeast(frame, frame.Length, false) < frame.Length) return null;
    if (frame[0] != 0xFF || (frame[1] & 0xE0) != 0xE0) return null;
    var mpeg1 = (frame[1] & 0x18) == 0x18;
    var mono = (frame[3] & 0xC0) == 0xC0;
    var at = 4 + (mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
    var tag = frame.AsSpan(at);
    if (!tag[..4].SequenceEqual("Xing"u8) && !tag[..4].SequenceEqual("Info"u8)) return null;
    // Only the full header, with every part in it, has the silence noted after it.
    if ((tag[7] & 0x0F) != 0x0F) return null;
    var frames = BinaryPrimitives.ReadUInt32BigEndian(tag[8..]);
    var encoder = tag[120..];
    if (encoder[0] == 0) return null;
    var delay = encoder[21] << 4 | encoder[22] >> 4;
    var padding = (encoder[22] & 0x0F) << 8 | encoder[23];
    var length = (long)frames * (mpeg1 ? 1152 : 576) - delay - padding;
    return length > 0 ? new SongLength(delay + DecoderDelay, length) : null;
  }
}
