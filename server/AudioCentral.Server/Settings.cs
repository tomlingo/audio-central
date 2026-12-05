// Settings changed from the web page, saved in the app data folder (see AppPaths).

using System.Net;
using System.Text.Json.Nodes;

namespace AudioCentral;

public sealed class Settings
{
  readonly string file;
  readonly JsonObject values;
  readonly OneAtATime inTurn = new();   // two changes in quick succession can't overlap

  public Settings(string file)
  {
    this.file = file;
    values = Json.ReadFile(file) as JsonObject ?? new JsonObject();
  }

  public JsonNode? Get(string key) => values[key]?.DeepClone();

  public string? GetString(string key) => values[key].Str();

  public Task Set(string key, JsonNode? value)
  {
    lock (values) values[key] = value?.DeepClone();
    return inTurn.Run(() =>
    {
      string text;
      lock (values) text = values.ToJsonString(Json.Indented);
      return Json.WriteFileAsync(file, JsonNode.Parse(text));
    });
  }

  // Requests from the host computer itself. Only these may change settings or
  // browse the host's folders.
  public static bool IsFromHost(HttpContext context)
  {
    var ip = context.Connection.RemoteIpAddress;
    if (ip is null) return false;
    if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
    return IPAddress.IsLoopback(ip);
  }

  // Subfolders of a folder, for the folder picker. With no folder: the drives.
  public static object ListFolders(string dir)
  {
    if (string.IsNullOrEmpty(dir))
    {
      var drives = "CDEFGHIJKLMNOPQRSTUVWXYZAB"
        .Select(letter => $"{letter}:\\")
        .Where(Directory.Exists)
        .Select(drive => new { name = drive, path = drive })
        .ToList();
      return new { path = "", parent = (string?)null, folders = drives };
    }

    var full = Path.GetFullPath(dir);
    if (full != Path.GetPathRoot(full)) full = full.TrimEnd('\\', '/');
    var folders = new DirectoryInfo(full).EnumerateDirectories()
      // Junctions and links ("Documents and Settings") are left out, as are hidden
      // system folders.
      .Where(d => !d.Attributes.HasFlag(FileAttributes.ReparsePoint))
      .Where(d => d.Name[0] != '.' && d.Name[0] != '$' && d.Name != "System Volume Information")
      .OrderBy(d => d.Name, Names.ForPeople)
      .Select(d => new { name = d.Name, path = d.FullName })
      .ToList();
    // A drive's parent is the list of drives ("").
    return new { path = full, parent = Path.GetDirectoryName(full) ?? "", folders };
  }
}
