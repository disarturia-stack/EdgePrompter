using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace EpWpf
{
    public struct RectI
    {
        public int X, Y, W, H;
        public RectI(int x, int y, int w, int h) { X = x; Y = y; W = w; H = h; }
        public int Right { get { return X + W; } }
        public int Bottom { get { return Y + H; } }
        public override string ToString() { return X + "," + Y + " " + W + "x" + H; }
    }

    public class Note
    {
        public string Id = "";
        public string Title = "未命名便签";
        public string Content = "";
        public double X, Y, Width = 460, Height = 440;
        public string Edge = null; // null | left | right | top | bottom
        public double DockOffset = 80;
        public bool AutoHide = true;
        public bool Pinned = false;
        public double Opacity = 0.9;
        public string BgColor = "#fffdf3";
        public string TextMode = "auto";
        public double FontSize = 18;
        public double LineHeight = 1.75;
        public bool ContentProtection = true;
        public bool AllowLinks = false;
        public int CollapseDelay = 450;
        public int CollapseAnimMs = 170;
        public int ExpandAnimMs = 170;
        public bool HideHandleTitle = false;
        public string HandleColor = "#2563eb";
        public bool HideToolbar = false;
        public string Mode = "preview";
        public long UpdatedAt = 0;

        // ---- runtime only ----
        public NoteWindow Win;
        public bool Expanded = true;
        public bool Collapsing = false;
        public bool Editing = false;
        public bool UiLock = false;
        public bool Dragging = false;
        public bool Resizing = false;
        public string ResizeDir = null;
        public long FocusHoldUntil = 0;
        public string SavedHash = null;
        public string FilePath = null;
        public RectI DragStartBounds;
        public int DragStartCx, DragStartCy;
        public RectI DragCurrentBounds;
        public int LastCx, LastCy;
        public RectI ResizeStartBounds;
        public RectI ResizeCurrentBounds;
        public int ResizeStartCx, ResizeStartCy;
        public System.Windows.Threading.DispatcherTimer LeaveTimer = null;
        public System.Windows.Threading.DispatcherTimer AnimTimer = null;
    }

    public static class NoteFormat
    {
        public static readonly string[] META_KEYS = new string[] {
            "id", "title", "x", "y", "width", "height",
            "edge", "dockOffset", "autoHide", "pinned",
            "opacity", "bgColor", "textMode", "fontSize", "lineHeight",
            "contentProtection", "allowLinks", "collapseDelay", "collapseAnimMs", "expandAnimMs",
            "hideHandleTitle", "handleColor", "hideToolbar",
            "mode", "updatedAt"
        };

        public static string Serialize(Note n)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("---\n");
            foreach (string key in META_KEYS)
            {
                string val;
                switch (key)
                {
                    case "id": val = MiniJson.Str(n.Id); break;
                    case "title": val = MiniJson.Str(n.Title ?? ""); break;
                    case "x": val = ((long)Math.Round(n.X)).ToString(CultureInfo.InvariantCulture); break;
                    case "y": val = ((long)Math.Round(n.Y)).ToString(CultureInfo.InvariantCulture); break;
                    case "width": val = ((long)Math.Round(n.Width)).ToString(CultureInfo.InvariantCulture); break;
                    case "height": val = ((long)Math.Round(n.Height)).ToString(CultureInfo.InvariantCulture); break;
                    case "edge": val = string.IsNullOrEmpty(n.Edge) ? "null" : MiniJson.Str(n.Edge); break;
                    case "dockOffset": val = ((long)Math.Round(n.DockOffset)).ToString(CultureInfo.InvariantCulture); break;
                    case "autoHide": val = n.AutoHide ? "true" : "false"; break;
                    case "pinned": val = n.Pinned ? "true" : "false"; break;
                    case "opacity": val = MiniJson.Num(n.Opacity); break;
                    case "bgColor": val = MiniJson.Str(n.BgColor ?? "#fffdf3"); break;
                    case "textMode": val = MiniJson.Str(n.TextMode ?? "auto"); break;
                    case "fontSize": val = MiniJson.Num(n.FontSize); break;
                    case "lineHeight": val = MiniJson.Num(n.LineHeight); break;
                    case "contentProtection": val = n.ContentProtection ? "true" : "false"; break;
                    case "allowLinks": val = n.AllowLinks ? "true" : "false"; break;
                    case "collapseDelay": val = n.CollapseDelay.ToString(CultureInfo.InvariantCulture); break;
                    case "collapseAnimMs": val = n.CollapseAnimMs.ToString(CultureInfo.InvariantCulture); break;
                    case "expandAnimMs": val = n.ExpandAnimMs.ToString(CultureInfo.InvariantCulture); break;
                    case "hideHandleTitle": val = n.HideHandleTitle ? "true" : "false"; break;
                    case "handleColor": val = MiniJson.Str(n.HandleColor ?? "#2563eb"); break;
                    case "hideToolbar": val = n.HideToolbar ? "true" : "false"; break;
                    case "mode": val = MiniJson.Str(n.Mode ?? "preview"); break;
                    case "updatedAt": val = n.UpdatedAt.ToString(CultureInfo.InvariantCulture); break;
                    default: val = "null"; break;
                }
                sb.Append(key).Append(": ").Append(val).Append('\n');
            }
            sb.Append("---\n\n");
            sb.Append(n.Content ?? "");
            return sb.ToString();
        }

        public static Dictionary<string, object> Parse(string text, out string content)
        {
            content = text ?? "";
            if (content.Length > 0 && content[0] == '﻿') content = content.Substring(1);
            Match m = Regex.Match(content, "^---\\r?\\n([\\s\\S]*?)\\r?\\n---(?:\\r?\\n|$)");
            if (!m.Success || !content.StartsWith("---")) return null;
            Dictionary<string, object> meta = new Dictionary<string, object>();
            string body = m.Groups[1].Value;
            foreach (string line in Regex.Split(body, "\\r?\\n"))
            {
                int idx = line.IndexOf(':');
                if (idx <= 0) continue;
                string key = line.Substring(0, idx).Trim();
                string raw = line.Substring(idx + 1).Trim();
                if (key.Length == 0) continue;
                try { meta[key] = MiniJson.Parse(raw); }
                catch { meta[key] = raw.Trim('"', '\''); }
            }
            content = content.Substring(m.Length);
            return meta;
        }

        public static string Sha1(string text)
        {
            using (SHA1 sha = SHA1.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(text ?? ""));
                StringBuilder sb = new StringBuilder();
                foreach (byte b in bytes) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        public static bool IsValidId(string id)
        {
            return !string.IsNullOrEmpty(id) && Regex.IsMatch(id, "^[a-zA-Z0-9_-]{3,80}$");
        }

        public static bool IsHexColor(string v)
        {
            return !string.IsNullOrEmpty(v) && Regex.IsMatch(v, "^#[0-9a-fA-F]{6}$");
        }

        private static string StripMd(string s)
        {
            s = Regex.Replace(s, "`([^`]*)`", "$1");
            s = Regex.Replace(s, "!\\[([^\\]]*)\\]\\([^)]*\\)", "$1");
            s = Regex.Replace(s, "\\[([^\\]]*)\\]\\([^)]*\\)", "$1");
            s = Regex.Replace(s, "[*_~>#]", "");
            s = Regex.Replace(s, "\\s+", " ").Trim();
            return s;
        }

        public static string DeriveTitle(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            string[] lines = Regex.Split(text, "\\r?\\n");
            foreach (string line in lines)
            {
                Match h = Regex.Match(line, "^\\s{0,3}#{1,6}\\s+(.+?)\\s*#*\\s*$");
                if (h.Success)
                {
                    string t = StripMd(h.Groups[1].Value);
                    return t.Length > 28 ? t.Substring(0, 28) : t;
                }
            }
            foreach (string line in lines)
            {
                string t = line.Trim();
                if (t.Length > 0 && !Regex.IsMatch(t, "^([-*_]\\s*){3,}$"))
                {
                    string s = StripMd(t);
                    return s.Length > 28 ? s.Substring(0, 28) : s;
                }
            }
            return "";
        }
    }

    /// <summary>Minimal JSON reader/writer (no external dependencies).</summary>
    public static class MiniJson
    {
        public static string Str(string s)
        {
            if (s == null) return "null";
            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                        else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        public static string Num(double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) return "0";
            if (Math.Abs(d - Math.Round(d)) < 1e-9 && Math.Abs(d) < 1e15) return ((long)Math.Round(d)).ToString(CultureInfo.InvariantCulture);
            return d.ToString("R", CultureInfo.InvariantCulture);
        }

        public static string Bool(bool b) { return b ? "true" : "false"; }

        public static string Obj(params string[] kv)
        {
            StringBuilder sb = new StringBuilder("{");
            for (int i = 0; i + 1 < kv.Length; i += 2)
            {
                if (i > 0) sb.Append(',');
                sb.Append(Str(kv[i])).Append(':').Append(kv[i + 1]);
            }
            sb.Append('}');
            return sb.ToString();
        }

        public static string Arr(IEnumerable<string> rawValues)
        {
            StringBuilder sb = new StringBuilder("[");
            bool first = true;
            foreach (string v in rawValues)
            {
                if (!first) sb.Append(',');
                first = false;
                sb.Append(v);
            }
            sb.Append(']');
            return sb.ToString();
        }

        public static object Parse(string s)
        {
            if (s == null) return null;
            int i = 0;
            SkipWs(s, ref i);
            object v = ParseValue(s, ref i);
            SkipWs(s, ref i);
            if (i != s.Length) throw new FormatException("trailing json");
            return v;
        }

        private static void SkipWs(string s, ref int i)
        {
            while (i < s.Length && (s[i] == ' ' || s[i] == '\t' || s[i] == '\r' || s[i] == '\n')) i++;
        }

        private static object ParseValue(string s, ref int i)
        {
            if (i >= s.Length) throw new FormatException("unexpected end");
            char c = s[i];
            if (c == '{')
            {
                Dictionary<string, object> dict = new Dictionary<string, object>();
                i++;
                SkipWs(s, ref i);
                if (i < s.Length && s[i] == '}') { i++; return dict; }
                while (true)
                {
                    SkipWs(s, ref i);
                    if (i >= s.Length || s[i] != '"') throw new FormatException("expected key");
                    string key = ParseString(s, ref i);
                    SkipWs(s, ref i);
                    if (i >= s.Length || s[i] != ':') throw new FormatException("expected :");
                    i++;
                    SkipWs(s, ref i);
                    dict[key] = ParseValue(s, ref i);
                    SkipWs(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == '}') { i++; return dict; }
                    throw new FormatException("expected , or }");
                }
            }
            if (c == '[')
            {
                List<object> list = new List<object>();
                i++;
                SkipWs(s, ref i);
                if (i < s.Length && s[i] == ']') { i++; return list; }
                while (true)
                {
                    SkipWs(s, ref i);
                    list.Add(ParseValue(s, ref i));
                    SkipWs(s, ref i);
                    if (i < s.Length && s[i] == ',') { i++; continue; }
                    if (i < s.Length && s[i] == ']') { i++; return list; }
                    throw new FormatException("expected , or ]");
                }
            }
            if (c == '"') return ParseString(s, ref i);
            if (string.CompareOrdinal(s, i, "true", 0, 4) == 0) { i += 4; return true; }
            if (string.CompareOrdinal(s, i, "false", 0, 5) == 0) { i += 5; return false; }
            if (string.CompareOrdinal(s, i, "null", 0, 4) == 0) { i += 4; return null; }
            int start = i;
            while (i < s.Length && ("+-0123456789.eE".IndexOf(s[i]) >= 0)) i++;
            if (i == start) throw new FormatException("bad value");
            return double.Parse(s.Substring(start, i - start), CultureInfo.InvariantCulture);
        }

        private static string ParseString(string s, ref int i)
        {
            i++; // opening quote
            StringBuilder sb = new StringBuilder();
            while (i < s.Length)
            {
                char c = s[i++];
                if (c == '"') return sb.ToString();
                if (c == '\\')
                {
                    if (i >= s.Length) break;
                    char e = s[i++];
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            if (i + 4 <= s.Length)
                            {
                                sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                                i += 4;
                            }
                            break;
                        default: sb.Append(e); break;
                    }
                }
                else sb.Append(c);
            }
            throw new FormatException("unterminated string");
        }
    }
}
