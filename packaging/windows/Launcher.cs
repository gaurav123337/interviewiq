using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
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

    [STAThread]
    static int Main(string[] args)
    {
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
