// Several songs as one unbroken recording, for browsers, which leave a gap
// when a page starts the next song itself.
//
// The songs are laid end to end and cut into pieces of about six seconds, wherever
// songs start and end, so there's no join for the browser to hear. Pieces are made
// when they're asked for, as FLAC, so nothing is lost. Safari plays them from a list
// (HLS).
//
// Songs are joined from the first while they share a sample rate, bit depth and
// number of channels, up to a few hours' worth; the page asks for the rest later.

using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using AudioCentral.Audio;
using NAudio.Wave;

namespace AudioCentral.Playback;

public sealed class JoinedSongs : IDisposable
{
  const double PieceSeconds = 6;
  const int PiecesKept = 8;
  const int MostSongs = 100;
  const double MostSeconds = 4 * 60 * 60;
  // Finding a song's length can mean decoding it (AAC, Apple Lossless): stop adding
  // songs after this long, so playing starts soon.
  static readonly TimeSpan LookingTime = TimeSpan.FromSeconds(1.5);

  sealed record Part(string File, long Start, SongLength Song);
  public readonly record struct Shape(int Rate, int Channels, int Bits, SongLength Length);
  // What's been found out about songs, by file, size and modified time.
  static readonly ConcurrentDictionary<string, Shape> Shapes = new(StringComparer.OrdinalIgnoreCase);

  readonly List<Part> parts = [];
  readonly int rate, channels, bits, frameBytes, pieceSamples;
  readonly long total;
  readonly Lock gate = new();
  readonly List<(int Number, byte[] Data)> recent = [];
  // The song being decoded, and the sample of its music that's read next.
  WaveStream? reader;
  Part? reading;
  long readAt;

  public string Id { get; }
  public DateTime LastUsed { get; private set; } = DateTime.UtcNow;
  public IEnumerable<(double Start, double Duration)> Songs => parts.Select(p => ((double)p.Start / rate, (double)p.Song.Length / rate));
  public double Duration => (double)total / rate;
  public int PieceCount => (int)((total + pieceSamples - 1) / pieceSamples);

  // Songs that can be joined (see Choose).
  public JoinedSongs(IReadOnlyList<string> files)
  {
    if (files.Count == 0) throw new ProblemException("There are no songs to play");
    foreach (var file in files)
    {
      var shape = ShapeOf(file) ?? throw new ProblemException($"{Path.GetFileName(file)} can't be joined to other songs");
      if (parts.Count == 0) (rate, channels, bits) = (shape.Rate, shape.Channels, shape.Bits);
      else if ((rate, channels, bits) != (shape.Rate, shape.Channels, shape.Bits))
      {
        throw new ProblemException("These songs have different sample rates or bit depths, so they can't be joined");
      }
      parts.Add(new Part(file, total, shape.Length));
      total += shape.Length.Length;
    }
    if (total == 0) throw new ProblemException("These songs are empty");
    frameBytes = channels * bits / 8;
    // Whole FLAC blocks.
    pieceSamples = (int)Math.Ceiling(PieceSeconds * rate / FlacEncoder.BlockSize) * FlacEncoder.BlockSize;
    Id = IdOf(files);
  }

  // As many of the songs, from the first, as can be joined: none if the first can't be.
  public static List<string> Choose(IReadOnlyList<string> files)
  {
    var chosen = new List<string>();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    Shape? first = null;
    double seconds = 0;
    foreach (var file in files)
    {
      if (chosen.Count >= MostSongs || seconds >= MostSeconds || (chosen.Count > 0 && clock.Elapsed > LookingTime)) break;
      if (ShapeOf(file) is not Shape shape) break;
      first ??= shape;
      if ((shape.Rate, shape.Channels, shape.Bits) != (first.Value.Rate, first.Value.Channels, first.Value.Bits)) break;
      chosen.Add(file);
      seconds += (double)shape.Length.Length / shape.Rate;
    }
    return chosen;
  }

  // A song's format and length, or null if it can't be joined.
  static Shape? ShapeOf(string file)
  {
    var info = new FileInfo(file);
    var key = $"{info.FullName}|{info.Length}|{info.LastWriteTimeUtc.Ticks}";
    if (Shapes.TryGetValue(key, out var known)) return known;
    try
    {
      WaveFormat format;
      using (var song = SongDecoder.Open(file)) format = song.WaveFormat;
      if (format.Encoding != WaveFormatEncoding.Pcm || format.BitsPerSample is not (16 or 24)) return null;
      var length = SongLength.Of(file);
      if (length.Length <= 0) return null;
      var shape = new Shape(format.SampleRate, format.Channels, format.BitsPerSample, length);
      if (Shapes.Count > 20_000) Shapes.Clear();
      return Shapes[key] = shape;
    }
    catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Runtime.InteropServices.COMException or InvalidDataException)
    {
      return null;
    }
  }

  // The same songs, unchanged, always get the same id.
  public static string IdOf(IEnumerable<string> files)
  {
    var key = string.Join('\n', files.Select(f => $"{f}|{new FileInfo(f).LastWriteTimeUtc.Ticks}"));
    return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..24];
  }

  public string Playlist()
  {
    var text = new StringBuilder("#EXTM3U\n#EXT-X-VERSION:7\n");
    text.Append(CultureInfo.InvariantCulture, $"#EXT-X-TARGETDURATION:{(int)Math.Ceiling((double)pieceSamples / rate)}\n");
    text.Append("#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-MAP:URI=\"header.mp4\"\n");
    for (var i = 0; i < PieceCount; i++)
    {
      var samples = Math.Min(pieceSamples, total - (long)i * pieceSamples);
      text.Append(CultureInfo.InvariantCulture, $"#EXTINF:{(double)samples / rate:F6},\n{i}.m4s\n");
    }
    return text.Append("#EXT-X-ENDLIST\n").ToString();
  }

  public byte[] Header() => Mp4Flac.Header(rate, channels, bits);

  public byte[] Piece(int number)
  {
    ArgumentOutOfRangeException.ThrowIfNegative(number);
    ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(number, PieceCount);
    lock (gate)
    {
      LastUsed = DateTime.UtcNow;
      foreach (var r in recent) if (r.Number == number) return r.Data;
      var start = (long)number * pieceSamples;
      var pcm = new byte[Math.Min(pieceSamples, total - start) * frameBytes];
      Read(start, pcm);
      var frames = FlacEncoder.Frames(pcm, rate, channels, bits, start / FlacEncoder.BlockSize);
      var data = Mp4Flac.Piece(number, start, frames);
      recent.Add((number, data));
      if (recent.Count > PiecesKept) recent.RemoveAt(0);
      return data;
    }
  }

  // Samples from anywhere on the joined timeline.
  void Read(long at, Span<byte> into)
  {
    while (into.Length > 0)
    {
      var part = parts.Last(p => p.Start <= at && p.Song.Length > 0);
      var inSong = at - part.Start;
      var take = (int)Math.Min(into.Length, (part.Song.Length - inSong) * frameBytes);
      ReadSong(part, inSong, into[..take]);
      into = into[take..];
      at += take / frameBytes;
    }
  }

  void ReadSong(Part part, long at, Span<byte> into)
  {
    if (reading != part || readAt > at)
    {
      reader?.Dispose();
      reader = null;
      reader = SongDecoder.Open(part.File);
      reading = part;
      readAt = -part.Song.Skip;
    }
    // Decoding up to the right place, not seeking: seeking isn't exact in every format.
    if (readAt < at)
    {
      var skip = new byte[frameBytes * 16384];
      while (readAt < at)
      {
        var n = Fill(skip.AsSpan(0, (int)Math.Min(skip.Length, (at - readAt) * frameBytes)));
        if (n == 0) break;
        readAt += n / frameBytes;
      }
    }
    // A song shorter than it says is made up with silence, so the rest stay in place.
    var got = readAt == at ? Fill(into) : 0;
    into[got..].Clear();
    readAt = at + into.Length / frameBytes;
  }

  int Fill(Span<byte> into)
  {
    var got = 0;
    while (got < into.Length)
    {
      var n = reader!.Read(into[got..]);
      if (n == 0) break;
      got += n;
    }
    return got;
  }

  public void Dispose()
  {
    lock (gate)
    {
      reader?.Dispose();
      reader = null;
      reading = null;
    }
  }
}

// The joined songs being played, by id. Those not used for longest go first.
public sealed class JoinedSongsList : IDisposable
{
  const int Kept = 8;
  readonly Dictionary<string, JoinedSongs> all = [];

  // As many of the songs as can be joined, from the first. Null if the first can't be.
  public JoinedSongs? Open(IReadOnlyList<string> files)
  {
    files = JoinedSongs.Choose(files);
    if (files.Count == 0) return null;
    var id = JoinedSongs.IdOf(files);
    if (Find(id) is JoinedSongs known) return known;
    var made = new JoinedSongs(files);
    lock (all)
    {
      if (all.TryGetValue(id, out var first))
      {
        made.Dispose();
        return first;
      }
      if (all.Count >= Kept)
      {
        var oldest = all.Values.MinBy(j => j.LastUsed)!;
        all.Remove(oldest.Id);
        oldest.Dispose();
      }
      return all[id] = made;
    }
  }

  public JoinedSongs? Find(string id)
  {
    lock (all) return all.GetValueOrDefault(id);
  }

  public void Dispose()
  {
    lock (all)
    {
      foreach (var j in all.Values) j.Dispose();
      all.Clear();
    }
  }
}
