// Details of MP4 (.m4a) files that TagLib# reads differently from what Audio Central
// wants:
// - Apple Lossless keeps its real sample rate and bit depth in a small "magic cookie"
//   inside the file's index (moov). The sample entry's own rate field only holds up
//   to 65535 Hz, so 88.2 and 96 kHz songs are misreported by tag readers that use it.
// - The bitrate is worked out from the size of the audio itself (mdat) and rounded,
//   so a 255.8 kbps iTunes song shows as 256 kbps, and Apple Lossless songs get one.

using System.Buffers.Binary;

namespace AudioCentral.Library;

public sealed record Mp4Details(int? SampleRate, int? BitsPerSample, long? AudioBytes);

public static class Mp4Header
{
  public static Mp4Details? Read(string file)
  {
    try
    {
      using var stream = File.OpenRead(file);
      var boxes = TopLevelBoxes(stream).ToList();
      var mdat = boxes.Where(b => b.Type == "mdat").Select(b => (long?)b.Size).Sum();
      (int, int)? cookie = null;
      var moov = boxes.FirstOrDefault(b => b.Type == "moov");
      if (moov.Type is not null && moov.Size <= 64 * 1024 * 1024)
      {
        var data = new byte[moov.Size];
        stream.Position = moov.Start;
        stream.ReadExactly(data);
        cookie = FindAlacCookie(data);
      }
      return new Mp4Details(cookie?.Item1, cookie?.Item2, mdat > 0 ? mdat : null);
    }
    catch (IOException)
    {
      return null;
    }
  }

  // Each top-level box's type, and where its content (after its header) starts and
  // how long it is.
  static IEnumerable<(string Type, long Start, long Size)> TopLevelBoxes(Stream stream)
  {
    var header = new byte[16];
    long position = 0;
    var end = stream.Length;
    while (position + 8 <= end)
    {
      stream.Position = position;
      stream.ReadExactly(header, 0, 8);
      long size = BinaryPrimitives.ReadUInt32BigEndian(header);
      var type = System.Text.Encoding.ASCII.GetString(header, 4, 4);
      var headerSize = 8;
      if (size == 1)
      {
        stream.ReadExactly(header, 8, 8);
        size = (long)BinaryPrimitives.ReadUInt64BigEndian(header.AsSpan(8));
        headerSize = 16;
      }
      else if (size == 0)
      {
        size = end - position;   // runs to the end of the file
      }
      if (size < headerSize) yield break;
      yield return (type, position + headerSize, Math.Min(size, end - position) - headerSize);
      position += size;
    }
  }

  // The cookie is a 36-byte "alac" box: size, "alac", version and flags, then
  // frameLength(4) compatibleVersion(1) bitDepth(1) pb mb kb(3) channels(1)
  // maxRun(2) maxFrameBytes(4) avgBitRate(4) sampleRate(4).
  internal static (int SampleRate, int BitsPerSample)? FindAlacCookie(ReadOnlySpan<byte> moov)
  {
    ReadOnlySpan<byte> marker = [0, 0, 0, 36, (byte)'a', (byte)'l', (byte)'a', (byte)'c'];
    var offset = 0;
    while (true)
    {
      var found = moov[offset..].IndexOf(marker);
      if (found < 0) return null;
      var at = offset + found;
      if (at + 36 <= moov.Length)
      {
        var bits = moov[at + 17];
        var rate = BinaryPrimitives.ReadUInt32BigEndian(moov[(at + 32)..]);
        if (bits is 16 or 20 or 24 or 32 && rate is > 0 and <= 768_000) return ((int)rate, bits);
      }
      offset = at + 1;
    }
  }
}
