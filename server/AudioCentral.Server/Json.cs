// Saving Audio Central's own JSON files (settings, playlists, collections, favourites
// and plays, the library index), and the JSON settings shared by files and responses.

using System.Globalization;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace AudioCentral;

public static class Json
{
  // camelCase names, and accented letters written as they are (as Node wrote them).
  public static readonly JsonSerializerOptions Options = Make(indent: false);
  public static readonly JsonSerializerOptions Indented = Make(indent: true);

  static JsonSerializerOptions Make(bool indent) => new()
  {
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
    Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    WriteIndented = indent,
    PropertyNameCaseInsensitive = false,
  };

  // Writes to a temporary file next to it, then moves that over the old one, so a
  // crash never leaves half a file. Indented to be readable, unless indent is false
  // (the library index, which is big and only Audio Central reads).
  public static async Task WriteFileAsync<T>(string file, T data, bool indent = true)
  {
    var temp = file + ".tmp";
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    await using (var stream = File.Create(temp))
    {
      await JsonSerializer.SerializeAsync(stream, data, indent ? Indented : Options);
    }
    File.Move(temp, file, overwrite: true);
  }

  // The file's JSON, or null if it's missing or unreadable.
  public static JsonNode? ReadFile(string file)
  {
    try
    {
      return JsonNode.Parse(File.ReadAllText(file));
    }
    catch
    {
      return null;
    }
  }

  public static T? ReadFile<T>(string file)
  {
    try
    {
      return JsonSerializer.Deserialize<T>(File.ReadAllText(file), Options);
    }
    catch
    {
      return default;
    }
  }

  // A JSON value as a string, if it is one.
  public static string? Str(this JsonNode? node) =>
    node is JsonValue v && v.TryGetValue(out string? s) ? s : null;

  // A JSON value as text the way JavaScript's String() would show it (null and
  // missing values are empty).
  public static string Text(this JsonNode? node)
  {
    if (node is null) return "";
    if (node is JsonValue v)
    {
      if (v.TryGetValue(out string? s)) return s ?? "";
      if (v.TryGetValue(out bool b)) return b ? "true" : "false";
      if (v.TryGetValue(out double d)) return d.ToString(CultureInfo.InvariantCulture);
    }
    return node.ToJsonString();
  }

  // A JSON value as a finite number, if it is one.
  // (Values made in code, rather than read, may hold an int or a long.)
  public static double? Num(this JsonNode? node) =>
    node is JsonValue v && v.GetValueKind() == JsonValueKind.Number
      && double.TryParse(v.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && double.IsFinite(d) ? d : null;

  public static bool IsTrue(this JsonNode? node) =>
    node is JsonValue v && v.TryGetValue(out bool b) && b;

  public static bool IsFalse(this JsonNode? node) =>
    node is JsonValue v && v.TryGetValue(out bool b) && !b;

  // An ISO time like JavaScript's toISOString(): 2026-12-04T09:30:00.000Z
  public static string IsoNow(DateTime? at = null) =>
    (at ?? DateTime.UtcNow).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
}

// Runs work one piece at a time, in the order asked, so two saves (or two changes
// that read, change and save) can't interleave. A failure is passed back to its
// caller and doesn't stop the next one.
public sealed class OneAtATime
{
  readonly SemaphoreSlim gate = new(1, 1);

  public async Task<T> Run<T>(Func<Task<T>> work)
  {
    await gate.WaitAsync();
    try
    {
      return await work();
    }
    finally
    {
      gate.Release();
    }
  }

  public Task Run(Func<Task> work) => Run(async () => { await work(); return true; });
}

// A problem to tell the person about, with the HTTP status that goes with it.
public sealed class ProblemException(string message, int status = 400) : Exception(message)
{
  public int Status { get; } = status;
}

public static class Names
{
  // Sorting names for people: ignores case and accents ("base" sensitivity).
  public static readonly StringComparer ForPeople =
    StringComparer.Create(CultureInfo.InvariantCulture, CompareOptions.IgnoreCase | CompareOptions.IgnoreNonSpace);

  // Sorting like JavaScript's localeCompare() with no options.
  public static readonly StringComparer Locale = StringComparer.Create(CultureInfo.InvariantCulture, CompareOptions.None);

  // 12 hex characters, for playlist and collection ids.
  public static string NewId() => System.Security.Cryptography.RandomNumberGenerator.GetHexString(12, lowercase: true);
}
