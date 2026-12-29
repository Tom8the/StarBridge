using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("星桥 StarBridge")]
[assembly: AssemblyProduct("StarBridge")]

static class DesktopClient {
    const string Url = "http://127.0.0.1:13445/";

    // Publish atomically and leave version.txt under the existing updater's control.
    static string Prepare(string id) {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                   "StarBridgeClient", "desktop");
        string dir = Path.Combine(root, id);
        if (Directory.Exists(dir)) return dir;
        string temp = Path.Combine(root, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        using (Stream data = Assembly.GetExecutingAssembly().GetManifestResourceStream(id))
        using (var zip = new ZipArchive(data, ZipArchiveMode.Read, false, System.Text.Encoding.UTF8)) {
            zip.ExtractToDirectory(temp);
        }
        try { Directory.Move(temp, dir); }
        catch (IOException) { if (!Directory.Exists(dir)) throw; }
        return dir;
    }

    static void Open(object sender, EventArgs args) {
        try { Process.Start(Url); }
        catch { MessageBox.Show("请在浏览器打开 " + Url, "星桥"); }
    }

    [STAThread]
    static int Main(string[] args) {
        bool check = Array.IndexOf(args, "--check") >= 0;
        bool silent = Array.IndexOf(args, "--no-open") >= 0;
        try {
            string id = Assembly.GetExecutingAssembly().GetManifestResourceNames()[0];
            bool first;
            using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset,
                        check ? null : @"Local\StarBridge-" + id, out first)) {
                if (Array.IndexOf(args, "--exit") >= 0) {
                    if (!first) quit.Set();
                    return 0;
                }
                if (!check && !first) {
                    if (!silent) Open(null, EventArgs.Empty);
                    return 0;
                }
                string dir = Prepare(id);
                var info = new ProcessStartInfo(Path.Combine(dir, "bin", "node.exe"),
                    "\"" + Path.Combine(dir, "web.mjs") + "\" " +
                    (check ? "--check" : silent ? "--tray --no-open" : "--tray"));
                info.WorkingDirectory = dir;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables.Remove("NODE_PATH");
                using (var child = Process.Start(info)) {
                    if (check) { child.WaitForExit(); return child.ExitCode; }
                    try {
                        using (var tray = new NotifyIcon())
                        using (var menu = new ContextMenuStrip())
                        using (var timer = new System.Windows.Forms.Timer())
                        using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath)) {
                            tray.Icon = icon;
                            tray.Text = "星桥 StarBridge";
                            tray.DoubleClick += Open;
                            menu.Items.Add("打开星桥", null, Open);
                            menu.Items.Add("退出星桥", null, delegate { Application.ExitThread(); });
                            tray.ContextMenuStrip = menu;
                            tray.Visible = true;
                            timer.Interval = 500;
                            timer.Tick += delegate { if (child.HasExited || quit.WaitOne(0)) Application.ExitThread(); };
                            timer.Start();
                            Application.Run();
                            tray.Visible = false;
                        }
                    } finally {
                        child.StandardInput.Close();
                    }
                    if (child.WaitForExit(3000) && child.ExitCode != 0)
                        throw new Exception("请检查服务器连接、证书和本机 13445 端口占用情况。");
                }
            }
            return 0;
        } catch (Exception e) {
            if (!check && !silent) MessageBox.Show(e.Message, "星桥启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
