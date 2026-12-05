// The log the server keeps when it runs from the tray.

using AudioCentral.Tray;

namespace AudioCentral.Tests;

public class ServerLogTests
{
  [Fact]
  public void WritesWholeLinesAndMarksErrors()
  {
    using var dir = new TempDir();
    var console = new StringWriter();
    using (var log = new ServerLog(dir.Path))
    {
      var output = log.Writer(console, error: false);
      var errors = log.Writer(null, error: true);
      output.Write("Audio Central running ");
      output.WriteLine("at http://localhost:3000");
      errors.WriteLine("Library scan failed: nope");
      output.Write("not finished");
    }
    Assert.Equal(["Audio Central running at http://localhost:3000", "! Library scan failed: nope"], File.ReadAllLines(dir["server.log"]));
    Assert.Equal("Audio Central running at http://localhost:3000" + Environment.NewLine, console.ToString());
  }

  [Fact]
  public void KeepsOneOlderLog()
  {
    using var dir = new TempDir();
    File.WriteAllText(dir["server.old.log"], "oldest");
    File.WriteAllText(dir["server.log"], new string('x', (int)ServerLog.Limit + 1));
    using (var log = new ServerLog(dir.Path)) log.Line("new", false);
    Assert.Equal(ServerLog.Limit + 1, new FileInfo(dir["server.old.log"]).Length);
    Assert.Equal(["new"], File.ReadAllLines(dir["server.log"]));

    // A small log is added to.
    using (var log = new ServerLog(dir.Path)) log.Line("more", false);
    Assert.Equal(["new", "more"], File.ReadAllLines(dir["server.log"]));
  }

  [Fact]
  public void RunsWithoutALogItCantWrite()
  {
    using var dir = new TempDir();
    File.WriteAllText(dir["logs"], "a file where the folder should be");
    using var log = new ServerLog(dir["logs"]);
    log.Line("nowhere to go", true);
    log.Writer(null, false).WriteLine("still fine");
  }
}
