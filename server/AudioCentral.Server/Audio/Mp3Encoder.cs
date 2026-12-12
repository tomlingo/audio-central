// An MP3 encoder, for CD rips: LAME (libmp3lame.dll, from the NAudio.Lame package) at
// its best variable bitrate quality, V0, which averages about 245 kbps.
//
// LAME leaves room for a header in the first frame. Once the last frame is written
// it's filled in with the song's length, where to seek to, and how much silence the
// encoder added at each end, so players show the right time and can leave no gaps.

using System.Runtime.InteropServices;

namespace AudioCentral.Audio;

public sealed partial class Mp3Encoder : IDisposable
{
  const int VbrMtrh = 4;      // LAME's own choice of variable bitrate method
  const float V0 = 0;
  const int FlushBytes = 7200;

  readonly Stream output;
  readonly long start;
  readonly byte[] frameHeader = new byte[2880];     // the largest MP3 frame
  byte[] encoded = [];
  nint lame;
  bool finished;

  // 16-bit stereo. The output must be able to seek, for the header.
  public Mp3Encoder(Stream output, int sampleRate)
  {
    if (!output.CanSeek) throw new ArgumentException("MP3 encoding needs an output that can seek", nameof(output));
    this.output = output;
    start = output.Position;
    lame = Init();
    if (lame == 0) throw new InvalidOperationException("the MP3 encoder didn't start");
    try
    {
      Check(SetInSampleRate(lame, sampleRate));
      Check(SetNumChannels(lame, 2));
      Check(SetVbr(lame, VbrMtrh));
      Check(SetVbrQuality(lame, V0));
      Check(SetWriteVbrTag(lame, 1));
      SetWriteId3Automatically(lame, 0);      // TagLib# writes the tags
      Check(InitParams(lame));
    }
    catch
    {
      Dispose();
      throw;
    }
  }

  // Little-endian signed 16-bit PCM, left and right in turn. Pieces must end on a whole
  // sample, as a CD's sectors do.
  public void Write(ReadOnlySpan<byte> pcm)
  {
    ObjectDisposedException.ThrowIf(lame == 0, this);
    if (finished) throw new InvalidOperationException("The encoder has finished");
    if (pcm.Length % 4 != 0) throw new ArgumentException("The audio ended part way through a sample", nameof(pcm));
    if (pcm.IsEmpty) return;
    var samples = pcm.Length / 4;
    // The most LAME says it can need.
    var room = samples * 5 / 4 + FlushBytes;
    if (encoded.Length < room) encoded = new byte[room];
    var count = Check(EncodeInterleaved(lame, MemoryMarshal.Cast<byte, short>(pcm), samples, encoded, encoded.Length));
    output.Write(encoded, 0, count);
  }

  // Writes the last frames and fills in the header. Call once all audio is written.
  public void Finish()
  {
    ObjectDisposedException.ThrowIf(lame == 0, this);
    if (finished) return;
    finished = true;
    if (encoded.Length < FlushBytes) encoded = new byte[FlushBytes];
    output.Write(encoded, 0, Check(EncodeFlush(lame, encoded, encoded.Length)));
    var length = (int)GetLameTagFrame(lame, frameHeader, (nuint)frameHeader.Length);
    if (length <= 0 || length > frameHeader.Length) throw new InvalidOperationException("the MP3 encoder didn't give a header");
    var end = output.Position;
    output.Position = start;
    output.Write(frameHeader, 0, length);
    output.Position = end;
    output.Flush();
  }

  public void Dispose()
  {
    if (lame != 0) Close(lame);
    lame = 0;
  }

  static int Check(int result) => result >= 0 ? result : throw new InvalidOperationException($"the MP3 encoder failed ({result})");

  const string Dll = "libmp3lame";

  [LibraryImport(Dll, EntryPoint = "lame_init")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial nint Init();

  [LibraryImport(Dll, EntryPoint = "lame_set_in_samplerate")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int SetInSampleRate(nint lame, int rate);

  [LibraryImport(Dll, EntryPoint = "lame_set_num_channels")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int SetNumChannels(nint lame, int channels);

  [LibraryImport(Dll, EntryPoint = "lame_set_VBR")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int SetVbr(nint lame, int mode);

  [LibraryImport(Dll, EntryPoint = "lame_set_VBR_quality")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int SetVbrQuality(nint lame, float quality);

  [LibraryImport(Dll, EntryPoint = "lame_set_bWriteVbrTag")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int SetWriteVbrTag(nint lame, int on);

  [LibraryImport(Dll, EntryPoint = "lame_set_write_id3tag_automatic")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial void SetWriteId3Automatically(nint lame, int on);

  [LibraryImport(Dll, EntryPoint = "lame_init_params")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int InitParams(nint lame);

  [LibraryImport(Dll, EntryPoint = "lame_encode_buffer_interleaved")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int EncodeInterleaved(nint lame, ReadOnlySpan<short> pcm, int samples, [Out] byte[] into, int size);

  [LibraryImport(Dll, EntryPoint = "lame_encode_flush")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int EncodeFlush(nint lame, [Out] byte[] into, int size);

  [LibraryImport(Dll, EntryPoint = "lame_get_lametag_frame")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial nuint GetLameTagFrame(nint lame, [Out] byte[] into, nuint size);

  [LibraryImport(Dll, EntryPoint = "lame_close")]
  [UnmanagedCallConv(CallConvs = [typeof(System.Runtime.CompilerServices.CallConvCdecl)])]
  private static partial int Close(nint lame);
}
