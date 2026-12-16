using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("TokRank")]
[assembly: AssemblyDescription("Private AI Token Tracker")]
[assembly: AssemblyProduct("TokRank")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace TokRankWin
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)3072;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new TokRankTrayContext());
        }
    }

    class LocalConfig
    {
        public string serverUrl { get; set; }
        public string username { get; set; }
        public string displayName { get; set; }
        public string deviceId { get; set; }
        public string encryptedToken { get; set; }
    }

    static class DpapiStore
    {
        public static string Protect(string plain)
        {
            if (string.IsNullOrEmpty(plain)) return null;
            byte[] data = Encoding.UTF8.GetBytes(plain);
            byte[] enc = ProtectedData.Protect(data, null, DataProtectionScope.CurrentUser);
            return Convert.ToBase64String(enc);
        }

        public static string Unprotect(string cipher)
        {
            if (string.IsNullOrEmpty(cipher)) return null;
            try
            {
                byte[] enc = Convert.FromBase64String(cipher);
                byte[] plain = ProtectedData.Unprotect(enc, null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(plain);
            }
            catch { return null; }
        }
    }

    class TokRankTrayContext : ApplicationContext
    {
        private readonly NotifyIcon trayIcon;
        private readonly MainWindow window;
        private readonly Timer autoSyncTimer;

        public TokRankTrayContext()
        {
            window = new MainWindow();

            var menu = new ContextMenuStrip();
            menu.Items.Add("Ouvrir TokRank", null, (s, e) => ShowWindow());
            menu.Items.Add("Synchroniser maintenant", null, (s, e) => window.TriggerSync());
            menu.Items.Add("Ouvrir le classement", null, (s, e) => window.OpenDashboard());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("Quitter", null, (s, e) => ExitApp());

            trayIcon = new NotifyIcon
            {
                Icon = CreateBoltIcon(),
                Text = "TokRank — Suivi tokens IA",
                ContextMenuStrip = menu,
                Visible = true
            };
            trayIcon.MouseClick += (s, e) =>
            {
                if (e.Button == MouseButtons.Left) ShowWindow();
            };

            autoSyncTimer = new Timer { Interval = 30 * 60 * 1000 };
            autoSyncTimer.Tick += (s, e) =>
            {
                if (window.IsConnected) window.TriggerSync();
            };
            autoSyncTimer.Start();

            ShowWindow();
        }

        private void ShowWindow()
        {
            if (!window.Visible) window.Show();
            if (window.WindowState == FormWindowState.Minimized) window.WindowState = FormWindowState.Normal;
            window.Activate();
        }

        private void ExitApp()
        {
            autoSyncTimer.Stop();
            trayIcon.Visible = false;
            trayIcon.Dispose();
            window.AllowClose = true;
            window.Close();
            Application.Exit();
        }

        private static Icon CreateBoltIcon()
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                using (var bg = new SolidBrush(Color.FromArgb(15, 23, 42)))
                    g.FillEllipse(bg, 1, 1, 30, 30);
                var pts = new[]
                {
                    new PointF(18, 5), new PointF(8, 18), new PointF(15, 18),
                    new PointF(13, 27), new PointF(24, 14), new PointF(17, 14)
                };
                using (var fg = new SolidBrush(Color.White))
                    g.FillPolygon(fg, pts);
                return Icon.FromHandle(bmp.GetHicon());
            }
        }
    }

    class MainWindow : Form
    {
        public bool AllowClose { get; set; }

        private readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(15) };
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private readonly string configDir;
        private readonly string configPath;

        private LocalConfig cfg = new LocalConfig();
        private string deviceToken;
        private bool isLinking;
        private bool isSyncing;
        private string activeLinkId;
        private string activePollToken;
        private string activeBaseUrl;
        private Timer pollTimer;

        // UI controls
        private readonly Panel pnlDisconnected = new Panel();
        private readonly Panel pnlConnected = new Panel();
        private readonly TextBox txtDns = new TextBox();
        private readonly Button btnConnect = new Button();
        private readonly Label lblCode = new Label();
        private readonly Label lblStatus = new Label();

        private readonly Label lblAccount = new Label();
        private readonly Label lblServer = new Label();
        private readonly Label lblLastSync = new Label();
        private readonly Button btnSync = new Button();
        private readonly Button btnOpen = new Button();
        private readonly Button btnDisconnect = new Button();

        public bool IsConnected
        {
            get { return !string.IsNullOrEmpty(deviceToken) && !string.IsNullOrEmpty(cfg.serverUrl); }
        }

        public MainWindow()
        {
            configDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".tokrank");
            configPath = Path.Combine(configDir, "config.json");

            Text = "TokRank";
            Width = 370;
            Height = 310;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(247, 248, 250);
            Font = new Font("Segoe UI", 9.5f);

            FormClosing += (s, e) =>
            {
                if (!AllowClose)
                {
                    e.Cancel = true;
                    Hide();
                }
            };

            BuildUi();
            LoadConfig();
            RefreshUi();
        }

        private void BuildUi()
        {
            var header = new Label
            {
                Text = "TokRank",
                Font = new Font("Segoe UI", 14f, FontStyle.Bold),
                ForeColor = Color.FromArgb(15, 23, 42),
                Location = new Point(22, 16),
                AutoSize = true
            };
            Controls.Add(header);

            // Disconnected panel
            pnlDisconnected.Location = new Point(22, 56);
            pnlDisconnected.Size = new Size(310, 200);

            var lblHint = new Label
            {
                Text = "Domaine du site TokRank :",
                ForeColor = Color.FromArgb(71, 85, 105),
                Location = new Point(0, 0),
                AutoSize = true
            };
            txtDns.Text = "tokrank.valox.dev";
            txtDns.Location = new Point(0, 24);
            txtDns.Width = 310;

            btnConnect.Text = "Se connecter sur le site";
            btnConnect.BackColor = Color.FromArgb(0, 113, 227);
            btnConnect.ForeColor = Color.White;
            btnConnect.FlatStyle = FlatStyle.Flat;
            btnConnect.FlatAppearance.BorderSize = 0;
            btnConnect.Location = new Point(0, 62);
            btnConnect.Size = new Size(310, 34);
            btnConnect.Click += async (s, e) => await StartLinkAsync();

            lblCode.Font = new Font("Consolas", 15f, FontStyle.Bold);
            lblCode.TextAlign = ContentAlignment.MiddleCenter;
            lblCode.Location = new Point(0, 108);
            lblCode.Size = new Size(310, 34);
            lblCode.ForeColor = Color.FromArgb(15, 23, 42);

            lblStatus.Location = new Point(0, 148);
            lblStatus.Size = new Size(310, 44);
            lblStatus.ForeColor = Color.FromArgb(71, 85, 105);

            pnlDisconnected.Controls.AddRange(new Control[] { lblHint, txtDns, btnConnect, lblCode, lblStatus });
            Controls.Add(pnlDisconnected);

            // Connected panel
            pnlConnected.Location = new Point(22, 56);
            pnlConnected.Size = new Size(310, 200);

            lblAccount.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            lblAccount.Location = new Point(0, 0);
            lblAccount.AutoSize = true;

            lblServer.ForeColor = Color.FromArgb(71, 85, 105);
            lblServer.Location = new Point(0, 26);
            lblServer.AutoSize = true;

            lblLastSync.ForeColor = Color.FromArgb(5, 150, 105);
            lblLastSync.Location = new Point(0, 54);
            lblLastSync.Size = new Size(310, 22);

            btnSync.Text = "Synchroniser";
            btnSync.BackColor = Color.FromArgb(15, 23, 42);
            btnSync.ForeColor = Color.White;
            btnSync.FlatStyle = FlatStyle.Flat;
            btnSync.FlatAppearance.BorderSize = 0;
            btnSync.Location = new Point(0, 90);
            btnSync.Size = new Size(150, 34);
            btnSync.Click += (s, e) => TriggerSync();

            btnOpen.Text = "Classement";
            btnOpen.BackColor = Color.White;
            btnOpen.FlatStyle = FlatStyle.Flat;
            btnOpen.Location = new Point(160, 90);
            btnOpen.Size = new Size(150, 34);
            btnOpen.Click += (s, e) => OpenDashboard();

            btnDisconnect.Text = "Déconnecter cet appareil";
            btnDisconnect.ForeColor = Color.FromArgb(220, 38, 38);
            btnDisconnect.FlatStyle = FlatStyle.Flat;
            btnDisconnect.FlatAppearance.BorderSize = 0;
            btnDisconnect.Location = new Point(0, 148);
            btnDisconnect.Size = new Size(180, 28);
            btnDisconnect.Click += (s, e) => Disconnect();

            pnlConnected.Controls.AddRange(new Control[] { lblAccount, lblServer, lblLastSync, btnSync, btnOpen, btnDisconnect });
            Controls.Add(pnlConnected);
        }

        private void LoadConfig()
        {
            if (!File.Exists(configPath)) return;
            try
            {
                cfg = json.Deserialize<LocalConfig>(File.ReadAllText(configPath)) ?? new LocalConfig();
                deviceToken = DpapiStore.Unprotect(cfg.encryptedToken);
                if (!string.IsNullOrEmpty(cfg.serverUrl))
                {
                    txtDns.Text = cfg.serverUrl.Replace("https://", "").Replace("http://", "");
                }
            }
            catch { cfg = new LocalConfig(); }
        }

        private void SaveConfig()
        {
            Directory.CreateDirectory(configDir);
            cfg.encryptedToken = DpapiStore.Protect(deviceToken);
            File.WriteAllText(configPath, json.Serialize(cfg));
        }

        private void RefreshUi()
        {
            pnlConnected.Visible = IsConnected;
            pnlDisconnected.Visible = !IsConnected;
            if (IsConnected)
            {
                lblAccount.Text = (cfg.displayName ?? cfg.username ?? "Compte") + " (@" + (cfg.username ?? "") + ")";
                lblServer.Text = cfg.serverUrl ?? "";
            }
        }

        private string NormalizeServerUrl(string raw)
        {
            string s = (raw ?? "").Trim().TrimEnd('/');
            if (string.IsNullOrEmpty(s)) throw new Exception("Veuillez saisir un domaine.");
            Func<string, bool> isLocal = host =>
            {
                string l = host.ToLowerInvariant();
                return l == "localhost" || l == "127.0.0.1" || l.EndsWith(".local");
            };
            if (s.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || s.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                var uri = new Uri(s);
                if (uri.Scheme == "http" && !isLocal(uri.Host)) throw new Exception("HTTPS obligatoire pour les serveurs distants.");
                return s;
            }
            string hostPart = s.Split(':')[0];
            return (isLocal(hostPart) ? "http://" : "https://") + s;
        }

        private async Task StartLinkAsync()
        {
            if (isLinking) return;
            isLinking = true;
            btnConnect.Enabled = false;
            lblCode.Text = "";
            lblStatus.Text = "Découverte du serveur…";

            try
            {
                string baseUrl = NormalizeServerUrl(txtDns.Text);
                string discRaw = await http.GetStringAsync(baseUrl + "/.well-known/tokrank.json");
                var disc = json.Deserialize<Dictionary<string, object>>(discRaw);
                if (disc == null || Convert.ToString(disc["service"]) != "tokrank")
                    throw new Exception("Aucun serveur TokRank détecté sur ce domaine.");

                var payload = json.Serialize(new Dictionary<string, string>
                {
                    { "deviceName", Environment.MachineName },
                    { "os", "Windows" }
                });
                var resp = await http.PostAsync(
                    baseUrl + "/api/device/start",
                    new StringContent(payload, Encoding.UTF8, "application/json")
                );
                resp.EnsureSuccessStatusCode();
                var started = json.Deserialize<Dictionary<string, object>>(await resp.Content.ReadAsStringAsync());

                activeLinkId = Convert.ToString(started["linkId"]);
                activePollToken = Convert.ToString(started["pollToken"]);
                activeBaseUrl = baseUrl;
                string code = Convert.ToString(started["userCode"]);

                lblCode.Text = code;
                lblStatus.Text = "Confirmez dans votre navigateur…";
                Process.Start(new ProcessStartInfo(baseUrl + "/link?code=" + Uri.EscapeDataString(code)) { UseShellExecute = true });

                pollTimer = new Timer { Interval = 2000 };
                pollTimer.Tick += async (s, e) => await PollOnceAsync();
                pollTimer.Start();
            }
            catch (Exception ex)
            {
                lblStatus.Text = "Erreur : " + ex.Message;
                isLinking = false;
                btnConnect.Enabled = true;
            }
        }

        private async Task PollOnceAsync()
        {
            try
            {
                var payload = json.Serialize(new Dictionary<string, string>
                {
                    { "linkId", activeLinkId },
                    { "pollToken", activePollToken }
                });
                var resp = await http.PostAsync(
                    activeBaseUrl + "/api/device/poll",
                    new StringContent(payload, Encoding.UTF8, "application/json")
                );
                if (!resp.IsSuccessStatusCode) return;
                var polled = json.Deserialize<Dictionary<string, object>>(await resp.Content.ReadAsStringAsync());
                string st = Convert.ToString(polled["status"]);

                if (st == "approved" && polled.ContainsKey("deviceToken"))
                {
                    pollTimer.Stop();
                    isLinking = false;
                    btnConnect.Enabled = true;
                    deviceToken = Convert.ToString(polled["deviceToken"]);
                    cfg.serverUrl = activeBaseUrl;
                    cfg.deviceId = polled.ContainsKey("deviceId") ? Convert.ToString(polled["deviceId"]) : null;
                    var u = polled["user"] as Dictionary<string, object>;
                    if (u != null)
                    {
                        cfg.username = Convert.ToString(u["username"]);
                        cfg.displayName = Convert.ToString(u["displayName"]);
                    }
                    SaveConfig();
                    RefreshUi();
                    TriggerSync();
                }
                else if (st == "expired")
                {
                    pollTimer.Stop();
                    isLinking = false;
                    btnConnect.Enabled = true;
                    lblStatus.Text = "Code expiré. Réessayez.";
                }
            }
            catch { }
        }

        public void TriggerSync()
        {
            if (!IsConnected || isSyncing) return;
            isSyncing = true;
            btnSync.Enabled = false;
            lblLastSync.Text = "Synchronisation…";

            string cliPath = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "tokrank-cli", "dist", "cli", "index.js");
            string token = deviceToken;
            string url = cfg.serverUrl;

            Task.Run(() =>
            {
                try
                {
                    var psi = new ProcessStartInfo("node", "\"" + cliPath + "\" submit --offline")
                    {
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    psi.EnvironmentVariables["TOKRANK_API_TOKEN"] = token;
                    psi.EnvironmentVariables["TOKRANK_SERVER_URL"] = url;

                    using (var p = Process.Start(psi))
                    {
                        try { p.PriorityClass = ProcessPriorityClass.BelowNormal; } catch { }
                        string err = p.StandardError.ReadToEnd();
                        p.WaitForExit();
                        int exitCode = p.ExitCode;
                        BeginInvoke((Action)(() =>
                        {
                            isSyncing = false;
                            btnSync.Enabled = true;
                            lblLastSync.Text = exitCode == 0
                                ? "Synchronisé à " + DateTime.Now.ToString("HH:mm")
                                : "Erreur : " + (string.IsNullOrWhiteSpace(err) ? "Vérifiez Node.js 22+" : err.Trim());
                        }));
                    }
                }
                catch (Exception ex)
                {
                    BeginInvoke((Action)(() =>
                    {
                        isSyncing = false;
                        btnSync.Enabled = true;
                        lblLastSync.Text = "Node.js 22+ requis (" + ex.Message + ")";
                    }));
                }
            });
        }

        public void OpenDashboard()
        {
            if (!string.IsNullOrEmpty(cfg.serverUrl))
            {
                Process.Start(new ProcessStartInfo(cfg.serverUrl) { UseShellExecute = true });
            }
        }

        private void Disconnect()
        {
            deviceToken = null;
            cfg.username = null;
            cfg.displayName = null;
            cfg.deviceId = null;
            SaveConfig();
            lblCode.Text = "";
            lblStatus.Text = "";
            RefreshUi();
        }
    }
}
