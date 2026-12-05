// The server's own log, %LOCALAPPDATA%\Audio Central\logs\server.log, for when it runs
// from the tray with no console to write to. One older log is kept
// (server.old.log), so it never grows without end. Lines written as errors start
// with "! ".

using System.Text;

namespace AudioCentral.Tray;

public sealed class ServerLog : IDisposable
{
  public const long Limit = 5 * 1024 * 1024;
  readonly StreamWriter? file;
  readonly Lock gate = new();

  public ServerLog(string dir)
  {
    try
    {
      Directory.CreateDirectory(dir);
      var path = Path.Combine(dir, "server.log");
      if (File.Exists(path) && new FileInfo(path).Length > Limit)
      {
        File.Move(path, Path.Combine(dir, "server.old.log"), overwrite: true);
      }
      file = new StreamWriter(new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete), new UTF8Encoding(false))
      {
        AutoFlush = true,
      };
    }
    catch
    {
      file = null;    // no log, but still run
    }
  }

  public void Line(string line, bool error)
  {
    lock (gate)
    {
      try
      {
        file?.WriteLine(error ? "! " + line : line);
      }
      catch
      {
        // Disk full or similar: carry on without logging.
      }
    }
  }

  // Console output, a line at a time, to the log (and to wherever it went before).
  public TextWriter Writer(TextWriter? also, bool error) => TextWriter.Synchronized(new LineWriter(this, also, error));

  public void Dispose()
  {
    lock (gate) file?.Dispose();
  }

  sealed class LineWriter(ServerLog log, TextWriter? also, bool error) : TextWriter
  {
    readonly StringBuilder pending = new();
    public override Encoding Encoding => Encoding.UTF8;

    public override void Write(char value)
    {
      if (value == '\n')
      {
        var line = pending.ToString().TrimEnd('\r');
        pending.Clear();
        log.Line(line, error);
        also?.WriteLine(line);
      }
      else
      {
        pending.Append(value);
      }
    }

    public override void Write(string? value)
    {
      foreach (var c in value ?? "") Write(c);
    }

    public override void Flush()
    {
      also?.Flush();
    }
  }
}
