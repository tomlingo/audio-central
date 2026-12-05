// The computer's CD drive, read directly through Windows (the CD-ROM driver's own
// requests), rather than through ffmpeg: the drive's table of contents, the raw audio
// of any part of the disc, whether the disc has changed, and ejecting it.

using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace AudioCentral.Cd;

// A track in the disc's table of contents. Start is in sectors (75 a second) from
// the start of the disc's audio.
public sealed record CdTocTrack(int Number, int Start, bool Audio);

// The table of contents: every track, and where the disc ends.
public sealed record CdToc(IReadOnlyList<CdTocTrack> Tracks, int LeadOut)
{
  public const int SectorsPerSecond = 75;
  public const int BytesPerSector = 2352;     // 588 stereo 16-bit samples at 44.1 kHz

  // The audio tracks, each with where it ends. On a disc with a data session after
  // the audio (an "enhanced CD"), the audio ends 11400 sectors before the data starts.
  public IReadOnlyList<(int Number, int Start, int End)> AudioTracks()
  {
    var list = new List<(int, int, int)>();
    for (var i = 0; i < Tracks.Count; i++)
    {
      var t = Tracks[i];
      if (!t.Audio) continue;
      int end;
      if (i + 1 < Tracks.Count) end = Tracks[i + 1].Audio ? Tracks[i + 1].Start : Tracks[i + 1].Start - 11400;
      else end = LeadOut;
      list.Add((t.Number, t.Start, end));
    }
    return list;
  }

  // Identifies the disc's track layout, to notice when another disc goes in.
  public string Signature => string.Join(",", Tracks.Select(t => $"{t.Number}:{t.Start}:{(t.Audio ? "a" : "d")}")) + $"|{LeadOut}";
}

public interface ICdDrive
{
  string Name { get; }    // "D:"
  // Counts disc changes, or null when there's no disc. Doesn't wake the drive.
  uint? MediaChanges();
  // The table of contents, or null when there's no disc.
  CdToc? ReadToc();
  // Reads raw audio sectors (BytesPerSector each) into the buffer.
  void Read(int start, int sectors, Span<byte> into);
  void Eject();
}

public static class CdDrives
{
  // The first CD drive, e.g. "D:", or null.
  public static string? Find()
  {
    try
    {
      return DriveInfo.GetDrives().FirstOrDefault(d => d.DriveType == DriveType.CDRom)?.Name.TrimEnd('\\');
    }
    catch
    {
      return null;
    }
  }
}

public sealed partial class WindowsCdDrive(string name) : ICdDrive
{
  public string Name { get; } = name;

  const uint IOCTL_CDROM_READ_TOC = 0x00024000;
  const uint IOCTL_CDROM_RAW_READ = 0x0002403E;
  const uint IOCTL_STORAGE_CHECK_VERIFY = 0x002D4800;
  const uint IOCTL_STORAGE_MEDIA_REMOVAL = 0x002D4804;
  const uint IOCTL_STORAGE_EJECT_MEDIA = 0x002D4808;
  const int ERROR_NOT_READY = 21;
  const int ERROR_MEDIA_CHANGED = 1110;
  const int ERROR_NO_MEDIA_IN_DRIVE = 1112;
  // Sectors read at a time: most drives take up to 64 KB in one request.
  public const int SectorsPerRead = 26;

  [LibraryImport("kernel32.dll", EntryPoint = "CreateFileW", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
  private static partial SafeFileHandle CreateFile(string name, uint access, uint share, nint security, uint creation, uint flags, nint template);

  [LibraryImport("kernel32.dll", SetLastError = true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static unsafe partial bool DeviceIoControl(SafeFileHandle device, uint code, void* input, int inputSize, void* output, int outputSize, out int returned, nint overlapped);

  SafeFileHandle Open()
  {
    // GENERIC_READ, shared, OPEN_EXISTING.
    var handle = CreateFile($@"\\.\{Name}", 0x80000000, 0x1 | 0x2, 0, 3, 0, 0);
    if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastPInvokeError());
    return handle;
  }

  static bool NoDisc(int error) => error is ERROR_NOT_READY or ERROR_NO_MEDIA_IN_DRIVE;

  public unsafe uint? MediaChanges()
  {
    using var h = Open();
    uint count = 0;
    for (var attempt = 0; attempt < 2; attempt++)
    {
      if (DeviceIoControl(h, IOCTL_STORAGE_CHECK_VERIFY, null, 0, &count, sizeof(uint), out _, 0)) return count;
      var error = Marshal.GetLastPInvokeError();
      if (NoDisc(error)) return null;
      // A new disc is reported once as a change, then reads normally.
      if (error != ERROR_MEDIA_CHANGED) throw new Win32Exception(error);
    }
    return count;
  }

  public unsafe CdToc? ReadToc()
  {
    using var h = Open();
    // CDROM_TOC: a 4-byte header, then up to 100 track entries of 8 bytes.
    var toc = new byte[4 + 100 * 8];
    fixed (byte* p = toc)
    {
      if (!DeviceIoControl(h, IOCTL_CDROM_READ_TOC, null, 0, p, toc.Length, out _, 0))
      {
        var error = Marshal.GetLastPInvokeError();
        if (NoDisc(error)) return null;
        throw new Win32Exception(error);
      }
    }
    return ParseToc(toc);
  }

  // The driver's table of contents, with addresses as minutes, seconds and frames
  // (counted from 2 seconds before the audio starts).
  public static CdToc ParseToc(ReadOnlySpan<byte> toc)
  {
    int first = toc[2], last = toc[3];
    var tracks = new List<CdTocTrack>();
    var leadOut = 0;
    for (var i = 0; i <= last - first; i++)
    {
      var entry = toc.Slice(4 + i * 8, 8);
      var control = entry[1] & 0x0f;
      var start = (entry[5] * 60 + entry[6]) * CdToc.SectorsPerSecond + entry[7] - 150;
      tracks.Add(new CdTocTrack(entry[2], start, (control & 0x04) == 0));
    }
    var end = toc.Slice(4 + (last - first + 1) * 8, 8);
    leadOut = (end[5] * 60 + end[6]) * CdToc.SectorsPerSecond + end[7] - 150;
    return new CdToc(tracks, leadOut);
  }

  public unsafe void Read(int start, int sectors, Span<byte> into)
  {
    using var h = Open();
    // RAW_READ_INFO: the position in 2048-byte units, the sector count, and CDDA (2).
    var info = stackalloc byte[16];
    *(long*)info = (long)start * 2048;
    *(int*)(info + 8) = sectors;
    *(int*)(info + 12) = 2;
    var size = sectors * CdToc.BytesPerSector;
    // The driver wants an aligned buffer.
    var buffer = NativeMemory.AlignedAlloc((nuint)size, 4096);
    try
    {
      if (!DeviceIoControl(h, IOCTL_CDROM_RAW_READ, info, 16, buffer, size, out var got, 0))
      {
        throw new Win32Exception(Marshal.GetLastPInvokeError());
      }
      if (got < size) throw new IOException($"the drive returned {got} of {size} bytes");
      new ReadOnlySpan<byte>(buffer, size).CopyTo(into);
    }
    finally
    {
      NativeMemory.AlignedFree(buffer);
    }
  }

  public unsafe void Eject()
  {
    using var h = Open();
    byte allow = 0;   // PREVENT_MEDIA_REMOVAL { PreventMediaRemoval = false }
    DeviceIoControl(h, IOCTL_STORAGE_MEDIA_REMOVAL, &allow, 1, null, 0, out _, 0);
    if (!DeviceIoControl(h, IOCTL_STORAGE_EJECT_MEDIA, null, 0, null, 0, out _, 0))
    {
      throw new Win32Exception(Marshal.GetLastPInvokeError());
    }
  }
}
