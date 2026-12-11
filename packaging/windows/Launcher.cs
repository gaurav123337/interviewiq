using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const string Title = "InterviewIQ Companion";
    const string Jobs = "https://job-assist.wasmer.app/#/jobs";
    const string Instance = @"Local\InterviewIQ.Companion";

    static void Open(string url)
    {
        Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    // Match the entire original argument, not a normalized Uri: even an explicit :443, encoded slash,
    // tracking suffix or final newline is a different handoff from the reviewed canonical posting.
    static readonly Regex EuPosting = new Regex(@"\Ahttps://job-boards\.eu\.greenhouse\.io/[a-z0-9_-]{1,100}/jobs/[1-9][0-9]{0,14}\z", RegexOptions.CultureInvariant);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct ShellInfo
    {
        public int Size, Mask;
        public IntPtr Window;
        public string Verb, File, Parameters, Directory;
        public int Show;
        public IntPtr Instance, IdList;
        public string Class;
        public IntPtr ClassKey;
        public uint HotKey;
        public IntPtr IconOrMonitor, ProcessHandle;
    }
    internal delegate bool ShellDispatch(ref ShellInfo info, long deadline);

    [DllImport("shell32.dll", ExactSpelling = true)]
    static extern bool ShellExecuteExW(ref ShellInfo info);
    [DllImport("ole32.dll")] static extern int CoInitializeEx(IntPtr reserved, uint flags);
    [DllImport("ole32.dll")] static extern void CoUninitialize();
    [DllImport("shlwapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int AssocQueryStringW(uint flags, uint kind, string association, string verb, StringBuilder result, ref uint chars);
    [DllImport("wtsapi32.dll", ExactSpelling = true)]
    static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int kind, out IntPtr buffer, out uint bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern IntPtr GetThreadDesktop(uint threadId);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern bool GetUserObjectInformationW(IntPtr handle, int kind, StringBuilder name, uint bytes, out uint needed);

    static string DesktopName(IntPtr handle)
    {
        var name = new StringBuilder(256);
        uint needed;
        return handle != IntPtr.Zero && GetUserObjectInformationW(handle, 2 /* UOI_NAME */, name, (uint)name.Capacity * 2, out needed) ? name.ToString() : null;
    }

    static bool HasInteractiveHttpsHandler()
    {
        if (!Environment.UserInteractive) return false;
        int session;
        using (var current = Process.GetCurrentProcess()) session = current.SessionId;
        IntPtr state;
        uint bytes;
        if (session == 0 || !WTSQuerySessionInformationW(IntPtr.Zero, session, 8 /* WTSConnectState */, out state, out bytes)) return false;
        try { if (state == IntPtr.Zero || bytes < 4 || Marshal.ReadInt32(state) != 0 /* WTSActive */) return false; }
        finally { WTSFreeMemory(state); }
        // A disconnected RDP session, locked/secure desktop or non-interactive worker cannot hand off to the user.
        IntPtr input = OpenInputDesktop(0, false, 1 /* DESKTOP_READOBJECTS */);
        if (input == IntPtr.Zero) return false;
        try {
            string active = DesktopName(input);
            if (String.IsNullOrEmpty(active) || !String.Equals(active, DesktopName(GetThreadDesktop(GetCurrentThreadId())), StringComparison.OrdinalIgnoreCase)) return false;
        } finally { CloseDesktop(input); }
        // Query the current user's HTTPS/open association, verifying its target and disallowing the Unknown fallback.
        // This is discovery only. Never invoke the resolved executable, construct a command line, or navigate to probe it.
        var handler = new StringBuilder(32768);
        uint count = (uint)handler.Capacity;
        if (AssocQueryStringW(0x1000 | 0x400 | 0x40, 2 /* ASSOCSTR_EXECUTABLE */, "https", "open", handler, ref count) != 0) return false;
        string file = handler.ToString();
        return Path.IsPathRooted(file) && String.Equals(Path.GetExtension(file), ".exe", StringComparison.OrdinalIgnoreCase) && File.Exists(file);
    }

    static long UtcMillis() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
    static bool LiveDeadline(long deadline, long now) { return now < deadline && deadline - now <= 300000; }

    static bool WindowsOpen(ref ShellInfo info, long deadline)
    {
        if (CoInitializeEx(IntPtr.Zero, 6 /* STA | DISABLE_OLE1DDE */) < 0) return false;
        try { return LiveDeadline(deadline, UtcMillis()) && ShellExecuteExW(ref info); } finally { CoUninitialize(); }
    }

    internal static int? TryEuHandoff(string[] args, Func<bool> available, ShellDispatch dispatch, TextWriter output, Func<long> clock = null)
    {
        if (args.Length == 0 || (args[0] != "--check-eu-handoff" && args[0] != "--open-eu-posting")) return null;
        try {
            bool probe = args[0] == "--check-eu-handoff";
            long deadline = 0;
            Func<long> now = clock ?? UtcMillis;
            if (probe ? args.Length != 1 : (args.Length != 3 || !EuPosting.IsMatch(args[1]) ||
                !Int64.TryParse(args[2], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out deadline) ||
                deadline.ToString(System.Globalization.CultureInfo.InvariantCulture) != args[2] || !LiveDeadline(deadline, now()))) return 2;
            if (!available()) return 1;
            if (!probe) {
                // NOASYNC waits for shell dispatch before this short-lived process exits; NO_UI suppresses error dialogs.
                // No process handle is necessary when an existing browser accepts. Success says nothing about the page.
                var info = new ShellInfo { Size = Marshal.SizeOf(typeof(ShellInfo)), Mask = 0x100 | 0x400,
                    Verb = "open", File = args[1], Show = 1 /* SW_SHOWNORMAL */ };
                if (!LiveDeadline(deadline, now()) || !dispatch(ref info, deadline)) return 1;
            }
            output.Write(probe ? "eu-handoff-v1" : "eu-handoff-accepted-v1");
            output.Flush();
            return 0;
        } catch { return 1; } // A machine-readable request never falls back to tray UI, Jobs, or another launch.
    }

    [STAThread]
    static int Main(string[] args)
    {
        int? handoff = TryEuHandoff(args, HasInteractiveHttpsHandler, WindowsOpen, Console.Out);
        if (handoff.HasValue) return handoff.Value;
        try
        {
            if (args.Length == 1 && args[0] == "--check-package") return CheckPackage();
            if (args.Length == 2 && args[0] == "--show-approval")
            {
                Guid id;
                if (!Guid.TryParseExact(args[1], "D", out id)) return 2;
                string request = id.ToString("D");
                Open(Jobs + "?companionSetup=" + request);
                MessageBox.Show("Approve this computer only if the code in Jobs matches: " +
                    request.Substring(request.Length - 6).ToUpperInvariant() + "\n\nYou do not need to copy or enter the code.", Title);
                return 0;
            }
            if (args.Length > 1 || (args.Length == 1 && args[0] != "--repair")) return 2;
            bool first;
            using (var mutex = new Mutex(true, Instance, out first))
            {
                if (!first)
                {
                    MessageBox.Show("The companion is already running. Use its icon in the notification area to stop it before repairing.", Title);
                    return 0;
                }
                return Run(args.Length == 1);
            }
        }
        catch
        {
            MessageBox.Show("The companion could not open. Reinstall it from InterviewIQ Jobs and try again.", Title);
            return 1;
        }
    }

    static ProcessStartInfo Node(string arguments)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        var info = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"), arguments)
        {
            WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardError = true, RedirectStandardOutput = true
        };
        foreach (string key in new System.Collections.ArrayList(info.EnvironmentVariables.Keys))
        {
            if (key.StartsWith("INTERVIEWIQ_", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("NODE_OPTIONS", StringComparison.OrdinalIgnoreCase) || key.Equals("NODE_PATH", StringComparison.OrdinalIgnoreCase))
                info.EnvironmentVariables.Remove(key);
        }
        info.EnvironmentVariables["PLAYWRIGHT_BROWSERS_PATH"] = Path.Combine(root, "browsers");
        info.EnvironmentVariables["INTERVIEWIQ_COMPANION_LAUNCHER"] = Application.ExecutablePath;
        return info;
    }

    static int CheckPackage()
    {
        using (var child = Process.Start(Node("\"verify-package.mjs\"")))
        {
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            return child.WaitForExit(60000) ? child.ExitCode : 1;
        }
    }

    static int Run(bool repair)
    {
        using (var child = Process.Start(Node("\"scripts\\apply-companion.js\" --installed" + (repair ? " --repair" : ""))))
        using (var icon = new NotifyIcon { Icon = SystemIcons.Application, Text = Title, Visible = true })
        using (var menu = new ContextMenu())
        using (var monitor = new System.Windows.Forms.Timer { Interval = 500 })
        {
            string lastError = null;
            child.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (!String.IsNullOrWhiteSpace(e.Data)) lastError = e.Data;
            };
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            menu.MenuItems.Add("Open InterviewIQ Jobs", delegate { Open(Jobs); });
            var stop = menu.MenuItems.Add("Stop companion", delegate {
                if (child.HasExited) return;
                child.StandardInput.WriteLine("stop");
                child.StandardInput.Flush();
            });
            icon.ContextMenu = menu;
            monitor.Tick += delegate {
                if (!child.HasExited) return;
                stop.Enabled = false;
                monitor.Stop();
                Application.ExitThread();
            };
            monitor.Start();
            Application.Run();
            icon.Visible = false;
            child.WaitForExit();
            if (child.ExitCode != 0) MessageBox.Show(lastError ?? "The companion stopped. Open Jobs to check the pairing.", Title);
            return child.ExitCode;
        }
    }
}
