// New versions of Audio Central. The latest release on GitHub is looked up shortly
// after starting and twice a day, and every page is told what was found. Nothing is
// downloaded until someone chooses Update on the computer running Audio Central.
//
// Updating downloads the release's installer, checks it against the SHA-256 GitHub
// gives for it, and runs it. Windows then asks for permission, so Audio Central stays
// open until the installer says (through a named event, see installer.iss) that it's
// about to replace the program. The installer starts the new version when it's done.
//
// UPDATES=off turns all of this off (for tests and test copies).

using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace AudioCentral;

// Status: idle, checking, downloading (Progress is a percentage) or installing.
// Page is the release's page, which says what's new.
public sealed record UpdateState(bool Enabled, string Current, string? Latest, bool Available, bool CanInstall,
  string Status, int Progress, string? Page, string? Checked, string? Error);

public sealed class Updater : IDisposable
{
  public const string LatestRelease = "https://api.github.com/repos/tomlingo/audio-central/releases/latest";
  const string Downloads = "https://github.com/tomlingo/audio-central/releases/";
  // The installer sets this when Audio Central should close. installer.iss has the same name.
  public const string CloseEvent = @"Local\AudioCentralUpdate";
  // Silent shows progress but asks nothing; UPDATE=1 is our own (see installer.iss).
  public const string InstallerArguments = "/SP- /SILENT /NORESTART /UPDATE=1";

  // The installer of the latest release, when it can be checked.
  sealed record Installer(string Name, string Url, string Sha256);

  readonly string folder;
  readonly bool enabled;
  readonly bool installed;
  readonly Action<UpdateState> changed;
  readonly Func<string?> busy;
  readonly Action stop;
  readonly string closeEvent;
  readonly Func<string, Process?> run;
  readonly HttpClient client;
  readonly CancellationTokenSource disposed = new();
  readonly Lock gate = new();
  Installer? installer;
  UpdateState state;
  Timer? timer;

  // folder: where the installer is downloaded to. installed: whether this copy came
  // from the installer. busy: why Audio Central can't close now, if it can't. stop:
  // closes Audio Central.
  public Updater(string folder, bool enabled, bool installed, Action<UpdateState> changed, Func<string?> busy, Action stop,
    string? current = null, HttpMessageHandler? web = null, Func<string, Process?>? run = null, string closeEvent = CloseEvent)
  {
    this.folder = folder;
    this.enabled = enabled;
    this.installed = installed;
    this.changed = changed;
    this.busy = busy;
    this.stop = stop;
    this.closeEvent = closeEvent;
    this.run = run ?? (file => Process.Start(new ProcessStartInfo(file, InstallerArguments) { UseShellExecute = true }));
    client = web is null ? new HttpClient() : new HttpClient(web);
    client.Timeout = TimeSpan.FromSeconds(30);
    client.DefaultRequestHeaders.UserAgent.ParseAdd(AppVersion.UserAgent);
    state = new UpdateState(enabled, current ?? AppVersion.Version, null, false, false, "idle", 0, null, null, null);
  }

  // Whether this copy came from the installer, which leaves its uninstaller beside it.
  public static bool IsInstalled(string programDir) => File.Exists(Path.Combine(programDir, "unins000.exe"));

  // Whether a release (0.8.0) is newer than the version running. A pre-release
  // (0.8.0-rc.1) comes before its release. Pre-releases are never offered.
  public static bool IsNewer(string latest, string current)
  {
    if (latest.Contains('-') || !Version.TryParse(latest, out var a) || !Version.TryParse(current.Split('-')[0], out var b)) return false;
    return a > b || (a == b && current.Contains('-'));
  }

  public UpdateState State()
  {
    lock (gate) return state;
  }

  void Set(Func<UpdateState, UpdateState> change)
  {
    UpdateState now;
    lock (gate) now = state = change(state);
    changed(now);
  }

  // Starts something if nothing else is going on.
  bool Begin(string status)
  {
    lock (gate)
    {
      if (state.Status != "idle") return false;
      state = state with { Status = status, Progress = 0, Error = null };
    }
    changed(State());
    return true;
  }

  // Checks now and then, from shortly after starting. Failing quietly is fine here
  // (the computer may be offline): the next check may work.
  public void Start()
  {
    if (!enabled) return;
    timer = new Timer(_ => CheckQuietly(), null, TimeSpan.FromSeconds(20), TimeSpan.FromHours(12));
  }

  async void CheckQuietly()
  {
    try
    {
      RemoveOldDownloads();
      await Check();
    }
    catch (Exception e)
    {
      Console.Error.WriteLine(e.Message);
    }
  }

  // The installer that made the last update, once it has finished.
  void RemoveOldDownloads()
  {
    lock (gate) if (state.Status != "idle") return;
    try
    {
      if (Directory.Exists(folder)) Directory.Delete(folder, recursive: true);
    }
    catch (Exception e) when (e is IOException or UnauthorizedAccessException)
    {
      // Still running; next time.
    }
  }

  public async Task<UpdateState> Check()
  {
    if (!enabled) throw new ProblemException("Updates are turned off on this copy of Audio Central");
    if (!Begin("checking")) return State();
    try
    {
      using var request = new HttpRequestMessage(HttpMethod.Get, LatestRelease);
      request.Headers.Accept.ParseAdd("application/vnd.github+json");
      using var answer = await client.SendAsync(request, disposed.Token);
      if (!answer.IsSuccessStatusCode) throw new HttpRequestException($"GitHub answered {(int)answer.StatusCode}");
      var release = JsonNode.Parse(await answer.Content.ReadAsStringAsync(disposed.Token));
      var latest = release?["tag_name"].Str()?.TrimStart('v') ?? throw new HttpRequestException("GitHub's answer couldn't be read");
      var page = release["html_url"].Str();
      var found = FindInstaller(release, latest);
      lock (gate) installer = found;
      Set(s =>
      {
        var available = IsNewer(latest, s.Current);
        return s with
        {
          Status = "idle",
          Latest = latest,
          Available = available,
          CanInstall = available && installed && found is not null,
          Page = page?.StartsWith(Downloads, StringComparison.Ordinal) == true ? page : null,
          Checked = Json.IsoNow(),
        };
      });
      return State();
    }
    catch (Exception e)
    {
      var message = e is OperationCanceledException ? "GitHub didn't answer" : e.Message;
      Set(s => s with { Status = "idle" });
      throw new ProblemException($"Couldn't check for updates: {message}", 502);
    }
  }

  // Only the installer by its usual name, from this project's releases, with a SHA-256.
  static Installer? FindInstaller(JsonNode release, string version)
  {
    var name = $"AudioCentral-Setup-{version}.exe";
    var asset = (release["assets"] as JsonArray)?.FirstOrDefault(a => a?["name"].Str() == name);
    var url = asset?["browser_download_url"].Str();
    var digest = asset?["digest"].Str();
    return Version.TryParse(version, out _)
      && url?.StartsWith(Downloads, StringComparison.Ordinal) == true
      && digest?.StartsWith("sha256:", StringComparison.Ordinal) == true
      ? new Installer(name, url, digest["sha256:".Length..])
      : null;
  }

  // Starts updating, and returns straight away: pages follow it through the state. The
  // task it gives back finishes when Audio Central is told to close, or it failed.
  public Task Install()
  {
    Installer? chosen;
    lock (gate) chosen = state.CanInstall ? installer : null;
    if (chosen is null) throw new ProblemException("There's no update to install", 409);
    if (busy() is string why) throw new ProblemException(why, 409);
    if (!Begin("downloading")) throw new ProblemException("Audio Central is already checking or updating", 409);
    return Task.Run(() => Install(chosen));
  }

  async Task Install(Installer chosen)
  {
    try
    {
      var file = await Download(chosen);
      // A CD may have gone in while it downloaded.
      if (busy() is string why) throw new ProblemException(why);

      using var close = new EventWaitHandle(false, EventResetMode.ManualReset, closeEvent);
      close.Reset();
      Set(s => s with { Status = "installing" });
      Console.WriteLine($"Updating to {State().Latest}");
      using var process = run(file) ?? throw new InvalidOperationException("Windows couldn't start the installer");
      if (!await Task.Run(() => WaitToClose(close, process)))
      {
        throw new ProblemException("The update wasn't installed. Try again, and choose Yes when Windows asks for permission");
      }
      stop();
    }
    catch (Exception e)
    {
      if (disposed.IsCancellationRequested) return;
      var message = e switch
      {
        ProblemException => e.Message,
        // Windows' code for No in its permission box.
        Win32Exception { NativeErrorCode: 1223 } => "The update wasn't installed. Try again, and choose Yes when Windows asks for permission",
        OperationCanceledException => "Couldn't update: the download stopped. Try again",
        _ => $"Couldn't update: {e.Message}",
      };
      Console.Error.WriteLine(message);
      Set(s => s with { Status = "idle", Error = message });
    }
  }

  // True once the installer asks Audio Central to close, false if it ended without
  // asking (No was chosen in Windows' permission box, say).
  bool WaitToClose(EventWaitHandle close, Process process)
  {
    while (!close.WaitOne(250))
    {
      if (disposed.IsCancellationRequested) return false;
      if (process.HasExited) return close.WaitOne(0);
    }
    return true;
  }

  async Task<string> Download(Installer chosen)
  {
    Directory.CreateDirectory(folder);
    var file = Path.Combine(folder, chosen.Name);
    using var stalled = CancellationTokenSource.CreateLinkedTokenSource(disposed.Token);
    stalled.CancelAfter(TimeSpan.FromMinutes(1));
    using var answer = await client.GetAsync(chosen.Url, HttpCompletionOption.ResponseHeadersRead, stalled.Token);
    if (!answer.IsSuccessStatusCode) throw new HttpRequestException($"GitHub answered {(int)answer.StatusCode}");
    var total = answer.Content.Headers.ContentLength ?? 0;
    using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
    await using (var from = await answer.Content.ReadAsStreamAsync(stalled.Token))
    await using (var to = File.Create(file))
    {
      var buffer = new byte[128 * 1024];
      long done = 0;
      int read;
      while ((read = await from.ReadAsync(buffer, stalled.Token)) > 0)
      {
        stalled.CancelAfter(TimeSpan.FromMinutes(1));   // a minute with nothing arriving is too long
        hash.AppendData(buffer, 0, read);
        await to.WriteAsync(buffer.AsMemory(0, read), stalled.Token);
        done += read;
        var percent = total > 0 ? (int)(done * 100 / total) : 0;
        if (percent != State().Progress) Set(s => s with { Progress = percent });
      }
    }
    if (!string.Equals(Convert.ToHexString(hash.GetHashAndReset()), chosen.Sha256, StringComparison.OrdinalIgnoreCase))
    {
      File.Delete(file);
      throw new ProblemException("The download was damaged, so it wasn't installed. Try again");
    }
    return file;
  }

  public void Dispose()
  {
    timer?.Dispose();
    disposed.Cancel();
  }
}
