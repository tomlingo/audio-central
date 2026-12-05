// What the library keeps about each song file: the tags it uses and the audio format,
// read with TagLib#. Small enough to remember for every song between runs.

namespace AudioCentral.Library;

public sealed record SongInfo
{
  public string? AlbumArtist { get; init; }
  public string? Artist { get; init; }
  public string? Album { get; init; }
  public int? Year { get; init; }
  public string? Title { get; init; }
  public int? Track { get; init; }
  public int? Disc { get; init; }
  public List<string> Genres { get; init; } = [];

  public double? Duration { get; init; }
  // A short, familiar name: MP3, AAC, ALAC, FLAC, Opus, Ogg Vorbis, WAV, WMA.
  public string Codec { get; init; } = "";
  public bool Lossless { get; init; }
  public int? Bitrate { get; init; }   // kbps
  public int? BitsPerSample { get; init; }
  public int? SampleRate { get; init; }
  public bool Vbr { get; init; }

  // Browsers can't play Apple Lossless, so it's converted to AAC first.
  public bool NeedsTranscode => Codec == "ALAC";

  // Reads a song's tags and format. Throws if the file can't be read as audio.
  public static SongInfo Read(string file)
  {
    using var f = TagLib.File.Create(file, TagLib.ReadStyle.Average);
    var tag = f.Tag;
    var props = f.Properties;
    var (codec, lossless, vbr) = Describe(props, file);
    int? sampleRate = props?.AudioSampleRate > 0 ? props.AudioSampleRate : null;
    int? bits = props?.BitsPerSample > 0 ? props.BitsPerSample : null;
    int? bitrate = props?.AudioBitrate > 0 ? props.AudioBitrate : null;
    double? duration = props?.Duration.TotalSeconds > 0 ? props.Duration.TotalSeconds : null;
    if (f is TagLib.Mpeg4.File && Mp4Header.Read(file) is { } mp4)
    {
      if (mp4.SampleRate is int rate) sampleRate = rate;
      if (mp4.BitsPerSample is int depth) bits = depth;
      if (mp4.AudioBytes is long bytes && duration is double seconds) bitrate = (int)Math.Round(bytes * 8 / seconds / 1000, MidpointRounding.AwayFromZero);
    }
    return new SongInfo
    {
      AlbumArtist = Joined(Whole(f, tag.AlbumArtists)),
      Artist = Joined(Whole(f, tag.Performers)),
      Album = Blank(tag.Album),
      Year = tag.Year > 0 ? (int)tag.Year : YearFromId3(f),
      Title = Blank(tag.Title),
      Track = tag.Track > 0 ? (int)tag.Track : null,
      Disc = tag.Disc > 0 ? (int)tag.Disc : null,
      Genres = Whole(f, tag.Genres).Where(g => !string.IsNullOrWhiteSpace(g)).ToList(),
      Duration = duration,
      Codec = codec,
      Lossless = lossless,
      Bitrate = bitrate,
      BitsPerSample = bits,
      SampleRate = sampleRate,
      Vbr = vbr,
    };
  }

  static string? Blank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s;

  // TagLib# reads "/" in ID3 version 2.3 (and older) tags as a break between values,
  // so "AC/DC" and "Indie / Alternative" come back in pieces. They're put back
  // together exactly as written, as other players show them.
  internal static string[] Whole(TagLib.File f, string[] values) =>
    values.Length > 1 && f.GetTag(TagLib.TagTypes.Id3v2) is TagLib.Id3v2.Tag { Version: <= 3 } ? [string.Join("/", values)] : values;

  // Some taggers write a year frame from another ID3 version (TYER in a version 2.4
  // tag), which TagLib# doesn't read as the year. The first year found in any of
  // the year and date frames is used instead.
  internal static int? YearFromId3(TagLib.File f)
  {
    if (f.GetTag(TagLib.TagTypes.Id3v2) is not TagLib.Id3v2.Tag id3) return null;
    foreach (var id in new[] { "TYER", "TDRC", "TDOR", "TORY", "TDAT" })
    {
      foreach (var frame in id3.GetFrames<TagLib.Id3v2.TextInformationFrame>(TagLib.ByteVector.FromString(id, TagLib.StringType.Latin1)))
      {
        var text = string.Join(" ", frame.Text);
        if (text.Length >= 4 && int.TryParse(text[..4], out var year) && year is >= 1000 and <= 9999) return year;
      }
    }
    return null;
  }

  static string? Joined(string[]? names)
  {
    var list = (names ?? []).Where(n => !string.IsNullOrWhiteSpace(n)).ToArray();
    return list.Length == 0 ? null : string.Join(", ", list);
  }

  // The codec's short name, whether it's lossless, and whether it's variable bitrate.
  static (string Codec, bool Lossless, bool Vbr) Describe(TagLib.Properties? props, string file)
  {
    foreach (var codec in props?.Codecs ?? [])
    {
      switch (codec)
      {
        case TagLib.Mpeg.AudioHeader mp3:
          var vbr = mp3.XingHeader.Present || mp3.VBRIHeader.Present;
          return (mp3.AudioLayer == 3 ? "MP3" : $"MPEG Layer {mp3.AudioLayer}", false, vbr);
        case TagLib.Mpeg4.IsoAudioSampleEntry mp4:
          return mp4.BoxType.ToString() == "alac" ? ("ALAC", true, false) : ("AAC", false, false);
        case TagLib.Aac.AudioHeader:
          return ("AAC", false, false);
        case TagLib.Flac.StreamHeader:
          return ("FLAC", true, false);
        case TagLib.Ogg.Codecs.Opus:
          return ("Opus", false, false);
        case TagLib.Ogg.Codecs.Vorbis:
          return ("Ogg Vorbis", false, false);
        case TagLib.Riff.WaveFormatEx wave:
          // Windows Media files describe their audio the same way WAV files do:
          // 0x160-0x162 are WMA, 0x163 WMA Lossless.
          if (wave.FormatTag is >= 0x160 and <= 0x163) return ("WMA", wave.FormatTag == 0x163, false);
          // 1: PCM, 3: floating point, 0xFFFE: extensible (nearly always PCM).
          return ("WAV", wave.FormatTag is 1 or 3 or 0xFFFE, false);
        case TagLib.IAudioCodec other when !string.IsNullOrEmpty(other.Description):
          return (other.Description, false, false);
      }
    }
    return (Path.GetExtension(file).TrimStart('.').ToUpperInvariant(), false, false);
  }
}
