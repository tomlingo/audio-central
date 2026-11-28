// Audio Central for Windows: the tray app.
//
// Runs the Audio Central server (the bundled node.exe with app\server.js) in the
// background while you're signed in, and puts an icon by the clock:
//   Open Audio Central (or double-click the icon), Start with Windows, Open log
//   folder, Quit.
// The server's output goes to %LOCALAPPDATA%\Audio Central\logs\server.log. If the
// server stops by itself it's started again, unless it keeps failing at start-up.
//
// Built with the C# compiler that comes with Windows (.NET Framework 4), so it
// sticks to C# 5: see build.ps1.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: System.Reflection.AssemblyTitle("Audio Central")]
[assembly: System.Reflection.AssemblyProduct("Audio Central")]

namespace AudioCentral
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            bool openAtStart = Array.IndexOf(args, "--open") >= 0;
            bool created;
            using (var mutex = new Mutex(true, "Local\\AudioCentralTray", out created))
            {
                // Already running: just open the page.
                if (!created)
                {
                    Tray.OpenPage(Tray.PageUrl());
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (var tray = new Tray(openAtStart))
                {
                    Application.Run();
                }
            }
        }
    }

    sealed class Tray : IDisposable
    {
        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        const string RunName = "Audio Central";
        const long LogLimit = 5 * 1024 * 1024;
        // A server that stops this soon after starting has failed to start.
        static readonly TimeSpan StartGrace = TimeSpan.FromSeconds(20);

        readonly string appDir;
        readonly string logDir;
        readonly NotifyIcon icon;
        readonly Control ui;      // runs things on the tray's own thread
        readonly ToolStripMenuItem startWithWindows;
        readonly object logLock = new object();
        Process server;
        StreamWriter log;
        DateTime startedAt;
        int quickFailures;
        bool quitting;
        bool openWhenReady;

        public Tray(bool openAtStart)
        {
            appDir = Path.GetDirectoryName(Application.ExecutablePath);
            logDir = Path.Combine(AppDataDir(), "logs");
            openWhenReady = openAtStart;
            ui = new Control();
            ui.CreateControl();
            IntPtr handle = ui.Handle;   // made now, so other threads can hand work to it

            var menu = new ContextMenuStrip();
            var open = new ToolStripMenuItem("Open Audio Central", null, delegate { OpenPage(PageUrl()); });
            open.Font = new Font(open.Font, FontStyle.Bold);
            startWithWindows = new ToolStripMenuItem("Start with Windows", null, delegate { ToggleStartWithWindows(); });
            startWithWindows.Checked = StartsWithWindows();
            menu.Items.Add(open);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(startWithWindows);
            menu.Items.Add(new ToolStripMenuItem("Open log folder", null, delegate { OpenLogFolder(); }));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(new ToolStripMenuItem("Quit Audio Central", null, delegate { Quit(); }));

            icon = new NotifyIcon();
            icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            icon.Text = "Audio Central";
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += delegate { OpenPage(PageUrl()); };
            icon.Visible = true;

            // Signing out or shutting down: stop the server properly.
            Application.ApplicationExit += delegate { StopServer(); };
            SystemEvents.SessionEnding += delegate { StopServer(); };

            StartServer();
        }

        // ---- Where things are ----

        public static string AppDataDir()
        {
            string custom = Environment.GetEnvironmentVariable("AUDIO_CENTRAL_HOME");
            if (!string.IsNullOrEmpty(custom)) return custom;
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Audio Central");
        }

        public static string PageUrl()
        {
            string port = Environment.GetEnvironmentVariable("PORT");
            return "http://localhost:" + (string.IsNullOrEmpty(port) ? "3000" : port) + "/";
        }

        public static void OpenPage(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch (Exception)
            {
                // No browser set up; nothing more to do.
            }
        }

        // ---- The server ----

        void StartServer()
        {
            string node = Path.Combine(appDir, "node", "node.exe");
            string script = Path.Combine(appDir, "app", "server.js");
            if (!File.Exists(node) || !File.Exists(script))
            {
                Fail("Audio Central's files are missing. Please reinstall it.");
                return;
            }
            OpenLog();

            var info = new ProcessStartInfo(node, "\"" + script + "\"");
            info.WorkingDirectory = Path.Combine(appDir, "app");
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardInput = true;
            info.RedirectStandardOutput = true;
            info.RedirectStandardError = true;
            info.EnvironmentVariables["AUDIO_CENTRAL_STDIN_STOP"] = "1";

            server = new Process();
            server.StartInfo = info;
            server.EnableRaisingEvents = true;
            server.OutputDataReceived += (s, e) => Log(e.Data, false);
            server.ErrorDataReceived += (s, e) => Log(e.Data, true);
            server.Exited += delegate { ui.BeginInvoke((MethodInvoker)ServerExited); };
            try
            {
                server.Start();
            }
            catch (Exception ex)
            {
                Fail("Audio Central couldn't start: " + ex.Message);
                return;
            }
            startedAt = DateTime.Now;
            server.BeginOutputReadLine();
            server.BeginErrorReadLine();
            Log("---- Started " + startedAt.ToString("yyyy-MM-dd HH:mm:ss") + " ----", false);
        }

        void ServerExited()
        {
            if (quitting) return;
            int code = server.ExitCode;
            Log("---- Stopped (exit code " + code + ") ----", false);
            if (DateTime.Now - startedAt < StartGrace) quickFailures++;
            else quickFailures = 0;
            if (quickFailures >= 3)
            {
                Fail("Audio Central keeps stopping as it starts (another program may be using port 3000). See the log for details.");
                return;
            }
            // Try again shortly.
            var timer = new System.Windows.Forms.Timer();
            timer.Interval = 3000;
            timer.Tick += delegate { timer.Stop(); timer.Dispose(); if (!quitting) StartServer(); };
            timer.Start();
        }

        void StopServer()
        {
            quitting = true;
            if (server == null) return;
            try
            {
                if (!server.HasExited)
                {
                    // Closing its input asks the server to stop (and stop music on the speakers).
                    server.StandardInput.Close();
                    if (!server.WaitForExit(5000)) server.Kill();
                }
            }
            catch (Exception)
            {
                // Already gone.
            }
            CloseLog();
        }

        void Quit()
        {
            StopServer();
            icon.Visible = false;
            Application.Exit();
        }

        void Fail(string message)
        {
            Log(message, true);
            icon.ShowBalloonTip(15000, "Audio Central", message, ToolTipIcon.Error);
        }

        // ---- The log ----

        void OpenLog()
        {
            lock (logLock)
            {
                if (log != null) return;
                try
                {
                    Directory.CreateDirectory(logDir);
                    string file = Path.Combine(logDir, "server.log");
                    // Keep one older log, so it never grows without end.
                    if (File.Exists(file) && new FileInfo(file).Length > LogLimit)
                    {
                        string old = Path.Combine(logDir, "server.old.log");
                        if (File.Exists(old)) File.Delete(old);
                        File.Move(file, old);
                    }
                    log = new StreamWriter(file, true);
                    log.AutoFlush = true;
                }
                catch (Exception)
                {
                    log = null;   // no log, but still run
                }
            }
        }

        void CloseLog()
        {
            lock (logLock)
            {
                if (log != null) log.Dispose();
                log = null;
            }
        }

        void Log(string line, bool error)
        {
            if (line == null) return;
            // The server says where it's running once it's ready: open the page then.
            if (openWhenReady && line.StartsWith("Audio Central running at"))
            {
                openWhenReady = false;
                OpenPage(PageUrl());
            }
            lock (logLock)
            {
                if (log == null) return;
                try
                {
                    log.WriteLine(error ? "! " + line : line);
                }
                catch (Exception)
                {
                    // Disk full or similar: carry on without logging.
                }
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
            using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
            {
                return key != null && key.GetValue(RunName) != null;
            }
        }

        void ToggleStartWithWindows()
        {
            using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (StartsWithWindows()) key.DeleteValue(RunName, false);
                else key.SetValue(RunName, "\"" + Application.ExecutablePath + "\"");
            }
            startWithWindows.Checked = StartsWithWindows();
        }

        public void Dispose()
        {
            StopServer();
            icon.Visible = false;
            icon.Dispose();
            ui.Dispose();
        }
    }
}
