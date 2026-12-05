// Audio Central's icon by the clock. The server runs in the same program, in the
// background while you're signed in:
//   Open Audio Central (or double-click the icon), Start with Windows, Open log
//   folder, Quit.
// Its output goes to logs\server.log in the app data folder (see ServerLog).
//
// TRAY=off runs the server alone, writing to the console instead (for development
// and test copies).

using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AudioCentral.Tray;

public sealed partial class TrayApp : IDisposable
{
  const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
  const string RunName = "Audio Central";

  readonly string pageUrl;
  readonly string logDir;
  readonly bool openWhenReady;
  readonly ServerLog log;
  readonly Mutex mutex;
  readonly ManualResetEventSlim ready = new();
  readonly ManualResetEventSlim quit = new();
  readonly Thread thread;
  NotifyIcon? icon;
  Control? ui;
  ToolStripMenuItem? startWithWindows;

  // Asks the server to stop (Quit, or Windows signing out).
  public Action? Stop { get; set; }

  [LibraryImport("kernel32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static partial bool AttachConsole(int processId);

  // Whether to run with the tray: on unless TRAY=off.
  public static bool Wanted() =>
    !string.Equals(Environment.GetEnvironmentVariable("TRAY")?.Trim(), "off", StringComparison.OrdinalIgnoreCase);

  // Without the tray, output goes to the console the program was started from (it's
  // a windowed program, so it has none of its own).
  public static void UseParentConsole()
  {
    if (!Console.IsOutputRedirected) AttachConsole(-1);
  }

  // Starts the tray, or, if Audio Central is already running, opens its page and
  // returns null (this copy should then end).
  public static TrayApp? Begin(string[] args, string pageUrl, string appDataDir)
  {
    var mutex = new Mutex(true, @"Local\AudioCentralTray", out var created);
    if (!created)
    {
      mutex.Dispose();
      OpenPage(pageUrl);
      return null;
    }
    return new TrayApp(mutex, args.Contains("--open"), pageUrl, Path.Combine(appDataDir, "logs"));
  }

  TrayApp(Mutex mutex, bool open, string pageUrl, string logDir)
  {
    this.mutex = mutex;
    this.pageUrl = pageUrl;
    this.logDir = logDir;
    openWhenReady = open;
    log = new ServerLog(logDir);
    var console = Console.IsOutputRedirected ? Console.Out : null;
    var consoleErrors = Console.IsErrorRedirected ? Console.Error : null;
    Console.SetOut(log.Writer(console, error: false));
    Console.SetError(log.Writer(consoleErrors, error: true));
    log.Line($"---- Started {DateTime.Now:yyyy-MM-dd HH:mm:ss} ----", false);
    AppDomain.CurrentDomain.UnhandledException += (_, e) => Fail($"Audio Central stopped: {(e.ExceptionObject as Exception)?.Message}", wait: true);

    thread = new Thread(Run) { IsBackground = true, Name = "Tray" };
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    ready.Wait();
  }

  void Run()
  {
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    ui = new Control();
    ui.CreateControl();
    _ = ui.Handle;     // made now, so other threads can hand work to it

    var menu = new ContextMenuStrip();
    var open = new ToolStripMenuItem("Open Audio Central", null, (_, _) => OpenPage(pageUrl));
    open.Font = new Font(open.Font, FontStyle.Bold);
    startWithWindows = new ToolStripMenuItem("Start with Windows", null, (_, _) => ToggleStartWithWindows()) { Checked = StartsWithWindows() };
    menu.Items.Add(open);
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add(startWithWindows);
    menu.Items.Add(new ToolStripMenuItem("Open log folder", null, (_, _) => OpenLogFolder()));
    menu.Items.Add(new ToolStripSeparator());
    menu.Items.Add(new ToolStripMenuItem("Quit Audio Central", null, (_, _) => Quit()));

    icon = new NotifyIcon { Icon = AppIcon(), Text = "Audio Central", ContextMenuStrip = menu, Visible = true };
    icon.DoubleClick += (_, _) => OpenPage(pageUrl);

    // Signing out or shutting down: stop the server properly.
    SystemEvents.SessionEnding += (_, _) => Quit(wait: true);

    ready.Set();
    Application.Run();
    icon.Visible = false;
    icon.Dispose();
  }

  // The app's own icon: the program's, or else the web app's.
  static Icon AppIcon()
  {
    try
    {
      var png = AppPaths.FindPublicDir() is string pub ? Path.Combine(pub, "icons", "icon-192.png") : null;
      if (png is not null && File.Exists(png))
      {
        using var source = new Bitmap(png);
        using var small = new Bitmap(source, SystemInformation.SmallIconSize.Width * 2, SystemInformation.SmallIconSize.Height * 2);
        return Icon.FromHandle(small.GetHicon());
      }
    }
    catch
    {
      // Fall back to the program's icon.
    }
    return Icon.ExtractAssociatedIcon(Environment.ProcessPath!) ?? SystemIcons.Application;
  }

  void OnUi(Action action)
  {
    if (ui is { IsHandleCreated: true, IsDisposed: false }) ui.BeginInvoke(action);
  }

  // The server is running: open the page if asked to.
  public void Started()
  {
    if (openWhenReady) OpenPage(pageUrl);
  }

  // Shows a problem by the clock (and in the log). wait: also keep it on screen until
  // it's been seen, for a problem that's about to end the program.
  public void Fail(string message, bool wait = false)
  {
    log.Line(message, true);
    if (wait)
    {
      MessageBox.Show(message, "Audio Central", MessageBoxButtons.OK, MessageBoxIcon.Error);
      return;
    }
    OnUi(() => icon?.ShowBalloonTip(15000, "Audio Central", message, ToolTipIcon.Error));
  }

  // For when the server couldn't start: the icon stays (with its log) until Quit.
  public void WaitForQuit() => quit.Wait();

  void Quit(bool wait = false)
  {
    quit.Set();
    var stop = Task.Run(() => Stop?.Invoke());
    if (wait) stop.Wait(TimeSpan.FromSeconds(5));
  }

  public static void OpenPage(string url)
  {
    try
    {
      Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }
    catch
    {
      // No browser set up; nothing more to do.
    }
  }

  void OpenLogFolder()
  {
    Directory.CreateDirectory(logDir);
    OpenPage(logDir);
  }

  // ---- Start with Windows (this user only) ----

  static bool StartsWithWindows()
  {
    using var key = Registry.CurrentUser.OpenSubKey(RunKey);
    return key?.GetValue(RunName) is not null;
  }

  void ToggleStartWithWindows()
  {
    using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
    {
      if (StartsWithWindows()) key.DeleteValue(RunName, false);
      else key.SetValue(RunName, $"\"{Environment.ProcessPath}\"");
    }
    startWithWindows!.Checked = StartsWithWindows();
  }

  public void Dispose()
  {
    log.Line($"---- Stopped {DateTime.Now:yyyy-MM-dd HH:mm:ss} ----", false);
    OnUi(Application.ExitThread);
    thread.Join(TimeSpan.FromSeconds(2));
    log.Dispose();
    mutex.ReleaseMutex();
    mutex.Dispose();
  }
}
