using System;
using System.Collections.Generic;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;

namespace EpWpf
{
    public class MarkdownStyle
    {
        public double FontSize = 18;
        public double LineHeight = 1.75;
        public Color Foreground = Color.FromRgb(0x1f, 0x29, 0x37);
        public Color Background = Color.FromRgb(0xff, 0xfd, 0xf3);
        public bool AllowLinks = false;
        public Action<string> OpenUrl;
    }

    /// <summary>
    /// Minimal Markdown -> WPF FlowDocument renderer (headings, bold/italic/strike/code,
    /// fenced code blocks, blockquotes, lists, task lists, tables, links, horizontal rules).
    /// </summary>
    public static class MarkdownRenderer
    {
        private static readonly Regex HeadingRe = new Regex("^\\s{0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$");
        private static readonly Regex HrRe = new Regex("^\\s*([-*_])(\\s*\\1){2,}\\s*$");
        private static readonly Regex ListRe = new Regex("^(\\s*)([-*+]|\\d+[.)])\\s+(.*)$");
        private static readonly Regex TableSepRe = new Regex("^\\s*\\|?\\s*:?-{2,}:?\\s*(\\|\\s*:?-{2,}:?\\s*)+\\|?\\s*$");
        private static readonly Regex TaskRe = new Regex("^\\[([ xX])\\]\\s+(.*)$");

        public static FlowDocument Render(string markdown, MarkdownStyle st)
        {
            FlowDocument doc = new FlowDocument();
            doc.PagePadding = new Thickness(0);
            doc.ColumnWidth = double.PositiveInfinity;
            doc.FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI, sans-serif");
            doc.Foreground = new SolidColorBrush(st.Foreground);
            doc.Background = Brushes.Transparent;
            doc.TextAlignment = TextAlignment.Left;
            doc.LineHeight = st.FontSize * st.LineHeight;

            string src = (markdown ?? "").Replace("\r\n", "\n").Replace('\r', '\n');
            string[] lines = src.Split('\n');
            int i = 0;
            while (i < lines.Length)
            {
                string line = lines[i];
                string trimmed = line.Trim();
                if (trimmed.Length == 0) { i++; continue; }

                // fenced code block
                if (trimmed.StartsWith("```") || trimmed.StartsWith("~~~"))
                {
                    string fence = trimmed.Substring(0, 3);
                    i++;
                    List<string> code = new List<string>();
                    while (i < lines.Length && !lines[i].Trim().StartsWith(fence)) { code.Add(lines[i]); i++; }
                    if (i < lines.Length) i++;
                    Paragraph p = new Paragraph();
                    p.Margin = new Thickness(0, 4, 0, 10);
                    p.Background = new SolidColorBrush(Color.FromArgb(26, st.Foreground.R, st.Foreground.G, st.Foreground.B));
                    p.Padding = new Thickness(8, 6, 8, 6);
                    p.LineHeight = st.FontSize * 1.5;
                    for (int k = 0; k < code.Count; k++)
                    {
                        if (k > 0) p.Inlines.Add(new LineBreak());
                        Run r = new Run(code[k]);
                        r.FontFamily = new FontFamily("Consolas, Cascadia Mono, Courier New");
                        r.FontSize = st.FontSize * 0.88;
                        p.Inlines.Add(r);
                    }
                    doc.Blocks.Add(p);
                    continue;
                }

                // heading
                Match hm = HeadingRe.Match(line);
                if (hm.Success)
                {
                    int level = hm.Groups[1].Value.Length;
                    double scale = level == 1 ? 1.55 : level == 2 ? 1.35 : level == 3 ? 1.2 : level == 4 ? 1.1 : 1.0;
                    Paragraph p = new Paragraph();
                    p.FontSize = st.FontSize * scale;
                    p.FontWeight = FontWeights.Bold;
                    p.LineHeight = p.FontSize * 1.35;
                    p.Margin = new Thickness(0, level <= 2 ? 6 : 4, 0, level <= 2 ? 6 : 4);
                    if (level == 1) { p.BorderBrush = new SolidColorBrush(Color.FromArgb(40, st.Foreground.R, st.Foreground.G, st.Foreground.B)); p.BorderThickness = new Thickness(0, 0, 0, 1); p.Padding = new Thickness(0, 0, 0, 4); }
                    ParseInlines(hm.Groups[2].Value, p.Inlines, st);
                    doc.Blocks.Add(p);
                    i++;
                    continue;
                }

                // horizontal rule
                if (HrRe.IsMatch(line))
                {
                    Border b = new Border();
                    b.Height = 1;
                    b.Background = new SolidColorBrush(Color.FromArgb(50, st.Foreground.R, st.Foreground.G, st.Foreground.B));
                    b.Margin = new Thickness(0, 8, 0, 10);
                    doc.Blocks.Add(new BlockUIContainer(b));
                    i++;
                    continue;
                }

                // table
                if (line.Contains("|") && i + 1 < lines.Length && TableSepRe.IsMatch(lines[i + 1]))
                {
                    List<string> header = SplitRow(line);
                    List<string> sep = SplitRow(lines[i + 1]);
                    i += 2;
                    List<List<string>> rows = new List<List<string>>();
                    while (i < lines.Length && lines[i].Trim().Length > 0 && lines[i].Contains("|"))
                    {
                        rows.Add(SplitRow(lines[i]));
                        i++;
                    }
                    doc.Blocks.Add(BuildTable(header, sep, rows, st));
                    continue;
                }

                // blockquote
                if (trimmed.StartsWith(">"))
                {
                    List<string> quote = new List<string>();
                    while (i < lines.Length && lines[i].Trim().StartsWith(">"))
                    {
                        string q = lines[i].Trim();
                        q = q.Substring(1);
                        if (q.StartsWith(" ")) q = q.Substring(1);
                        quote.Add(q);
                        i++;
                    }
                    Paragraph p = new Paragraph();
                    p.Margin = new Thickness(10, 4, 0, 8);
                    p.Padding = new Thickness(8, 2, 0, 2);
                    p.BorderBrush = new SolidColorBrush(Color.FromArgb(90, st.Foreground.R, st.Foreground.G, st.Foreground.B));
                    p.BorderThickness = new Thickness(3, 0, 0, 0);
                    p.FontStyle = FontStyles.Italic;
                    p.Foreground = new SolidColorBrush(Blend(st.Foreground, st.Background, 0.72));
                    p.LineHeight = st.FontSize * st.LineHeight;
                    ParseInlines(JoinSoft(quote), p.Inlines, st);
                    doc.Blocks.Add(p);
                    continue;
                }

                // list item
                Match lm = ListRe.Match(line);
                if (lm.Success)
                {
                    int indent = lm.Groups[1].Value.Length;
                    string marker = lm.Groups[2].Value;
                    string body = lm.Groups[3].Value;
                    string prefix;
                    if (marker.Length == 1 && (marker == "-" || marker == "*" || marker == "+"))
                    {
                        Match tm = TaskRe.Match(body);
                        if (tm.Success)
                        {
                            bool done = tm.Groups[1].Value == "x" || tm.Groups[1].Value == "X";
                            prefix = done ? "☑ " : "☐ ";
                            body = tm.Groups[2].Value;
                        }
                        else prefix = "• ";
                    }
                    else prefix = marker + " ";
                    Paragraph p = new Paragraph();
                    p.Margin = new Thickness(10 + (indent / 2) * 16, 1, 0, 3);
                    p.LineHeight = st.FontSize * st.LineHeight;
                    p.Inlines.Add(new Run(prefix));
                    ParseInlines(body, p.Inlines, st);
                    doc.Blocks.Add(p);
                    i++;
                    continue;
                }

                // paragraph (collect until blank / block starter)
                List<string> paraLines = new List<string>();
                while (i < lines.Length)
                {
                    string l = lines[i];
                    string t = l.Trim();
                    if (t.Length == 0) break;
                    if (paraLines.Count > 0 && (HeadingRe.IsMatch(l) || HrRe.IsMatch(l) || ListRe.IsMatch(l) || t.StartsWith(">") || t.StartsWith("```") || t.StartsWith("~~~") || (l.Contains("|") && i + 1 < lines.Length && TableSepRe.IsMatch(lines[i + 1]))))
                        break;
                    paraLines.Add(t);
                    i++;
                }
                Paragraph pp = new Paragraph();
                pp.Margin = new Thickness(0, 2, 0, 8);
                pp.LineHeight = st.FontSize * st.LineHeight;
                ParseInlines(JoinSoft(paraLines), pp.Inlines, st);
                doc.Blocks.Add(pp);
            }
            return doc;
        }

        private static string JoinSoft(List<string> lines)
        {
            StringBuilder sb = new StringBuilder();
            foreach (string l in lines)
            {
                if (sb.Length > 0)
                {
                    char prev = sb[sb.Length - 1];
                    // no space between CJK lines, space otherwise
                    if (prev < 0x2E80) sb.Append(' ');
                }
                sb.Append(l);
            }
            return sb.ToString();
        }

        private static List<string> SplitRow(string line)
        {
            string s = line.Trim();
            if (s.StartsWith("|")) s = s.Substring(1);
            if (s.EndsWith("|")) s = s.Substring(0, s.Length - 1);
            List<string> cells = new List<string>();
            foreach (string c in s.Split('|')) cells.Add(c.Trim());
            return cells;
        }

        private static Table BuildTable(List<string> header, List<string> sep, List<List<string>> rows, MarkdownStyle st)
        {
            Table table = new Table();
            table.CellSpacing = 0;
            table.Margin = new Thickness(0, 4, 0, 10);
            Color gridColor = Color.FromArgb(55, st.Foreground.R, st.Foreground.G, st.Foreground.B);
            table.BorderBrush = new SolidColorBrush(gridColor);
            table.BorderThickness = new Thickness(1);
            int cols = header.Count;
            for (int c = 0; c < cols; c++) table.Columns.Add(new TableColumn());

            TableRowGroup group = new TableRowGroup();
            table.RowGroups.Add(group);

            TableRow headRow = new TableRow();
            headRow.Background = new SolidColorBrush(Color.FromArgb(22, st.Foreground.R, st.Foreground.G, st.Foreground.B));
            for (int c = 0; c < cols; c++)
            {
                TableCell cell = new TableCell();
                cell.BorderBrush = new SolidColorBrush(gridColor);
                cell.BorderThickness = new Thickness(0.5);
                cell.Padding = new Thickness(6, 4, 6, 4);
                Paragraph p = new Paragraph();
                p.Margin = new Thickness(0);
                p.FontWeight = FontWeights.Bold;
                p.LineHeight = st.FontSize * 1.5;
                p.TextAlignment = AlignOf(sep, c);
                ParseInlines(c < header.Count ? header[c] : "", p.Inlines, st);
                cell.Blocks.Add(p);
                headRow.Cells.Add(cell);
            }
            group.Rows.Add(headRow);

            foreach (List<string> row in rows)
            {
                TableRow tr = new TableRow();
                for (int c = 0; c < cols; c++)
                {
                    TableCell cell = new TableCell();
                    cell.BorderBrush = new SolidColorBrush(gridColor);
                    cell.BorderThickness = new Thickness(0.5);
                    cell.Padding = new Thickness(6, 4, 6, 4);
                    Paragraph p = new Paragraph();
                    p.Margin = new Thickness(0);
                    p.LineHeight = st.FontSize * 1.5;
                    p.TextAlignment = AlignOf(sep, c);
                    ParseInlines(c < row.Count ? row[c] : "", p.Inlines, st);
                    cell.Blocks.Add(p);
                    tr.Cells.Add(cell);
                }
                group.Rows.Add(tr);
            }
            return table;
        }

        private static TextAlignment AlignOf(List<string> sep, int c)
        {
            if (c >= sep.Count) return TextAlignment.Left;
            string s = sep[c];
            bool left = s.StartsWith(":");
            bool right = s.EndsWith(":");
            if (left && right) return TextAlignment.Center;
            if (right) return TextAlignment.Right;
            return TextAlignment.Left;
        }

        // ------------------------------------------------------------------
        // Inline parsing
        // ------------------------------------------------------------------
        public static void ParseInlines(string s, InlineCollection target, MarkdownStyle st)
        {
            if (string.IsNullOrEmpty(s)) return;
            StringBuilder plain = new StringBuilder();
            int i = 0;
            while (i < s.Length)
            {
                char c = s[i];

                // escape
                if (c == '\\' && i + 1 < s.Length && "\\`*_{}[]()#+-.!~|>".IndexOf(s[i + 1]) >= 0)
                {
                    plain.Append(s[i + 1]);
                    i += 2;
                    continue;
                }

                // inline code
                if (c == '`')
                {
                    int end = s.IndexOf('`', i + 1);
                    if (end > i + 1)
                    {
                        Flush(plain, target);
                        Run r = new Run(s.Substring(i + 1, end - i - 1));
                        r.FontFamily = new FontFamily("Consolas, Cascadia Mono, Courier New");
                        r.FontSize = st.FontSize * 0.88;
                        r.Background = new SolidColorBrush(Color.FromArgb(26, st.Foreground.R, st.Foreground.G, st.Foreground.B));
                        target.Add(r);
                        i = end + 1;
                        continue;
                    }
                }

                // image ![alt](url)
                if (c == '!' && i + 1 < s.Length && s[i + 1] == '[')
                {
                    int close = s.IndexOf(']', i + 2);
                    if (close > 0 && close + 1 < s.Length && s[close + 1] == '(')
                    {
                        int rp = s.IndexOf(')', close + 2);
                        if (rp > 0)
                        {
                            Flush(plain, target);
                            string alt = s.Substring(i + 2, close - i - 2);
                            target.Add(new Run("[图片" + (alt.Length > 0 ? ": " + alt : "") + "]"));
                            i = rp + 1;
                            continue;
                        }
                    }
                }

                // link [text](url)
                if (c == '[')
                {
                    int close = s.IndexOf(']', i + 1);
                    if (close > 0 && close + 1 < s.Length && s[close + 1] == '(')
                    {
                        int rp = s.IndexOf(')', close + 2);
                        if (rp > 0)
                        {
                            Flush(plain, target);
                            string text = s.Substring(i + 1, close - i - 1);
                            string url = s.Substring(close + 2, rp - close - 2).Trim();
                            target.Add(BuildLink(text, url, st));
                            i = rp + 1;
                            continue;
                        }
                    }
                }

                // autolink <http://...>
                if (c == '<')
                {
                    int gt = s.IndexOf('>', i + 1);
                    if (gt > i + 1)
                    {
                        string url = s.Substring(i + 1, gt - i - 1);
                        if (Regex.IsMatch(url, "^(https?://|mailto:)"))
                        {
                            Flush(plain, target);
                            target.Add(BuildLink(url, url, st));
                            i = gt + 1;
                            continue;
                        }
                    }
                }

                // bold ** / __
                if (c == '*' && i + 1 < s.Length && s[i + 1] == '*')
                {
                    int end = s.IndexOf("**", i + 2, StringComparison.Ordinal);
                    if (end > i + 2)
                    {
                        Flush(plain, target);
                        Bold b = new Bold();
                        ParseInlines(s.Substring(i + 2, end - i - 2), b.Inlines, st);
                        target.Add(b);
                        i = end + 2;
                        continue;
                    }
                }
                if (c == '_' && i + 1 < s.Length && s[i + 1] == '_')
                {
                    int end = s.IndexOf("__", i + 2, StringComparison.Ordinal);
                    if (end > i + 2)
                    {
                        Flush(plain, target);
                        Bold b = new Bold();
                        ParseInlines(s.Substring(i + 2, end - i - 2), b.Inlines, st);
                        target.Add(b);
                        i = end + 2;
                        continue;
                    }
                }

                // strikethrough ~~
                if (c == '~' && i + 1 < s.Length && s[i + 1] == '~')
                {
                    int end = s.IndexOf("~~", i + 2, StringComparison.Ordinal);
                    if (end > i + 2)
                    {
                        Flush(plain, target);
                        Span sp = new Span();
                        sp.TextDecorations = TextDecorations.Strikethrough;
                        ParseInlines(s.Substring(i + 2, end - i - 2), sp.Inlines, st);
                        target.Add(sp);
                        i = end + 2;
                        continue;
                    }
                }

                // italic * / _
                if (c == '*' && i + 1 < s.Length && s[i + 1] != ' ' && s[i + 1] != '*')
                {
                    int end = s.IndexOf('*', i + 2);
                    if (end > i + 1 && s[end - 1] != ' ')
                    {
                        Flush(plain, target);
                        Italic it = new Italic();
                        ParseInlines(s.Substring(i + 1, end - i - 1), it.Inlines, st);
                        target.Add(it);
                        i = end + 1;
                        continue;
                    }
                }
                if (c == '_' && i + 1 < s.Length && s[i + 1] != ' ' && s[i + 1] != '_' && (i == 0 || !char.IsLetterOrDigit(s[i - 1])))
                {
                    int end = s.IndexOf('_', i + 2);
                    if (end > i + 1 && s[end - 1] != ' ' && (end + 1 >= s.Length || !char.IsLetterOrDigit(s[end + 1])))
                    {
                        Flush(plain, target);
                        Italic it = new Italic();
                        ParseInlines(s.Substring(i + 1, end - i - 1), it.Inlines, st);
                        target.Add(it);
                        i = end + 1;
                        continue;
                    }
                }

                plain.Append(c);
                i++;
            }
            Flush(plain, target);
        }

        private static void Flush(StringBuilder plain, InlineCollection target)
        {
            if (plain.Length == 0) return;
            target.Add(new Run(plain.ToString()));
            plain.Length = 0;
        }

        private static Hyperlink BuildLink(string text, string url, MarkdownStyle st)
        {
            Hyperlink hl = new Hyperlink();
            hl.Inlines.Add(new Run(text));
            bool safe = Regex.IsMatch(url ?? "", "^(https?://|mailto:)", RegexOptions.IgnoreCase);
            bool dark = Luminance(st.Background) < 0.5;
            hl.Foreground = new SolidColorBrush(dark ? Color.FromRgb(0x93, 0xc5, 0xfd) : Color.FromRgb(0x25, 0x63, 0xeb));
            hl.TextDecorations = TextDecorations.Underline;
            hl.ToolTip = url;
            if (st.AllowLinks && safe)
            {
                hl.Cursor = System.Windows.Input.Cursors.Hand;
                hl.Click += delegate(object sender, RoutedEventArgs e)
                {
                    e.Handled = true;
                    if (st.OpenUrl != null) st.OpenUrl(url);
                };
            }
            else
            {
                hl.IsEnabled = false;
                hl.Focusable = false;
            }
            return hl;
        }

        private static double Luminance(Color c)
        {
            return (0.299 * c.R + 0.587 * c.G + 0.114 * c.B) / 255.0;
        }

        private static Color Blend(Color fg, Color bg, double alpha)
        {
            // fg at `alpha` over bg
            return Color.FromRgb(
                (byte)Math.Round(fg.R * alpha + bg.R * (1 - alpha)),
                (byte)Math.Round(fg.G * alpha + bg.G * (1 - alpha)),
                (byte)Math.Round(fg.B * alpha + bg.B * (1 - alpha)));
        }
    }
}
