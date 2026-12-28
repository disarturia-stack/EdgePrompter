using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Threading;
using Rectangle = System.Drawing.Rectangle;

namespace EpWpf
{
    public class EpApp
    {
        public const int TAB = 14;
        public const int HANDLE_LEN = 150;
        public const int SNAP = 20;
        public const int MIN_W = 280;
        public const int MIN_H = 180;
        public const int COLLAPSE_DELAY = 450;
        public const int COLLAPSE_DELAY_MIN = 100;
        public const int COLLAPSE_DELAY_MAX = 5000;
        public const int ANIM_MS = 170;
        public const int ANIM_MS_MAX = 1000;
        public const string DEFAULT_HANDLE_COLOR = "#2563eb";
        public static readonly string[] EDGES = new string[] { "left", "right", "top", "bottom" };
        public const string APP_VERSION = "1.2.0-wpf-proto";

        public readonly string BaseDir;
        public readonly string NotesDir;
        private readonly string ConfigPath;
        private readonly string TokenPath;
        private readonly string ApiInfoPath;
        private readonly Dispatcher _dispatcher;

        public readonly Dictionary<string, Note> Notes = new Dictionary<string, Note>();
        public int ApiPort = 0;
        public string ApiToken = "";
        public bool Quitting = false;

        private DispatcherTimer _trackTimer;
        private DispatcherTimer _watchTimer;
        private FileSystemWatcher _watcher;
        private System.Windows.Forms.NotifyIcon _tray;
        private System.Windows.Forms.ContextMenuStrip _trayMenu;
        private System.Windows.Forms.ToolStripMenuItem _apiMenuItem;
        private HwndSource _hotkeySource;
        private ApiServer _api;
        private int _newNoteCounter = 0;

        public EpApp(string baseDir, string notesDir, Dispatcher dispatcher)
        {
            BaseDir = baseDir;
            NotesDir = notesDir;
            _dispatcher = dispatcher;
            ConfigPath = Path.Combine(baseDir, "config.json");
            TokenPath = Path.Combine(baseDir, "api-token.txt");
            ApiInfoPath = Path.Combine(baseDir, "api-info.json");
        }

        // ------------------------------------------------------------------
        // lifecycle
        // ------------------------------------------------------------------
        public void Start()
        {
            Directory.CreateDirectory(BaseDir);
            Directory.CreateDirectory(NotesDir);
            LoadNotes();
            if (Notes.Count == 0) SeedWelcomeIfEmpty();
            foreach (Note n in new List<Note>(Notes.Values)) CreateWindow(n, true);
            StartTracking();
            StartWatcher();
            CreateTray();
            RegisterHotkeys();
            if (ReadConfig().ApiEnabled) StartApi();

            DispatcherTimer once = new DispatcherTimer();
            once.Interval = TimeSpan.FromMilliseconds(1500);
            once.Tick += delegate
            {
                once.Stop();
                Native.POINT cur = Native.Cursor();
                foreach (Note note in new List<Note>(Notes.Values))
                {
                    if (!string.IsNullOrEmpty(note.Edge) && note.AutoHide && !note.Pinned && note.Expanded)
                    {
                        if (!PointInRect(cur, Inflate(CollapsedBounds(note), 2))) Collapse(note);
                    }
                }
            };
            once.Start();
        }

        public void Quit()
        {
            if (Quitting) return;
            Quitting = true;
            foreach (Note note in Notes.Values)
            {
                if (note.Win != null && note.Win.Hwnd != IntPtr.Zero)
                {
                    if (string.IsNullOrEmpty(note.Edge))
                    {
                        RectI b = GetWindowBounds(note);
                        if (b.W > 0 && b.H > 0) { note.X = b.X; note.Y = b.Y; note.Width = b.W; note.Height = b.H; }
                    }
                    SaveNote(note);
                }
            }
            try { StopWatcher(); } catch { }
            try { StopApi(); } catch { }
            if (_hotkeySource != null)
            {
                try { Native.UnregisterHotKey(_hotkeySource.Handle, 1); Native.UnregisterHotKey(_hotkeySource.Handle, 2); } catch { }
                try { _hotkeySource.Dispose(); } catch { }
                _hotkeySource = null;
            }
            if (_tray != null)
            {
                try { _tray.Visible = false; _tray.Dispose(); } catch { }
                _tray = null;
            }
            foreach (Note note in new List<Note>(Notes.Values))
            {
                if (note.Win != null) note.Win.ForceClose();
            }
            Application.Current.Shutdown();
        }

        // ------------------------------------------------------------------
        // persistence
        // ------------------------------------------------------------------
        public string NotePath(string id)
        {
            return Path.Combine(NotesDir, id + ".md");
        }

        public void SaveNote(Note note)
        {
            if (note == null || string.IsNullOrEmpty(note.Id)) return;
            try
            {
                Directory.CreateDirectory(NotesDir);
                note.UpdatedAt = NowMs();
                string text = NoteFormat.Serialize(note);
                string target = NotePath(note.Id);
                string tmp = target + ".tmp";
                File.WriteAllText(tmp, text, new UTF8Encoding(false));
                if (File.Exists(target)) File.Delete(target);
                File.Move(tmp, target);
                note.SavedHash = NoteFormat.Sha1(text);
                note.FilePath = target;
            }
            catch (Exception ex)
            {
                note.SavedHash = null;
                Console.Error.WriteLine("[saveNote] " + ex.Message);
            }
        }

        private void LoadNotes()
        {
            Directory.CreateDirectory(NotesDir);
            string[] files;
            try { files = Directory.GetFiles(NotesDir); } catch { return; }

            foreach (string full in files)
            {
                string f = Path.GetFileName(full);
                if (!f.EndsWith(".md", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".tmp.md", StringComparison.OrdinalIgnoreCase)) continue;
                try
                {
                    string raw = File.ReadAllText(full, Encoding.UTF8);
                    string content;
                    Dictionary<string, object> meta = NoteFormat.Parse(raw, out content);
                    string baseName = f.Substring(0, f.Length - 3);
                    string metaId = meta != null ? Str(meta, "id") : null;
                    string id = NoteFormat.IsValidId(metaId) ? metaId : (NoteFormat.IsValidId(baseName) ? baseName : Guid.NewGuid().ToString());
                    if (Notes.ContainsKey(id)) continue;
                    string title = meta != null ? Str(meta, "title") : null;
                    if (string.IsNullOrWhiteSpace(title)) title = NoteFormat.DeriveTitle(content);
                    if (string.IsNullOrWhiteSpace(title)) title = baseName;
                    if (string.IsNullOrWhiteSpace(title)) title = "未命名便签";
                    Note note = new Note();
                    note.Id = id;
                    note.Title = title;
                    note.Content = content ?? "";
                    if (meta != null) ApplyMetaToNote(note, meta);
                    NormalizeNote(note);
                    if (meta == null || baseName != id)
                    {
                        Notes[id] = note;
                        SaveNote(note);
                        if (baseName != id) { try { File.Delete(full); } catch { } }
                    }
                    else
                    {
                        note.SavedHash = NoteFormat.Sha1(raw);
                        note.FilePath = full;
                        Notes[id] = note;
                    }
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine("[load markdown note] " + f + ": " + ex.Message);
                }
            }

            // legacy JSON notes -> migrate to Markdown
            foreach (string full in files)
            {
                string f = Path.GetFileName(full);
                if (!f.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) continue;
                try
                {
                    object parsed = MiniJson.Parse(File.ReadAllText(full, Encoding.UTF8));
                    Dictionary<string, object> raw = parsed as Dictionary<string, object>;
                    if (raw == null) continue;
                    string id = Str(raw, "id");
                    if (string.IsNullOrEmpty(id)) continue;
                    if (!Notes.ContainsKey(id))
                    {
                        Note note = new Note();
                        note.Id = id;
                        note.Title = Str(raw, "title") ?? "未命名便签";
                        note.Content = Str(raw, "content") ?? "";
                        ApplyMetaToNote(note, raw);
                        NormalizeNote(note);
                        Notes[id] = note;
                        SaveNote(note);
                    }
                    try { File.Delete(full); } catch { }
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine("[migrate json note] " + f + ": " + ex.Message);
                }
            }
        }

        private void ApplyMetaToNote(Note note, Dictionary<string, object> meta)
        {
            string s;
            if ((s = Str(meta, "title")) != null && s.Trim().Length > 0) note.Title = s.Trim();
            if (Has(meta, "edge")) { string e = Str(meta, "edge"); note.Edge = IsEdge(e) ? e : null; }
            if (Has(meta, "dockOffset")) note.DockOffset = Num(meta, "dockOffset", note.DockOffset);
            if (Has(meta, "width")) note.Width = Clamp(Num(meta, "width", note.Width), MIN_W, 2400);
            if (Has(meta, "height")) note.Height = Clamp(Num(meta, "height", note.Height), MIN_H, 2400);
            if (Has(meta, "x")) note.X = Num(meta, "x", note.X);
            if (Has(meta, "y")) note.Y = Num(meta, "y", note.Y);
            if (Has(meta, "autoHide")) note.AutoHide = Bool(meta, "autoHide", note.AutoHide);
            if (Has(meta, "pinned")) note.Pinned = Bool(meta, "pinned", note.Pinned);
            if (Has(meta, "opacity")) note.Opacity = Clamp(Num(meta, "opacity", note.Opacity), 0, 1);
            if ((s = Str(meta, "bgColor")) != null && NoteFormat.IsHexColor(s)) note.BgColor = s;
            if ((s = Str(meta, "textMode")) != null && (s == "auto" || s == "dark" || s == "light")) note.TextMode = s;
            if (Has(meta, "fontSize")) note.FontSize = Clamp(Num(meta, "fontSize", note.FontSize), 12, 40);
            if (Has(meta, "lineHeight")) note.LineHeight = Clamp(Num(meta, "lineHeight", note.LineHeight), 1.2, 2.6);
            if (Has(meta, "contentProtection")) note.ContentProtection = Bool(meta, "contentProtection", true);
            if (Has(meta, "allowLinks")) note.AllowLinks = Bool(meta, "allowLinks", false);
            if (Has(meta, "collapseDelay")) note.CollapseDelay = NormalizeCollapseDelay(meta["collapseDelay"]);
            if (Has(meta, "collapseAnimMs")) note.CollapseAnimMs = NormalizeAnimMs(meta["collapseAnimMs"]);
            if (Has(meta, "expandAnimMs")) note.ExpandAnimMs = NormalizeAnimMs(meta["expandAnimMs"]);
            if (Has(meta, "hideHandleTitle")) note.HideHandleTitle = Bool(meta, "hideHandleTitle", false);
            if ((s = Str(meta, "handleColor")) != null && NoteFormat.IsHexColor(s)) note.HandleColor = s;
            if (Has(meta, "hideToolbar")) note.HideToolbar = Bool(meta, "hideToolbar", false);
            if ((s = Str(meta, "mode")) != null) note.Mode = s == "edit" ? "edit" : "preview";
            if (Has(meta, "updatedAt")) note.UpdatedAt = (long)Num(meta, "updatedAt", 0);
        }

        private void NormalizeNote(Note note)
        {
            Rectangle wa = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
            note.Width = Clamp(note.Width, MIN_W, 2400);
            note.Height = Clamp(note.Height, MIN_H, 2400);
            note.X = Clamp(note.X, wa.X - 200, wa.X + wa.Width - 100);
            note.Y = Clamp(note.Y, wa.Y - 100, wa.Y + wa.Height - 80);
            if (!IsEdge(note.Edge)) note.Edge = null;
            note.Opacity = Clamp(note.Opacity, 0, 1);
            note.FontSize = Clamp(note.FontSize, 12, 40);
            note.LineHeight = Clamp(note.LineHeight, 1.2, 2.6);
            if (!NoteFormat.IsHexColor(note.BgColor)) note.BgColor = "#fffdf3";
            if (note.TextMode != "auto" && note.TextMode != "dark" && note.TextMode != "light") note.TextMode = "auto";
            if (!NoteFormat.IsHexColor(note.HandleColor)) note.HandleColor = DEFAULT_HANDLE_COLOR;
            if (note.Mode != "edit" && note.Mode != "preview") note.Mode = "preview";
        }

        // ------------------------------------------------------------------
        // file watcher / external updates
        // ------------------------------------------------------------------
        private void StartWatcher()
        {
            try
            {
                Directory.CreateDirectory(NotesDir);
                if (_watcher != null) return;
                _watchTimer = new DispatcherTimer();
                _watchTimer.Interval = TimeSpan.FromMilliseconds(250);
                _watchTimer.Tick += delegate
                {
                    _watchTimer.Stop();
                    try { ScanNotesDir(); } catch (Exception ex) { Console.Error.WriteLine("[watch scan] " + ex.Message); }
                };
                _watcher = new FileSystemWatcher(NotesDir, "*.md");
                _watcher.NotifyFilter = NotifyFilters.FileName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime;
                _watcher.IncludeSubdirectories = false;
                FileSystemEventHandler onChange = delegate { _dispatcher.BeginInvoke(new Action(delegate { if (_watchTimer != null) { _watchTimer.Stop(); _watchTimer.Start(); } })); };
                _watcher.Changed += onChange;
                _watcher.Created += onChange;
                _watcher.Deleted += onChange;
                _watcher.Renamed += delegate { _dispatcher.BeginInvoke(new Action(delegate { if (_watchTimer != null) { _watchTimer.Stop(); _watchTimer.Start(); } })); };
                _watcher.EnableRaisingEvents = true;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[watch start] " + ex.Message);
            }
        }

        private void StopWatcher()
        {
            if (_watchTimer != null) { try { _watchTimer.Stop(); } catch { } }
            if (_watcher != null) { try { _watcher.EnableRaisingEvents = false; _watcher.Dispose(); } catch { } _watcher = null; }
        }

        private void ScanNotesDir()
        {
            string[] files;
            try { files = Directory.GetFiles(NotesDir); } catch { return; }
            HashSet<string> seen = new HashSet<string>();
            foreach (string fullPath in files)
            {
                string f = Path.GetFileName(fullPath);
                if (!f.EndsWith(".md", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".tmp.md", StringComparison.OrdinalIgnoreCase)) continue;
                string raw;
                try { raw = File.ReadAllText(fullPath, Encoding.UTF8); } catch { continue; }
                string hash = NoteFormat.Sha1(raw);
                string content;
                Dictionary<string, object> meta = NoteFormat.Parse(raw, out content);
                string baseName = f.Substring(0, f.Length - 3);
                Note note = null;
                string metaId = meta != null ? Str(meta, "id") : null;
                if (meta != null && NoteFormat.IsValidId(metaId) && Notes.ContainsKey(metaId)) note = Notes[metaId];
                else if (NoteFormat.IsValidId(baseName) && Notes.ContainsKey(baseName)) note = Notes[baseName];

                if (note != null)
                {
                    seen.Add(note.Id);
                    if (note.SavedHash == hash) continue;
                    ApplyExternalFileUpdate(note, meta ?? new Dictionary<string, object>(), content, fullPath, f);
                }
                else
                {
                    string id = (meta != null && NoteFormat.IsValidId(metaId) && !Notes.ContainsKey(metaId)) ? metaId : Guid.NewGuid().ToString();
                    string title = meta != null ? Str(meta, "title") : null;
                    if (string.IsNullOrWhiteSpace(title)) title = NoteFormat.DeriveTitle(content);
                    if (string.IsNullOrWhiteSpace(title)) title = baseName;
                    if (string.IsNullOrWhiteSpace(title)) title = "未命名便签";
                    Note nn = new Note();
                    nn.Id = id;
                    nn.Title = title;
                    nn.Content = content ?? "";
                    if (meta != null) ApplyMetaToNote(nn, meta);
                    NormalizeNote(nn);
                    nn.SavedHash = null;
                    Notes[id] = nn;
                    SaveNote(nn);
                    if (Path.GetFileName(NotePath(id)) != f) { try { File.Delete(fullPath); } catch { } }
                    CreateWindow(nn, false);
                    UpdateTrayMenu();
                    if (Environment.GetEnvironmentVariable("EP_DEBUG") != null) Console.WriteLine("[watch] imported " + f + " -> " + id);
                }
            }

            foreach (Note note in new List<Note>(Notes.Values))
            {
                if (seen.Contains(note.Id)) continue;
                if (!File.Exists(NotePath(note.Id)))
                {
                    Notes.Remove(note.Id);
                    ClearLeave(note);
                    if (note.Win != null) note.Win.ForceClose();
                    UpdateTrayMenu();
                    if (Environment.GetEnvironmentVariable("EP_DEBUG") != null) Console.WriteLine("[watch] removed " + note.Id);
                }
            }
        }

        private void ApplyExternalFileUpdate(Note note, Dictionary<string, object> meta, string content, string fullPath, string filename)
        {
            string prevEdge = note.Edge;
            double prevDock = note.DockOffset, prevW = note.Width, prevH = note.Height, prevX = note.X, prevY = note.Y;
            string prevContent = note.Content, prevTitle = note.Title, prevMode = note.Mode;

            ApplyMetaToNote(note, meta);
            if (content != null) note.Content = content;
            NormalizeNote(note);
            note.SavedHash = null;
            if (Path.GetFileName(NotePath(note.Id)) != filename) { try { File.Delete(fullPath); } catch { } }
            SaveNote(note);

            if (note.Win != null && note.Win.Hwnd != IntPtr.Zero)
            {
                Native.SetWindowDisplayAffinity(note.Win.Hwnd, note.ContentProtection ? Native.WDA_EXCLUDEFROMCAPTURE : Native.WDA_NONE);
                bool geomChanged = prevEdge != note.Edge || prevDock != note.DockOffset || prevW != note.Width || prevH != note.Height || prevX != note.X || prevY != note.Y;
                if (geomChanged)
                {
                    if (!string.IsNullOrEmpty(note.Edge))
                    {
                        note.Expanded = true;
                        SetIgnore(note, false);
                    }
                    ApplyGeometry(note);
                }
                if (note.Pinned) Expand(note);
                if (prevMode != note.Mode || prevContent != note.Content) note.Win.RefreshMode();
                note.Win.ApplyVisual();
                if (prevTitle != note.Title) note.Win.Title = note.Title;
            }
        }

        // ------------------------------------------------------------------
        // geometry
        // ------------------------------------------------------------------
        public static Rectangle WorkAreaFor(RectI b)
        {
            System.Drawing.Point pt = new System.Drawing.Point(b.X + b.W / 2, b.Y + b.H / 2);
            return System.Windows.Forms.Screen.FromPoint(pt).WorkingArea;
        }

        public RectI ExpandedBounds(Note note)
        {
            RectI b = new RectI((int)Math.Round(note.X), (int)Math.Round(note.Y), (int)Math.Round(note.Width), (int)Math.Round(note.Height));
            if (string.IsNullOrEmpty(note.Edge)) return b;
            Rectangle wa = WorkAreaFor(b);
            int w = Math.Min((int)Math.Round(note.Width), wa.Width);
            int h = Math.Min((int)Math.Round(note.Height), wa.Height);
            int off = (int)Math.Round(note.DockOffset);
            if (note.Edge == "left") return new RectI(wa.X, ClampInt(off, wa.Y, wa.Y + wa.Height - h), w, h);
            if (note.Edge == "right") return new RectI(wa.X + wa.Width - w, ClampInt(off, wa.Y, wa.Y + wa.Height - h), w, h);
            if (note.Edge == "top") return new RectI(ClampInt(off, wa.X, wa.X + wa.Width - w), wa.Y, w, h);
            return new RectI(ClampInt(off, wa.X, wa.X + wa.Width - w), wa.Y + wa.Height - h, w, h);
        }

        public RectI CollapsedBounds(Note note)
        {
            RectI eb = ExpandedBounds(note);
            Rectangle wa = WorkAreaFor(eb);
            if (note.Edge == "left") return new RectI(wa.X, eb.Y, TAB, Math.Min(HANDLE_LEN, eb.H));
            if (note.Edge == "right") return new RectI(wa.X + wa.Width - TAB, eb.Y, TAB, Math.Min(HANDLE_LEN, eb.H));
            if (note.Edge == "top") return new RectI(eb.X, wa.Y, Math.Min(HANDLE_LEN, eb.W), TAB);
            return new RectI(eb.X, wa.Y + wa.Height - TAB, Math.Min(HANDLE_LEN, eb.W), TAB);
        }

        private static RectI Inflate(RectI r, int d)
        {
            return new RectI(r.X - d, r.Y - d, r.W + d * 2, r.H + d * 2);
        }

        public static bool PointInRect(Native.POINT p, RectI r)
        {
            return p.X >= r.X && p.X <= r.Right && p.Y >= r.Y && p.Y <= r.Bottom;
        }

        public RectI GetWindowBounds(Note note)
        {
            if (note.Win != null && note.Win.Hwnd != IntPtr.Zero)
            {
                Native.RECT r;
                if (Native.GetWindowRect(note.Win.Hwnd, out r))
                    return new RectI(r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top);
            }
            return new RectI((int)Math.Round(note.X), (int)Math.Round(note.Y), (int)Math.Round(note.Width), (int)Math.Round(note.Height));
        }

        public void SetBounds(Note note, RectI r)
        {
            if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) return;
            Native.SetWindowPos(note.Win.Hwnd, IntPtr.Zero, r.X, r.Y, Math.Max(1, r.W), Math.Max(1, r.H), Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }

        public void ApplyGeometry(Note note)
        {
            if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) return;
            RectI b;
            bool collapsed;
            if (string.IsNullOrEmpty(note.Edge))
            {
                b = new RectI((int)Math.Round(note.X), (int)Math.Round(note.Y), (int)Math.Round(note.Width), (int)Math.Round(note.Height));
                collapsed = false;
            }
            else if (note.Expanded || note.Pinned || !note.AutoHide)
            {
                b = ExpandedBounds(note);
                collapsed = false;
            }
            else
            {
                b = CollapsedBounds(note);
                collapsed = true;
            }
            if (string.IsNullOrEmpty(note.Edge))
            {
                note.Width = Math.Max(MIN_W, b.W);
                note.Height = Math.Max(MIN_H, b.H);
            }
            note.X = b.X;
            note.Y = b.Y;
            SetBounds(note, b);
            note.Win.SetCollapsedVisual(collapsed);
            SetIgnore(note, collapsed);
            if (note.ContentProtection) Native.SetWindowDisplayAffinity(note.Win.Hwnd, Native.WDA_EXCLUDEFROMCAPTURE);
            else Native.SetWindowDisplayAffinity(note.Win.Hwnd, Native.WDA_NONE);
        }

        public void SetIgnore(Note note, bool ignore)
        {
            if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) return;
            int ex = Native.GetWindowLong(note.Win.Hwnd, Native.GWL_EXSTYLE);
            int next = ignore ? (ex | Native.WS_EX_TRANSPARENT) : (ex & ~Native.WS_EX_TRANSPARENT);
            if (next != ex) Native.SetWindowLong(note.Win.Hwnd, Native.GWL_EXSTYLE, next);
        }

        public void CancelAnim(Note note)
        {
            if (note.AnimTimer != null)
            {
                try { note.AnimTimer.Stop(); } catch { }
                note.AnimTimer = null;
            }
        }

        public void AnimateBounds(Note note, RectI target, int ms, Action onDone)
        {
            CancelAnim(note);
            if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) { if (onDone != null) onDone(); return; }
            if (ms <= 0)
            {
                SetBounds(note, target);
                if (onDone != null) onDone();
                return;
            }
            RectI from = GetWindowBounds(note);
            Stopwatch sw = Stopwatch.StartNew();
            DispatcherTimer timer = new DispatcherTimer();
            timer.Interval = TimeSpan.FromMilliseconds(12);
            note.AnimTimer = timer;
            timer.Tick += delegate
            {
                if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) { CancelAnim(note); return; }
                double t = Math.Min(1.0, sw.Elapsed.TotalMilliseconds / ms);
                double e = 1 - Math.Pow(1 - t, 3);
                RectI cur = new RectI(
                    (int)Math.Round(from.X + (target.X - from.X) * e),
                    (int)Math.Round(from.Y + (target.Y - from.Y) * e),
                    Math.Max(1, (int)Math.Round(from.W + (target.W - from.W) * e)),
                    Math.Max(1, (int)Math.Round(from.H + (target.H - from.H) * e)));
                SetBounds(note, cur);
                if (t >= 1)
                {
                    timer.Stop();
                    if (note.AnimTimer == timer) note.AnimTimer = null;
                    if (onDone != null) onDone();
                }
            };
            timer.Start();
        }

        // ------------------------------------------------------------------
        // expand / collapse / drag / resize
        // ------------------------------------------------------------------
        public bool ShouldCollapse(Note note)
        {
            return !string.IsNullOrEmpty(note.Edge) && note.AutoHide && !note.Pinned;
        }

        public void ClearLeave(Note note)
        {
            if (note.LeaveTimer != null)
            {
                try { note.LeaveTimer.Stop(); } catch { }
                note.LeaveTimer = null;
            }
        }

        public void Expand(Note note)
        {
            if (note == null || string.IsNullOrEmpty(note.Edge) || note.Win == null || note.Win.Hwnd == IntPtr.Zero) return;
            if (note.Expanded) return;
            note.Expanded = true;
            note.Collapsing = false;
            ClearLeave(note);
            SetIgnore(note, false);
            note.Win.SetCollapsedVisual(false);
            AnimateBounds(note, ExpandedBounds(note), note.ExpandAnimMs, null);
        }

        public void Collapse(Note note)
        {
            if (note == null || string.IsNullOrEmpty(note.Edge) || note.Win == null || note.Win.Hwnd == IntPtr.Zero) return;
            if (!note.Expanded) return;
            if (note.Dragging || note.Resizing || note.Editing || note.UiLock || note.Pinned) return;
            note.Expanded = false;
            note.Collapsing = true;
            note.Editing = false;
            ClearLeave(note);
            AnimateBounds(note, CollapsedBounds(note), note.CollapseAnimMs, delegate
            {
                if (!note.Collapsing || note.Expanded) return;
                note.Collapsing = false;
                SetIgnore(note, true);
                if (note.Win != null) note.Win.SetCollapsedVisual(true);
            });
        }

        public void CollapseFromUi(Note note)
        {
            if (note == null || note.Win == null) return;
            if (string.IsNullOrEmpty(note.Edge))
            {
                RectI b = GetWindowBounds(note);
                Rectangle wa = WorkAreaFor(b);
                double dl = Math.Abs(b.X - wa.X);
                double dr = Math.Abs(wa.X + wa.Width - b.Right);
                double dt = Math.Abs(b.Y - wa.Y);
                double db = Math.Abs(wa.Y + wa.Height - b.Bottom);
                string edge = "left";
                double best = dl;
                if (dr < best) { best = dr; edge = "right"; }
                if (dt < best) { best = dt; edge = "top"; }
                if (db < best) { edge = "bottom"; }
                note.Edge = edge;
                note.DockOffset = (edge == "left" || edge == "right") ? b.Y : b.X;
                note.AutoHide = true;
                note.Pinned = false;
                note.Expanded = true;
                RectI eb = ExpandedBounds(note);
                note.DockOffset = (edge == "left" || edge == "right") ? eb.Y : eb.X;
            }
            ClearLeave(note);
            note.Editing = false;
            note.Expanded = true;
            note.Pinned = false;
            note.AutoHide = true;
            Collapse(note);
            SaveNote(note);
        }

        public void StartDrag(Note note)
        {
            if (note == null || note.Win == null || note.Win.Hwnd == IntPtr.Zero || note.Collapsing) return;
            note.Dragging = true;
            note.Resizing = false;
            ClearLeave(note);
            note.Expanded = true;
            note.Collapsing = false;
            SetIgnore(note, false);
            RectI b = GetWindowBounds(note);
            note.DragStartBounds = b;
            note.DragCurrentBounds = b;
            Native.POINT c = Native.Cursor();
            note.DragStartCx = c.X;
            note.DragStartCy = c.Y;
            note.LastCx = c.X;
            note.LastCy = c.Y;
        }

        public void FinishDrag(Note note)
        {
            note.Dragging = false;
            RectI bounds = note.DragCurrentBounds;
            if (bounds.W <= 0 || bounds.H <= 0) return;
            int cx = note.LastCx, cy = note.LastCy;
            Rectangle wa = WorkAreaFor(bounds);
            double[] dW = new double[] { bounds.X - wa.X, wa.X + wa.Width - bounds.Right, bounds.Y - wa.Y, wa.Y + wa.Height - bounds.Bottom };
            double[] dC = new double[] { cx - wa.X, wa.X + wa.Width - cx, cy - wa.Y, wa.Y + wa.Height - cy };
            double bestDist = double.PositiveInfinity;
            string bestEdge = null;
            for (int k = 0; k < 4; k++)
            {
                bool wNear = dW[k] >= -SNAP * 2 && dW[k] <= SNAP;
                bool cNear = dC[k] >= -SNAP * 2 && dC[k] <= SNAP;
                if (wNear || cNear)
                {
                    double sw = wNear ? Math.Max(0, dW[k]) : double.PositiveInfinity;
                    double sc = cNear ? Math.Max(0, dC[k]) : double.PositiveInfinity;
                    double score = Math.Min(sw, sc);
                    if (score < bestDist) { bestDist = score; bestEdge = EDGES[k]; }
                }
            }
            if (bestEdge != null)
            {
                note.Edge = bestEdge;
                note.DockOffset = (bestEdge == "left" || bestEdge == "right") ? bounds.Y : bounds.X;
                note.AutoHide = true;
                note.Pinned = false;
                note.Expanded = true;
                note.Width = Math.Min(bounds.W, wa.Width);
                note.Height = Math.Min(bounds.H, wa.Height);
                RectI eb = ExpandedBounds(note);
                note.DockOffset = (bestEdge == "left" || bestEdge == "right") ? eb.Y : eb.X;
                note.Width = eb.W;
                note.Height = eb.H;
                SetIgnore(note, false);
                AnimateBounds(note, eb, ANIM_MS, null);
            }
            else
            {
                note.Edge = null;
                note.Expanded = true;
                int nx = ClampInt(bounds.X, wa.X - bounds.W + 80, wa.X + wa.Width - 80);
                int ny = ClampInt(bounds.Y, wa.Y, wa.Y + wa.Height - 40);
                note.X = nx;
                note.Y = ny;
                note.Width = bounds.W;
                note.Height = bounds.H;
                SetBounds(note, new RectI(nx, ny, bounds.W, bounds.H));
                SetIgnore(note, false);
            }
            SaveNote(note);
        }

        public void StartResize(Note note, string dir)
        {
            if (note == null || note.Win == null || note.Win.Hwnd == IntPtr.Zero || note.Collapsing) return;
            note.Resizing = true;
            note.ResizeDir = dir;
            ClearLeave(note);
            RectI b = GetWindowBounds(note);
            note.ResizeStartBounds = b;
            note.ResizeCurrentBounds = b;
            Native.POINT c = Native.Cursor();
            note.ResizeStartCx = c.X;
            note.ResizeStartCy = c.Y;
        }

        public void FinishResize(Note note)
        {
            note.Resizing = false;
            RectI b = note.ResizeCurrentBounds;
            if (b.W <= 0 || b.H <= 0) return;
            if (!string.IsNullOrEmpty(note.Edge))
            {
                note.Width = b.W;
                note.Height = b.H;
                note.DockOffset = (note.Edge == "left" || note.Edge == "right") ? b.Y : b.X;
                RectI eb = ExpandedBounds(note);
                note.DockOffset = (note.Edge == "left" || note.Edge == "right") ? eb.Y : eb.X;
                SetBounds(note, eb);
            }
            else
            {
                note.X = b.X;
                note.Y = b.Y;
                note.Width = b.W;
                note.Height = b.H;
                SetBounds(note, b);
            }
            SaveNote(note);
        }

        // ------------------------------------------------------------------
        // tracking timer (drag / resize / hover)
        // ------------------------------------------------------------------
        private void StartTracking()
        {
            _trackTimer = new DispatcherTimer();
            _trackTimer.Interval = TimeSpan.FromMilliseconds(16);
            _trackTimer.Tick += OnTrack;
            _trackTimer.Start();
        }

        private void OnTrack(object sender, EventArgs e)
        {
            Native.POINT cur = Native.Cursor();
            bool leftDown = Native.LeftButtonDown();
            List<Note> snapshot = new List<Note>(Notes.Values);

            // resizing
            foreach (Note note in snapshot)
            {
                if (!note.Resizing || note.Win == null) continue;
                int dx = cur.X - note.ResizeStartCx;
                int dy = cur.Y - note.ResizeStartCy;
                RectI sb = note.ResizeStartBounds;
                int x = sb.X, y = sb.Y, w = sb.W, h = sb.H;
                string dir = note.ResizeDir ?? "";
                if (dir.IndexOf('e') >= 0) w = sb.W + dx;
                if (dir.IndexOf('s') >= 0) h = sb.H + dy;
                if (dir.IndexOf('w') >= 0) { w = sb.W - dx; x = sb.X + dx; }
                if (dir.IndexOf('n') >= 0) { h = sb.H - dy; y = sb.Y + dy; }
                if (w < MIN_W) { if (dir.IndexOf('w') >= 0) x = sb.X + sb.W - MIN_W; w = MIN_W; }
                if (h < MIN_H) { if (dir.IndexOf('n') >= 0) y = sb.Y + sb.H - MIN_H; h = MIN_H; }
                Rectangle wa = WorkAreaFor(new RectI(x + w / 2, y + h / 2, 1, 1));
                w = Math.Min(w, wa.Width);
                h = Math.Min(h, wa.Height);
                RectI nb = new RectI(x, y, w, h);
                note.ResizeCurrentBounds = nb;
                SetBounds(note, nb);
            }

            // dragging
            foreach (Note note in snapshot)
            {
                if (!note.Dragging || note.Win == null) continue;
                int dx = cur.X - note.DragStartCx;
                int dy = cur.Y - note.DragStartCy;
                RectI nb = new RectI(note.DragStartBounds.X + dx, note.DragStartBounds.Y + dy, note.DragStartBounds.W, note.DragStartBounds.H);
                note.DragCurrentBounds = nb;
                note.LastCx = cur.X;
                note.LastCy = cur.Y;
                SetBounds(note, nb);
            }

            if (!leftDown)
            {
                foreach (Note note in snapshot)
                {
                    if (note.Dragging) FinishDrag(note);
                    if (note.Resizing) FinishResize(note);
                }
            }

            // hover logic
            foreach (Note note in snapshot)
            {
                if (note.Win == null || note.Win.Hwnd == IntPtr.Zero) continue;
                if (note.Dragging || note.Resizing) continue;
                if (string.IsNullOrEmpty(note.Edge)) continue;

                if (!note.Expanded)
                {
                    if (!note.AutoHide || note.Pinned) { Expand(note); continue; }
                    if (PointInRect(cur, Inflate(CollapsedBounds(note), 2))) Expand(note);
                    continue;
                }

                if (!ShouldCollapse(note)) { ClearLeave(note); continue; }
                if (note.Editing || note.UiLock || (note.FocusHoldUntil > 0 && NowMs() < note.FocusHoldUntil)) { ClearLeave(note); continue; }

                RectI eb = Inflate(ExpandedBounds(note), 2);
                bool inside = PointInRect(cur, eb);
                if (inside)
                {
                    ClearLeave(note);
                }
                else if (note.LeaveTimer == null)
                {
                    Note captured = note;
                    DispatcherTimer t = new DispatcherTimer();
                    t.Interval = TimeSpan.FromMilliseconds(Math.Max(0, note.CollapseDelay));
                    t.Tick += delegate
                    {
                        t.Stop();
                        if (captured.LeaveTimer == t) captured.LeaveTimer = null;
                        if (!captured.Expanded || captured.Editing || captured.UiLock || captured.Dragging || captured.Resizing || captured.Pinned) return;
                        Native.POINT p = Native.Cursor();
                        RectI b = Inflate(ExpandedBounds(captured), 2);
                        if (!PointInRect(p, b)) Collapse(captured);
                    };
                    note.LeaveTimer = t;
                    t.Start();
                }
            }
        }

        // ------------------------------------------------------------------
        // note CRUD
        // ------------------------------------------------------------------
        private void CreateWindow(Note note, bool initial)
        {
            if (initial)
            {
                bool startCollapsed = !string.IsNullOrEmpty(note.Edge) && note.AutoHide && !note.Pinned;
                note.Expanded = !startCollapsed;
            }
            NoteWindow w = new NoteWindow(this, note);
            note.Win = w;
            w.Show();
        }

        public Note CreateNote()
        {
            return CreateNoteInternal("新便签", "", "edit", 460, 440);
        }

        public Note CreateNoteInternal(string title, string content, string mode, double width, double height)
        {
            Rectangle wa = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
            int count = _newNoteCounter++;
            int w = (int)Math.Round(width);
            int h = (int)Math.Round(height);
            int x = wa.X + (wa.Width - w) / 2 + ((count % 5) - 2) * 28;
            int y = wa.Y + (wa.Height - h) / 2 + ((count % 5) - 2) * 24;
            Note note = new Note();
            note.Id = Guid.NewGuid().ToString();
            note.Title = string.IsNullOrWhiteSpace(title) ? "新便签" : title;
            note.Content = content ?? "";
            note.X = x;
            note.Y = y;
            note.Width = width;
            note.Height = height;
            note.Edge = null;
            note.AutoHide = true;
            note.Pinned = false;
            note.Opacity = 0.9;
            note.BgColor = "#fffdf3";
            note.FontSize = 18;
            note.LineHeight = 1.75;
            note.ContentProtection = true;
            note.Mode = mode == "edit" ? "edit" : "preview";
            NormalizeNote(note);
            Notes[note.Id] = note;
            SaveNote(note);
            CreateWindow(note, false);
            return note;
        }

        private void SeedWelcomeIfEmpty()
        {
            if (Notes.Count > 0) return;
            string content =
                "# 视频会议提词便签\n\n" +
                "这张欢迎便签来自 **C# WPF 原生原型**：同一份 Markdown 数据格式、同一个本地 AI 接口，但不再依赖 Electron / Chromium。\n\n" +
                "## 使用提示\n\n" +
                "- **贴边收纳**：按住顶部栏拖动便签，靠近屏幕任意边缘松手即可吸附。\n" +
                "- **自动隐藏**：贴边后默认只留一条 14px 触发条，鼠标移入滑出、移开自动收回。\n" +
                "- **调整大小**：拖动便签四周 / 四角；尺寸和位置会自动记住。\n" +
                "- **透明度与字号**：点击工具栏 🎨 打开外观面板。\n" +
                "- **Markdown**：双击预览区域或点击「✎ 编辑」进入编辑，Ctrl+E 切换。\n" +
                "- **防共享捕获**：默认开启（SetWindowDisplayAffinity / WDA_EXCLUDEFROMCAPTURE）。\n" +
                "- **AI 接口**：`ep` CLI 直接兼容（api-info.json + Token 鉴权）。\n\n" +
                "> 卡词时看一眼：先给结论，再讲三点理由，最后给出下一步行动。\n\n" +
                "1. 今天的目标是……\n" +
                "2. 关键数据：转化率 **提升 18%**，留存率 `41.2%`\n" +
                "3. 下一步计划\n\n" +
                "| 阶段 | 时间 | 负责人 |\n" +
                "| --- | --- | --- |\n" +
                "| 调研 | 第 1 周 | 产品 |\n" +
                "| 开发 | 第 2-3 周 | 研发 |\n\n" +
                "- [ ] 会前检查麦克风\n" +
                "- [x] 打开提词便签\n" +
                "- [ ] 确认共享的是单个窗口\n\n" +
                "示例链接：[example.com](https://example.com)（默认禁止点击）\n\n" +
                "```js\nconsole.log('祝你演讲顺利！');\n```\n";
            Rectangle wa = System.Windows.Forms.Screen.PrimaryScreen.WorkingArea;
            Note note = new Note();
            note.Id = Guid.NewGuid().ToString();
            note.Title = "视频会议提词便签";
            note.Content = content;
            note.X = wa.X + (wa.Width - 460) / 2;
            note.Y = wa.Y + (wa.Height - 480) / 2;
            note.Width = 460;
            note.Height = 480;
            note.Edge = "right";
            note.DockOffset = wa.Y + 110;
            note.AutoHide = false;
            note.Pinned = true;
            note.Opacity = 0.92;
            note.BgColor = "#fffdf3";
            note.FontSize = 18;
            note.LineHeight = 1.75;
            note.ContentProtection = true;
            note.Mode = "preview";
            NormalizeNote(note);
            Notes[note.Id] = note;
            SaveNote(note);
        }

        public bool DockNote(Note note, string edge)
        {
            if (note == null || note.Win == null || note.Win.Hwnd == IntPtr.Zero) return false;
            if (!IsEdge(edge)) return false;
            RectI b = !string.IsNullOrEmpty(note.Edge) ? ExpandedBounds(note) : GetWindowBounds(note);
            Rectangle wa = WorkAreaFor(b);
            note.Width = Math.Min(note.Width, wa.Width);
            note.Height = Math.Min(note.Height, wa.Height);
            note.Edge = edge;
            note.DockOffset = (edge == "left" || edge == "right") ? b.Y : b.X;
            RectI eb = ExpandedBounds(note);
            note.DockOffset = (edge == "left" || edge == "right") ? eb.Y : eb.X;
            note.AutoHide = true;
            note.Pinned = false;
            note.FocusHoldUntil = 0;
            note.Expanded = true;
            note.Collapsing = false;
            SetIgnore(note, false);
            note.Win.SetCollapsedVisual(false);
            AnimateBounds(note, ExpandedBounds(note), ANIM_MS, null);
            SaveNote(note);
            return true;
        }

        public void RemoveNote(Note note)
        {
            if (note == null) return;
            Notes.Remove(note.Id);
            ClearLeave(note);
            CancelAnim(note);
            try { if (File.Exists(NotePath(note.Id))) File.Delete(NotePath(note.Id)); } catch { }
            try { string legacy = Path.Combine(NotesDir, note.Id + ".json"); if (File.Exists(legacy)) File.Delete(legacy); } catch { }
            if (note.Win != null) note.Win.ForceClose();
            UpdateTrayMenu();
        }

        public void ShowAllNotes()
        {
            foreach (Note note in Notes.Values)
            {
                if (note.Win == null) continue;
                if (!string.IsNullOrEmpty(note.Edge))
                {
                    note.Pinned = false;
                    Expand(note);
                }
                else if (!note.Win.IsVisible) note.Win.Show();
            }
            UpdateTrayMenu();
        }

        public void CollapseAllNotes()
        {
            foreach (Note note in Notes.Values)
            {
                if (note.Win == null) continue;
                if (!string.IsNullOrEmpty(note.Edge)) Collapse(note);
                else note.Win.Hide();
            }
            UpdateTrayMenu();
        }

        public void OpenDataDir()
        {
            try { Process.Start("explorer.exe", NotesDir); } catch { }
        }

        public void OpenExternal(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            string u = url.Trim();
            if (Regex.IsMatch(u, "^(https?://|mailto:)", RegexOptions.IgnoreCase))
            {
                try { Process.Start(u); } catch { }
            }
        }

        // ------------------------------------------------------------------
        // tray & hotkeys
        // ------------------------------------------------------------------
        private System.Drawing.Icon MakeTrayIcon()
        {
            using (System.Drawing.Bitmap bmp = new System.Drawing.Bitmap(32, 32))
            using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(bmp))
            {
                g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
                g.Clear(System.Drawing.Color.Transparent);
                using (System.Drawing.SolidBrush bg = new System.Drawing.SolidBrush(System.Drawing.Color.FromArgb(0x25, 0x63, 0xeb)))
                    g.FillEllipse(bg, 1, 1, 30, 30);
                using (System.Drawing.Pen pen = new System.Drawing.Pen(System.Drawing.Color.White, 3))
                {
                    g.DrawLine(pen, 10, 11, 22, 11);
                    g.DrawLine(pen, 10, 16, 22, 16);
                    g.DrawLine(pen, 10, 21, 18, 21);
                }
                IntPtr hIcon = bmp.GetHicon();
                return (System.Drawing.Icon)System.Drawing.Icon.FromHandle(hIcon).Clone();
            }
        }

        private void CreateTray()
        {
            _tray = new System.Windows.Forms.NotifyIcon();
            _tray.Icon = MakeTrayIcon();
            _tray.Text = "EdgePrompter 提词便签 (WPF)";
            _trayMenu = new System.Windows.Forms.ContextMenuStrip();
            _trayMenu.Items.Add("新建便签", null, delegate { CreateNote(); });
            _trayMenu.Items.Add("展开全部便签", null, delegate { ShowAllNotes(); });
            _trayMenu.Items.Add("收起全部便签", null, delegate { CollapseAllNotes(); });
            _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            _apiMenuItem = new System.Windows.Forms.ToolStripMenuItem();
            _apiMenuItem.Click += delegate
            {
                Config cfg = ReadConfig();
                cfg.ApiEnabled = !(cfg.ApiEnabled && _api != null);
                WriteConfig(cfg);
                if (cfg.ApiEnabled) StartApi(); else StopApi();
                UpdateTrayMenu();
            };
            _trayMenu.Items.Add(_apiMenuItem);
            _trayMenu.Items.Add("打开数据文件夹", null, delegate { OpenDataDir(); });
            _trayMenu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            _trayMenu.Items.Add("退出", null, delegate { Quit(); });
            _tray.ContextMenuStrip = _trayMenu;
            _tray.DoubleClick += delegate { CreateNote(); };
            _tray.Visible = true;
            UpdateTrayMenu();
        }

        private void UpdateTrayMenu()
        {
            if (_tray == null || _apiMenuItem == null) return;
            bool running = _api != null;
            _apiMenuItem.Text = running ? ("关闭本地 AI 接口 (127.0.0.1:" + ApiPort + ")") : "开启本地 AI 接口 (127.0.0.1)";
        }

        private IntPtr HotkeyHook(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
        {
            if (msg == Native.WM_HOTKEY)
            {
                int id = wParam.ToInt32();
                if (id == 1) { CreateNote(); handled = true; }
                else if (id == 2)
                {
                    bool anyOpen = false;
                    foreach (Note n in Notes.Values)
                    {
                        if (n.Win != null && n.Win.IsVisible && (string.IsNullOrEmpty(n.Edge) || n.Expanded)) { anyOpen = true; break; }
                    }
                    if (anyOpen) CollapseAllNotes(); else ShowAllNotes();
                    handled = true;
                }
            }
            return IntPtr.Zero;
        }

        private void RegisterHotkeys()
        {
            try
            {
                HwndSourceParameters p = new HwndSourceParameters("EpWpfHotkeys");
                p.Width = 0;
                p.Height = 0;
                p.WindowStyle = 0;
                p.ExtendedWindowStyle = 0;
                p.ParentWindow = new IntPtr(-3); // HWND_MESSAGE
                _hotkeySource = new HwndSource(p);
                _hotkeySource.AddHook(HotkeyHook);
                Native.RegisterHotKey(_hotkeySource.Handle, 1, Native.MOD_CONTROL | Native.MOD_ALT | Native.MOD_NOREPEAT, 0x4E); // Ctrl+Alt+N
                Native.RegisterHotKey(_hotkeySource.Handle, 2, Native.MOD_CONTROL | Native.MOD_ALT | Native.MOD_NOREPEAT, 0x48); // Ctrl+Alt+H
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[hotkeys] " + ex.Message);
            }
        }

        // ------------------------------------------------------------------
        // config / token / API info
        // ------------------------------------------------------------------
        private class Config
        {
            public bool ApiEnabled = true;
            public int ApiPort = 17890;
        }

        private Config ReadConfig()
        {
            Config cfg = new Config();
            try
            {
                object parsed = MiniJson.Parse(File.ReadAllText(ConfigPath, Encoding.UTF8));
                Dictionary<string, object> d = parsed as Dictionary<string, object>;
                if (d != null)
                {
                    if (Has(d, "apiEnabled")) cfg.ApiEnabled = Bool(d, "apiEnabled", true);
                    if (Has(d, "apiPort"))
                    {
                        double p = Num(d, "apiPort", 17890);
                        if (p >= 1024 && p <= 65535) cfg.ApiPort = (int)p;
                    }
                }
            }
            catch { }
            return cfg;
        }

        private void WriteConfig(Config cfg)
        {
            try
            {
                Directory.CreateDirectory(BaseDir);
                File.WriteAllText(ConfigPath, "{\n  \"apiEnabled\": " + MiniJson.Bool(cfg.ApiEnabled) + ",\n  \"apiPort\": " + cfg.ApiPort + "\n}", new UTF8Encoding(false));
            }
            catch { }
        }

        private string EnsureToken()
        {
            try
            {
                if (File.Exists(TokenPath))
                {
                    string t = File.ReadAllText(TokenPath, Encoding.UTF8).Trim();
                    if (t.Length >= 16) return t;
                }
            }
            catch { }
            byte[] bytes = new byte[24];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) rng.GetBytes(bytes);
            StringBuilder sb = new StringBuilder();
            foreach (byte b in bytes) sb.Append(b.ToString("x2"));
            string token = sb.ToString();
            try { Directory.CreateDirectory(BaseDir); File.WriteAllText(TokenPath, token, new UTF8Encoding(false)); } catch { }
            return token;
        }

        private void WriteApiInfo()
        {
            try
            {
                string json = "{\n  \"app\": \"EdgePrompter\",\n  \"port\": " + ApiPort + ",\n  \"token\": " + MiniJson.Str(ApiToken) + ",\n  \"pid\": " + Process.GetCurrentProcess().Id + ",\n  \"dataDir\": " + MiniJson.Str(NotesDir) + ",\n  \"startedAt\": " + NowMs() + "\n}\n";
                File.WriteAllText(ApiInfoPath, json, new UTF8Encoding(false));
            }
            catch { }
        }

        private void RemoveApiInfo()
        {
            try { if (File.Exists(ApiInfoPath)) File.Delete(ApiInfoPath); } catch { }
        }

        public void StartApi()
        {
            if (_api != null) return;
            try
            {
                Directory.CreateDirectory(BaseDir);
                ApiToken = EnsureToken();
                Config cfg = ReadConfig();
                int preferred = cfg.ApiPort;
                string envPort = Environment.GetEnvironmentVariable("EP_API_PORT");
                int ep;
                if (!string.IsNullOrEmpty(envPort) && int.TryParse(envPort, out ep) && ep > 0) preferred = ep;
                ApiServer server = new ApiServer();
                if (!server.Start(preferred, 20, delegate(string method, string path, string query, Dictionary<string, string> headers, string body)
                {
                    return (ApiResult)_dispatcher.Invoke(new Func<ApiResult>(delegate { return RouteApi(method, path, query, headers, body); }));
                }))
                {
                    Console.Error.WriteLine("[api] start failed");
                    return;
                }
                _api = server;
                ApiPort = server.Port;
                WriteApiInfo();
                UpdateTrayMenu();
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[api] " + ex.Message);
                _api = null;
                ApiPort = 0;
            }
        }

        public void StopApi()
        {
            if (_api != null)
            {
                try { _api.Stop(); } catch { }
                _api = null;
            }
            ApiPort = 0;
            RemoveApiInfo();
            UpdateTrayMenu();
        }

        // ------------------------------------------------------------------
        // API routing (compatible with edge-prompter lib/api-server.js)
        // ------------------------------------------------------------------
        private ApiResult RouteApi(string method, string path, string query, Dictionary<string, string> headers, string body)
        {
            path = (path ?? "/").TrimEnd('/');
            if (path.Length == 0) path = "/";
            if (path == "/ping" && method == "GET")
                return new ApiResult(200, MiniJson.Obj("ok", "true", "app", MiniJson.Str("EdgePrompter")));

            string token = null;
            string hv;
            if (headers != null && headers.TryGetValue("x-ep-token", out hv)) token = hv;
            if (token == null && headers != null && headers.TryGetValue("authorization", out hv) && hv != null && hv.ToLowerInvariant().StartsWith("bearer "))
                token = hv.Substring(7).Trim();
            if (token != ApiToken)
                return new ApiResult(401, MiniJson.Obj("ok", "false", "error", MiniJson.Str("unauthorized: provide X-EP-Token or Authorization: Bearer <token>")));

            Dictionary<string, object> payload = new Dictionary<string, object>();
            if (!string.IsNullOrEmpty(body) && body.Trim().Length > 0)
            {
                try
                {
                    object parsed = MiniJson.Parse(body);
                    Dictionary<string, object> d = parsed as Dictionary<string, object>;
                    if (d != null) payload = d;
                }
                catch
                {
                    return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("invalid JSON body")));
                }
            }

            if (path == "/api/status" && method == "GET")
            {
                return new ApiResult(200, MiniJson.Obj(
                    "ok", "true",
                    "app", MiniJson.Str("EdgePrompter"),
                    "version", MiniJson.Str(APP_VERSION),
                    "port", ApiPort.ToString(CultureInfo.InvariantCulture),
                    "dataDir", MiniJson.Str(NotesDir),
                    "noteCount", Notes.Count.ToString(CultureInfo.InvariantCulture)));
            }
            if (path == "/api/notes" && method == "GET")
            {
                bool full = QueryFlag(query, "full", "1");
                List<string> arr = new List<string>();
                foreach (Note n in Notes.Values) arr.Add(full ? NoteFullJson(n) : NoteSummaryJson(n));
                return new ApiResult(200, MiniJson.Obj("ok", "true", "notes", MiniJson.Arr(arr)));
            }
            if (path == "/api/notes" && method == "POST")
            {
                try
                {
                    string content = Str(payload, "content");
                    if (content == null) content = Str(payload, "markdown");
                    if (content == null) content = "";
                    string title = Str(payload, "title");
                    if (string.IsNullOrWhiteSpace(title)) title = NoteFormat.DeriveTitle(content);
                    if (string.IsNullOrWhiteSpace(title)) title = "AI 便签";
                    string mode = Str(payload, "mode") == "edit" ? "edit" : "preview";
                    double w = Has(payload, "width") ? Clamp(Num(payload, "width", 460), MIN_W, 2400) : 460;
                    double h = Has(payload, "height") ? Clamp(Num(payload, "height", 440), MIN_H, 2400) : 440;
                    Note note = CreateNoteInternal(title, content, mode, w, h);
                    string edge = Str(payload, "edge");
                    if (IsEdge(edge)) DockNote(note, edge);
                    UpdateNoteFields(note, payload);
                    SaveNote(note);
                    if (note.Win != null) { note.Win.RefreshMode(); note.Win.ApplyVisual(); }
                    return new ApiResult(201, MiniJson.Obj("ok", "true", "note", NoteFullJson(note)));
                }
                catch (Exception ex)
                {
                    return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str(ex.Message)));
                }
            }
            if (path == "/api/show-all" && method == "POST") { ShowAllNotes(); return new ApiResult(200, MiniJson.Obj("ok", "true")); }
            if (path == "/api/collapse-all" && method == "POST") { CollapseAllNotes(); return new ApiResult(200, MiniJson.Obj("ok", "true")); }

            Match m = Regex.Match(path, "^/api/notes/([^/]+)$");
            if (m.Success)
            {
                string id = Uri.UnescapeDataString(m.Groups[1].Value);
                Note note;
                Notes.TryGetValue(id, out note);
                if (method == "GET")
                {
                    if (note == null) return NotFound();
                    return new ApiResult(200, MiniJson.Obj("ok", "true", "note", NoteFullJson(note)));
                }
                if (method == "PUT" || method == "PATCH")
                {
                    if (note == null) return NotFound();
                    try
                    {
                        bool contentChanged = false;
                        string content = Str(payload, "content");
                        if (content == null) content = Str(payload, "markdown");
                        if (content != null) { note.Content = content; contentChanged = true; }
                        string edge = Str(payload, "edge");
                        if (IsEdge(edge)) DockNote(note, edge);
                        UpdateNoteFields(note, payload);
                        SaveNote(note);
                        if (note.Win != null)
                        {
                            if (contentChanged) note.Win.RefreshMode();
                            note.Win.ApplyVisual();
                        }
                        return new ApiResult(200, MiniJson.Obj("ok", "true", "note", NoteFullJson(note)));
                    }
                    catch (Exception ex)
                    {
                        return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str(ex.Message)));
                    }
                }
                if (method == "DELETE")
                {
                    if (note == null) return NotFound();
                    RemoveNote(note);
                    return new ApiResult(200, MiniJson.Obj("ok", "true"));
                }
            }

            m = Regex.Match(path, "^/api/notes/([^/]+)/(focus|show|hide|expand|collapse|dock)$");
            if (m.Success && method == "POST")
            {
                string id = Uri.UnescapeDataString(m.Groups[1].Value);
                string action = m.Groups[2].Value;
                Note note;
                Notes.TryGetValue(id, out note);
                if (note == null) return NotFound();
                if (action == "focus") return ApiFocus(note, payload);
                if (action == "dock")
                {
                    string edge = Str(payload, "edge");
                    if (!IsEdge(edge)) return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("edge must be one of left|right|top|bottom")));
                    bool ok = DockNote(note, edge);
                    if (!ok) return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("window not available")));
                    return new ApiResult(200, MiniJson.Obj("ok", "true", "edge", MiniJson.Str(edge)));
                }
                if (action == "show" || action == "expand")
                {
                    if (note.Win == null) return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("window not available")));
                    if (!string.IsNullOrEmpty(note.Edge))
                    {
                        double holdMs = Clamp(Num(payload, "holdMs", 8000), 500, 300000);
                        note.FocusHoldUntil = NowMs() + (long)holdMs;
                        SetIgnore(note, false);
                        if (!note.Expanded) Expand(note);
                        return new ApiResult(200, MiniJson.Obj("ok", "true", "edge", MiniJson.Str(note.Edge), "expanded", "true", "holdMs", ((long)holdMs).ToString(CultureInfo.InvariantCulture)));
                    }
                    if (!note.Win.IsVisible) note.Win.Show();
                    return new ApiResult(200, MiniJson.Obj("ok", "true", "expanded", "true"));
                }
                // hide | collapse
                if (note.Win == null) return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("window not available")));
                if (!string.IsNullOrEmpty(note.Edge))
                {
                    note.FocusHoldUntil = 0;
                    note.Pinned = false;
                    note.AutoHide = true;
                    note.Editing = false;
                    note.Expanded = true;
                    Collapse(note);
                    SaveNote(note);
                    return new ApiResult(200, MiniJson.Obj("ok", "true", "collapsed", MiniJson.Bool(!note.Expanded)));
                }
                note.Win.Hide();
                return new ApiResult(200, MiniJson.Obj("ok", "true", "hidden", "true"));
            }

            return new ApiResult(404, MiniJson.Obj("ok", "false", "error", MiniJson.Str("not found")));
        }

        private ApiResult NotFound()
        {
            return new ApiResult(404, MiniJson.Obj("ok", "false", "error", MiniJson.Str("note not found")));
        }

        private ApiResult ApiFocus(Note note, Dictionary<string, object> body)
        {
            string text = Str(body, "text");
            if (text == null) text = Str(body, "query");
            if (string.IsNullOrEmpty(text)) return new ApiResult(400, MiniJson.Obj("ok", "false", "error", MiniJson.Str("text is required")));
            string hay = (note.Content ?? "").ToLowerInvariant();
            string needle = text.ToLowerInvariant();
            List<int> positions = new List<int>();
            int from = 0;
            while (true)
            {
                int pos = hay.IndexOf(needle, from, StringComparison.Ordinal);
                if (pos < 0) break;
                positions.Add(pos);
                from = pos + Math.Max(1, needle.Length);
            }
            int count = positions.Count;
            if (count == 0) return new ApiResult(200, MiniJson.Obj("ok", "true", "found", "false", "count", "0"));
            int requested = (int)Num(body, "occurrence", 1);
            if (requested < 1) requested = 1;
            int occurrence = Math.Min(count, Math.Max(1, requested));
            int highlightMs = (int)Clamp(Num(body, "highlightMs", 8000), 1000, 60000);
            if (note.Win != null)
            {
                note.Win.FlashFocus(text, occurrence, highlightMs);
                if (!string.IsNullOrEmpty(note.Edge))
                {
                    note.FocusHoldUntil = NowMs() + highlightMs;
                    SetIgnore(note, false);
                    if (!note.Expanded) Expand(note);
                }
            }
            return new ApiResult(200, MiniJson.Obj("ok", "true", "found", "true", "count", count.ToString(CultureInfo.InvariantCulture), "occurrence", occurrence.ToString(CultureInfo.InvariantCulture)));
        }

        private void UpdateNoteFields(Note note, Dictionary<string, object> patch)
        {
            if (note == null || patch == null) return;
            string s;
            if (Has(patch, "title") && (s = Str(patch, "title")) != null && s.Trim().Length > 0)
            {
                s = s.Trim();
                note.Title = s.Length > 60 ? s.Substring(0, 60) : s;
            }
            if (Has(patch, "opacity")) note.Opacity = Clamp(Num(patch, "opacity", note.Opacity), 0, 1);
            if (Has(patch, "fontSize")) note.FontSize = Clamp(Num(patch, "fontSize", note.FontSize), 12, 40);
            if (Has(patch, "lineHeight")) note.LineHeight = Clamp(Num(patch, "lineHeight", note.LineHeight), 1.2, 2.6);
            if (Has(patch, "bgColor") && (s = Str(patch, "bgColor")) != null && NoteFormat.IsHexColor(s)) note.BgColor = s;
            if (Has(patch, "textMode") && (s = Str(patch, "textMode")) != null && (s == "auto" || s == "dark" || s == "light")) note.TextMode = s;
            if (Has(patch, "mode") && (s = Str(patch, "mode")) != null) note.Mode = s == "edit" ? "edit" : "preview";
            if (Has(patch, "autoHide")) note.AutoHide = Bool(patch, "autoHide", note.AutoHide);
            if (Has(patch, "pinned")) note.Pinned = Bool(patch, "pinned", note.Pinned);
            if (Has(patch, "contentProtection"))
            {
                note.ContentProtection = Bool(patch, "contentProtection", note.ContentProtection);
                if (note.Win != null && note.Win.Hwnd != IntPtr.Zero)
                    Native.SetWindowDisplayAffinity(note.Win.Hwnd, note.ContentProtection ? Native.WDA_EXCLUDEFROMCAPTURE : Native.WDA_NONE);
            }
            if (Has(patch, "allowLinks")) note.AllowLinks = Bool(patch, "allowLinks", false);
            if (Has(patch, "collapseDelay")) note.CollapseDelay = NormalizeCollapseDelay(patch["collapseDelay"]);
            if (Has(patch, "hideHandleTitle")) note.HideHandleTitle = Bool(patch, "hideHandleTitle", false);
            if (Has(patch, "handleColor") && (s = Str(patch, "handleColor")) != null && NoteFormat.IsHexColor(s)) note.HandleColor = s;
            if (Has(patch, "hideToolbar")) note.HideToolbar = Bool(patch, "hideToolbar", false);
            if (Has(patch, "collapseAnimMs")) note.CollapseAnimMs = NormalizeAnimMs(patch["collapseAnimMs"]);
            if (Has(patch, "expandAnimMs")) note.ExpandAnimMs = NormalizeAnimMs(patch["expandAnimMs"]);
            if (Has(patch, "pinned") && note.Pinned)
            {
                note.AutoHide = false;
                note.FocusHoldUntil = 0;
                Expand(note);
            }
            if (Has(patch, "autoHide") && note.AutoHide && !note.Pinned)
            {
                note.Expanded = true;
            }
            if (note.Win != null)
            {
                note.Win.Title = note.Title;
                note.Win.RefreshMode();
                note.Win.ApplyVisual();
            }
        }

        private string NoteSummaryJson(Note n)
        {
            return MiniJson.Obj(
                "id", MiniJson.Str(n.Id),
                "title", MiniJson.Str(n.Title),
                "edge", string.IsNullOrEmpty(n.Edge) ? "null" : MiniJson.Str(n.Edge),
                "autoHide", MiniJson.Bool(n.AutoHide),
                "pinned", MiniJson.Bool(n.Pinned),
                "expanded", MiniJson.Bool(n.Expanded),
                "width", MiniJson.Num(n.Width),
                "height", MiniJson.Num(n.Height),
                "opacity", MiniJson.Num(n.Opacity),
                "bgColor", MiniJson.Str(n.BgColor),
                "fontSize", MiniJson.Num(n.FontSize),
                "lineHeight", MiniJson.Num(n.LineHeight),
                "charCount", ((n.Content ?? "").Length).ToString(CultureInfo.InvariantCulture),
                "updatedAt", n.UpdatedAt.ToString(CultureInfo.InvariantCulture));
        }

        private string NoteFullJson(Note n)
        {
            return MiniJson.Obj(
                "id", MiniJson.Str(n.Id),
                "title", MiniJson.Str(n.Title),
                "content", MiniJson.Str(n.Content ?? ""),
                "x", MiniJson.Num(n.X),
                "y", MiniJson.Num(n.Y),
                "width", MiniJson.Num(n.Width),
                "height", MiniJson.Num(n.Height),
                "edge", string.IsNullOrEmpty(n.Edge) ? "null" : MiniJson.Str(n.Edge),
                "dockOffset", MiniJson.Num(n.DockOffset),
                "autoHide", MiniJson.Bool(n.AutoHide),
                "pinned", MiniJson.Bool(n.Pinned),
                "opacity", MiniJson.Num(n.Opacity),
                "bgColor", MiniJson.Str(n.BgColor),
                "textMode", MiniJson.Str(n.TextMode),
                "fontSize", MiniJson.Num(n.FontSize),
                "lineHeight", MiniJson.Num(n.LineHeight),
                "contentProtection", MiniJson.Bool(n.ContentProtection),
                "allowLinks", MiniJson.Bool(n.AllowLinks),
                "collapseDelay", n.CollapseDelay.ToString(CultureInfo.InvariantCulture),
                "hideHandleTitle", MiniJson.Bool(n.HideHandleTitle),
                "handleColor", MiniJson.Str(n.HandleColor),
                "hideToolbar", MiniJson.Bool(n.HideToolbar),
                "collapseAnimMs", n.CollapseAnimMs.ToString(CultureInfo.InvariantCulture),
                "expandAnimMs", n.ExpandAnimMs.ToString(CultureInfo.InvariantCulture),
                "mode", MiniJson.Str(n.Mode),
                "charCount", ((n.Content ?? "").Length).ToString(CultureInfo.InvariantCulture),
                "updatedAt", n.UpdatedAt.ToString(CultureInfo.InvariantCulture));
        }

        // ------------------------------------------------------------------
        // small helpers
        // ------------------------------------------------------------------
        public static bool IsEdge(string e)
        {
            return e == "left" || e == "right" || e == "top" || e == "bottom";
        }

        public static long NowMs()
        {
            return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }

        private static bool Has(Dictionary<string, object> d, string key)
        {
            return d != null && d.ContainsKey(key);
        }

        private static string Str(Dictionary<string, object> d, string key)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return null;
            return v as string ?? Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        private static double Num(Dictionary<string, object> d, string key, double fallback)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return fallback;
            if (v is double) return (double)v;
            if (v is bool) return ((bool)v) ? 1 : 0;
            if (v is string)
            {
                double r;
                if (double.TryParse((string)v, NumberStyles.Any, CultureInfo.InvariantCulture, out r)) return r;
            }
            return fallback;
        }

        private static bool Bool(Dictionary<string, object> d, string key, bool fallback)
        {
            object v;
            if (d == null || !d.TryGetValue(key, out v) || v == null) return fallback;
            if (v is bool) return (bool)v;
            if (v is double) return Math.Abs((double)v) > 0.0001;
            if (v is string)
            {
                string s = ((string)v).ToLowerInvariant();
                return s == "true" || s == "1";
            }
            return fallback;
        }

        private static bool QueryFlag(string query, string key, string value)
        {
            if (string.IsNullOrEmpty(query)) return false;
            foreach (string part in query.Split('&'))
            {
                string[] kv = part.Split(new char[] { '=' }, 2);
                if (kv.Length == 2 && kv[0] == key && kv[1] == value) return true;
            }
            return false;
        }

        private static int NormalizeCollapseDelay(object v)
        {
            if (v == null) return COLLAPSE_DELAY;
            double n;
            if (v is double) n = (double)v;
            else if (v is string && double.TryParse((string)v, NumberStyles.Any, CultureInfo.InvariantCulture, out n)) { }
            else if (v is bool) return ((bool)v) ? COLLAPSE_DELAY_MIN : COLLAPSE_DELAY;
            else return COLLAPSE_DELAY;
            if (double.IsNaN(n) || double.IsInfinity(n)) return COLLAPSE_DELAY;
            if (n <= 0) return 0;
            return (int)Math.Round(Clamp(n, COLLAPSE_DELAY_MIN, COLLAPSE_DELAY_MAX));
        }

        private static int NormalizeAnimMs(object v)
        {
            if (v == null) return ANIM_MS;
            double n;
            if (v is double) n = (double)v;
            else if (v is string && double.TryParse((string)v, NumberStyles.Any, CultureInfo.InvariantCulture, out n)) { }
            else return ANIM_MS;
            if (double.IsNaN(n) || double.IsInfinity(n)) return ANIM_MS;
            return (int)Math.Round(Clamp(n, 0, ANIM_MS_MAX));
        }

        public static double Clamp(double v, double min, double max)
        {
            if (double.IsNaN(v)) return min;
            return Math.Min(max, Math.Max(min, v));
        }

        public static int ClampInt(int v, int min, int max)
        {
            if (min > max) return min;
            return Math.Min(max, Math.Max(min, v));
        }
    }
}
