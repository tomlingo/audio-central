// Finding and installing new versions, with a pretend GitHub and a pretend installer.

using System.Diagnostics;
using System.Net;
using System.Security.Cryptography;
using System.Text.Json;

namespace AudioCentral.Tests;

public sealed class UpdaterTests : IDisposable
{
  static readonly byte[] Setup = [.. Enumerable.Range(0, 300_000).Select(i => (byte)i)];
  const string Releases = "https://github.com/tomlingo/audio-central/releases";

  readonly TempDir folder = new();
  readonly string closeEvent = $@"Local\AudioCentralTest{Guid.NewGuid():N}";
  readonly List<UpdateState> states = [];
  string? busy;
  bool stopped;
  string? ran;

  public void Dispose() => folder.Dispose();

  static FakeWeb GitHub(string version = "0.8.0", string? digest = null, string? url = null) => new(request =>
  {
    if (request.RequestUri!.ToString() != Updater.LatestRelease) return new(HttpStatusCode.OK) { Content = new ByteArrayContent(Setup) };
    var name = $"AudioCentral-Setup-{version}.exe";
    return new(HttpStatusCode.OK)
    {
      Content = new StringContent(JsonSerializer.Serialize(new
      {
        tag_name = $"v{version}",
        html_url = $"{Releases}/tag/v{version}",
        assets = new[]
        {
          new
          {
            name,
            browser_download_url = url ?? $"{Releases}/download/v{version}/{name}",
            digest = digest ?? $"sha256:{Convert.ToHexStringLower(SHA256.HashData(Setup))}",
          },
        },
      })),
    };
  });

  // A program that ends at once (answering No to Windows), or waits as Setup does.
  static Process Pretend(bool waits) =>
    Process.Start(new ProcessStartInfo("ping", waits ? "-n 30 127.0.0.1" : "-n 1 127.0.0.1") { CreateNoWindow = true })!;

  Updater Make(FakeWeb web, bool allowed = true, bool installed = true) =>
    new(folder["updates"], true, installed, s => { lock (states) states.Add(s); }, () => busy, () => stopped = true, "0.7.0", web, file =>
    {
      ran = file;
      Assert.Equal(Setup, File.ReadAllBytes(file));
      var process = Pretend(waits: allowed);
      if (allowed) using (var close = EventWaitHandle.OpenExisting(closeEvent)) close.Set();
      return process;
    }, closeEvent);

  [Theory]
  [InlineData("0.8.0", "0.7.0", true)]
  [InlineData("0.10.0", "0.9.1", true)]
  [InlineData("0.7.0", "0.7.0", false)]
  [InlineData("0.6.0", "0.7.0", false)]
  [InlineData("0.8.0", "0.8.0-rc.1", true)]
  [InlineData("0.8.0-rc.1", "0.7.0", false)]
  [InlineData("nonsense", "0.7.0", false)]
  [InlineData("0.8.0", "unknown", false)]
  public void NewerVersionsAreRecognised(string latest, string current, bool newer)
  {
    Assert.Equal(newer, Updater.IsNewer(latest, current));
  }

  [Fact]
  public async Task ANewReleaseIsFound()
  {
    var web = GitHub();
    using var updater = Make(web);
    var state = await updater.Check();
    Assert.True(state.Available && state.CanInstall);
    Assert.Equal(("0.8.0", "idle", $"{Releases}/tag/v0.8.0"), (state.Latest, state.Status, state.Page));
    Assert.Equal([Updater.LatestRelease], web.Asked);    // nothing downloaded yet
  }

  [Fact]
  public async Task OnlyACheckableInstallerIsOffered()
  {
    foreach (var web in new[] { GitHub(digest: ""), GitHub(url: "https://evil.example/AudioCentral-Setup-0.8.0.exe") })
    {
      using var updater = Make(web);
      var state = await updater.Check();
      Assert.True(state.Available);
      Assert.False(state.CanInstall);
      await Assert.ThrowsAsync<ProblemException>(updater.Install);
    }
    using var source = Make(GitHub(), installed: false);
    Assert.False((await source.Check()).CanInstall);
    using var same = Make(GitHub("0.7.0"));
    Assert.False((await same.Check()).Available);
  }

  [Fact]
  public async Task AFailedCheckSaysSoAndCanBeTriedAgain()
  {
    using var updater = Make(new FakeWeb(_ => new(HttpStatusCode.Forbidden)));
    var problem = await Assert.ThrowsAsync<ProblemException>(updater.Check);
    Assert.Equal("Couldn't check for updates: GitHub answered 403", problem.Message);
    Assert.Equal("idle", updater.State().Status);
  }

  [Fact]
  public async Task UpdatingDownloadsRunsTheInstallerAndCloses()
  {
    using var updater = Make(GitHub());
    await updater.Check();
    await updater.Install();
    Assert.Equal(folder["updates", "AudioCentral-Setup-0.8.0.exe"], ran);
    Assert.True(stopped);
    Assert.Contains(states, s => s is { Status: "downloading", Progress: 100 });
    Assert.Equal("installing", updater.State().Status);
  }

  [Fact]
  public async Task SayingNoToWindowsLeavesAudioCentralRunning()
  {
    using var updater = Make(GitHub(), allowed: false);
    await updater.Check();
    await updater.Install();
    Assert.NotNull(ran);
    Assert.False(stopped);
    Assert.Equal("idle", updater.State().Status);
    Assert.StartsWith("The update wasn't installed", updater.State().Error);
    Assert.True(updater.State().CanInstall);
  }

  [Fact]
  public async Task ADamagedDownloadIsntRun()
  {
    using var updater = Make(GitHub(digest: "sha256:" + new string('0', 64)));
    await updater.Check();
    await updater.Install();
    Assert.Null(ran);
    Assert.False(stopped);
    Assert.StartsWith("The download was damaged", updater.State().Error);
    Assert.Empty(Directory.GetFiles(folder["updates"]));
  }

  [Fact]
  public async Task UpdatingWaitsForARip()
  {
    using var updater = Make(GitHub());
    await updater.Check();
    busy = "A CD is being ripped";
    Assert.Equal(409, (await Assert.ThrowsAsync<ProblemException>(updater.Install)).Status);
    Assert.Equal("idle", updater.State().Status);
  }

  // The installer and the server must agree on these, or an update never closes the server.
  [Fact]
  public void TheInstallerKnowsTheSameNames()
  {
    var dir = new DirectoryInfo(AppContext.BaseDirectory);
    while (dir is not null && !File.Exists(Path.Combine(dir.FullName, "packaging", "windows", "installer.iss"))) dir = dir.Parent;
    var script = File.ReadAllText(Path.Combine(dir!.FullName, "packaging", "windows", "installer.iss"));
    Assert.Contains($"'{Updater.CloseEvent}'", script);
    Assert.Contains("{param:UPDATE|0}", script);
    Assert.Contains("/UPDATE=1", Updater.InstallerArguments);
  }
}
