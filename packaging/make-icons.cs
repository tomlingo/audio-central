// Makes the app icons (public\icons\*.png) from the mark in public\icons\favicon.svg.
//
//   dotnet run packaging\make-icons.cs
//
// Renders with Microsoft Edge (or Chrome) without a window. The maskable icon fills
// the whole square with the tile's colour and keeps the mark inside the middle 80%,
// where phones never crop.

#:property PublishAot=false

using System.Diagnostics;
using System.Text.RegularExpressions;

var here = (string)AppContext.GetData("EntryPointFileDirectoryPath")!;
var icons = Path.GetFullPath(Path.Combine(here, "..", "public", "icons"));
var svg = File.ReadAllBytes(Path.Combine(icons, "favicon.svg"));
var tile = Regex.Match(File.ReadAllText(Path.Combine(icons, "favicon.svg")), "<rect[^>]*fill=\"([^\"]+)\"").Groups[1].Value;
var dataUrl = $"data:image/svg+xml;base64,{Convert.ToBase64String(svg)}";
var browser = FindBrowser();
var work = Directory.CreateTempSubdirectory("ac-icons-").FullName;

try
{
  Render("icon-192.png", 192);
  Render("icon-512.png", 512);
  Render("icon-maskable-512.png", 512, background: tile, inner: 410);   // the mark at 80%
  Render("apple-touch-icon.png", 180, background: tile);                // a full square: iOS rounds it
}
finally
{
  try { Directory.Delete(work, recursive: true); } catch (IOException) { }   // the browser may still be closing
}

void Render(string name, int size, string background = "transparent", int? inner = null)
{
  var page = Path.Combine(work, $"{name}.html");
  File.WriteAllText(page, $"""
    <!doctype html><html><body style="margin:0;background:{background}">
    <div style="width:{size}px;height:{size}px;display:flex;align-items:center;justify-content:center">
      <img src="{dataUrl}" width="{inner ?? size}" height="{inner ?? size}">
    </div></body></html>
    """);
  // Made in the work folder first, so an old icon can't pass for a new one.
  var made = Path.Combine(work, name);
  using var process = Process.Start(browser,
  [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--default-background-color=00000000", $"--window-size={size},{size}",
    $"--user-data-dir={Path.Combine(work, "profile")}", $"--screenshot={made}", new Uri(page).AbsoluteUri,
  ]);
  process.WaitForExit();
  // Edge may hand the work to another process and end before the picture is there.
  for (var i = 0; i < 100 && !(File.Exists(made) && new FileInfo(made).Length > 0); i++) Thread.Sleep(100);
  Thread.Sleep(200);
  if (!File.Exists(made)) throw new InvalidOperationException($"Couldn't render {name}");
  File.Copy(made, Path.Combine(icons, name), overwrite: true);
  Console.WriteLine($@"  public\icons\{name}");
}

// Microsoft Edge, which every Windows computer has, or Google Chrome.
static string FindBrowser() => new[]
{
  @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
  @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
  @"C:\Program Files\Google\Chrome\Application\chrome.exe",
}.FirstOrDefault(File.Exists) ?? throw new FileNotFoundException("Needs Microsoft Edge or Google Chrome");
