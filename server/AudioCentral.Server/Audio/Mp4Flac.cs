// Wraps FLAC frames in MP4 pieces, the way Safari's streaming (HLS) wants them: one
// header for the whole stream, then pieces that each say where they belong in time.
//
// See ISO/IEC 14496-12 for the boxes, and "Encapsulation of FLAC in ISO Base Media
// File Format" for the two FLAC ones.

using System.Buffers.Binary;

namespace AudioCentral.Audio;

public static class Mp4Flac
{
  public static byte[] Header(int sampleRate, int channels, int bits)
  {
    // FLAC's own header: block sizes, then the format; the rest is unknown.
    var info = new byte[34];
    BinaryPrimitives.WriteUInt16BigEndian(info, FlacEncoder.BlockSize);
    BinaryPrimitives.WriteUInt16BigEndian(info.AsSpan(2), FlacEncoder.BlockSize);
    BinaryPrimitives.WriteUInt64BigEndian(info.AsSpan(10),
      (ulong)sampleRate << 44 | (ulong)(channels - 1) << 41 | (ulong)(bits - 1) << 36);

    byte[] matrix = [.. U32(0x10000), .. U32(0), .. U32(0), .. U32(0), .. U32(0x10000), .. U32(0), .. U32(0), .. U32(0), .. U32(0x40000000)];
    var flac = Box("fLaC",
      new byte[6], U16(1), new byte[8], U16(channels), U16(bits), U32(0),
      // The rate field only goes up to 65535; FLAC's own header has the real one.
      U32(sampleRate <= 65535 ? (uint)sampleRate << 16 : 0),
      Box("dfLa", U32(0), [0x80, 0, 0, 34], info));
    return
    [
      .. Box("ftyp", "iso6"u8.ToArray(), U32(0), "iso6"u8.ToArray(), "mp41"u8.ToArray()),
      .. Box("moov",
        Box("mvhd", U32(0), U32(0), U32(0), U32((uint)sampleRate), U32(0), U32(0x10000), U16(0x0100), new byte[10], matrix, new byte[24], U32(2)),
        Box("trak",
          Box("tkhd", U32(7), U32(0), U32(0), U32(1), U32(0), U32(0), new byte[8], U16(0), U16(0), U16(0x0100), U16(0), matrix, U32(0), U32(0)),
          Box("mdia",
            Box("mdhd", U32(0), U32(0), U32(0), U32((uint)sampleRate), U32(0), U16(0x55C4), U16(0)),
            Box("hdlr", U32(0), U32(0), "soun"u8.ToArray(), new byte[12], "Audio\0"u8.ToArray()),
            Box("minf",
              Box("smhd", U32(0), U32(0)),
              Box("dinf", Box("dref", U32(0), U32(1), Box("url ", U32(1)))),
              Box("stbl",
                Box("stsd", U32(0), U32(1), flac),
                Box("stts", U32(0), U32(0)),
                Box("stsc", U32(0), U32(0)),
                Box("stsz", U32(0), U32(0), U32(0)),
                Box("stco", U32(0), U32(0)))))),
        Box("mvex", Box("trex", U32(0), U32(1), U32(1), U32(0), U32(0), U32(0)))),
    ];
  }

  // A piece: whole FLAC frames, the sample the first one starts at, and how many
  // samples each holds.
  public static byte[] Piece(int number, long start, IReadOnlyList<(byte[] Data, int Samples)> frames)
  {
    byte[] Moof(int dataOffset) => Box("moof",
      Box("mfhd", U32(0), U32((uint)number + 1)),
      Box("traf",
        Box("tfhd", U32(0x020000), U32(1)),                   // data is found from the start of this box
        Box("tfdt", U32(0x01000000), U64((ulong)start)),
        Box("trun", U32(0x000301), U32((uint)frames.Count), U32((uint)dataOffset),
          [.. frames.SelectMany(f => (byte[])[.. U32((uint)f.Samples), .. U32((uint)f.Data.Length)])])));
    var moof = Moof(Moof(0).Length + 8);
    var data = Box("mdat", [.. frames.Select(f => f.Data)]);
    return [.. moof, .. data];
  }

  static byte[] Box(string type, params byte[][] parts)
  {
    var box = new byte[8 + parts.Sum(p => p.Length)];
    BinaryPrimitives.WriteUInt32BigEndian(box, (uint)box.Length);
    for (var i = 0; i < 4; i++) box[4 + i] = (byte)type[i];
    var at = 8;
    foreach (var p in parts)
    {
      p.CopyTo(box, at);
      at += p.Length;
    }
    return box;
  }

  static byte[] U16(int v) => [(byte)(v >> 8), (byte)v];
  static byte[] U32(uint v) => [(byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v];
  static byte[] U64(ulong v) => [.. U32((uint)(v >> 32)), .. U32((uint)v)];
}
