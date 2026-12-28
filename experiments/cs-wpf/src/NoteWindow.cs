using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace EpWpf
{
    public class NoteWindow : Window
    {
        private readonly EpApp _app;
        public readonly Note Note;

        private Border _frame;
        private Grid _panel;
        private Grid _handle;
        private Border _handleBg;
        private StackPanel _handleStack;
        private TextBlock _handleDots;
        private TextBlock _handleTitle;
        private TextBlock _titleText;
        private FlowDocumentScrollViewer _preview;
        private TextBox _editor;
        private TextBlock _emptyHint;
        private Border _appearancePanel;
        private Slider _opacitySlider;
        private Slider _fontSlider;
        private TextBlock _opacityVal;
        private TextBlock _fontVal;
        private Button _btnMode;
        private Button _btnStyle;
        private Grid _grips;
        private readonly List<Button> _buttons = new List<Button>();
        private readonly List<Border> _swatches = new List<Border>();

        private DispatcherTimer _saveTimer;
        private bool _suppressEditor = false;
        private bool _suppressSliders = false;
        private bool _appearanceOpen = false;
        private bool _allowClose = false;

        private IntPtr _hwnd = IntPtr.Zero;
        private Color _fgColor = Color.FromRgb(0x1f, 0x29, 0x37);
        private Color _bgColor = Color.FromRgb(0xff, 0xfd, 0xf3);

        private Run _flashRun = null;
        private Paragraph _flashPara = null;
        private DispatcherTimer _flashTimer = null;

        private static readonly string[] SwatchColors = new string[] {
            "#fffdf3", "#ffffff", "#fef3c7", "#dcfce7", "#dbeafe", "#fce7f3", "#1e293b", "#111827"
        };

        public IntPtr Hwnd { get { return _hwnd; } }

        public NoteWindow(EpApp app, Note note)
        {
            _app = app;
            Note = note;

            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            ShowInTaskbar = false;
            Topmost = true;
            ShowActivated = false;
            Title = note.Title ?? "提词便签";
            UseLayoutRounding = true;
            SnapsToDevicePixels = true;

            BuildUi();
            RefreshMode();
            ApplyVisual();
            SyncAppearanceControls();

            SourceInitialized += OnSourceInitialized;
            PreviewKeyDown += OnPreviewKeyDown;
            _preview.MouseDoubleClick += delegate(object s, MouseButtonEventArgs e)
            {
                if (Note.Mode == "preview" && e.ClickCount == 2 && _preview.Selection != null && _preview.Selection.IsEmpty)
                {
                    ToggleMode();
                    e.Handled = true;
                }
            };
        }

        // ------------------------------------------------------------------
        // UI construction
        // ------------------------------------------------------------------
        private static ControlTemplate FlatButtonTemplate()
        {
            ControlTemplate tpl = new ControlTemplate(typeof(Button));
            FrameworkElementFactory bd = new FrameworkElementFactory(typeof(Border));
            bd.Name = "bd";
            bd.SetValue(Border.BackgroundProperty, Brushes.Transparent);
            bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(4));
            bd.SetValue(Border.PaddingProperty, new Thickness(5, 2, 5, 2));
            FrameworkElementFactory cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(ContentPresenter.VerticalAlignmentProperty, VerticalAlignment.Center);
            bd.AppendChild(cp);
            tpl.VisualTree = bd;
            Trigger hover = new Trigger();
            hover.Property = UIElement.IsMouseOverProperty;
            hover.Value = true;
            hover.Setters.Add(new Setter(Border.BackgroundProperty, new SolidColorBrush(Color.FromArgb(36, 0, 0, 0)), "bd"));
            tpl.Triggers.Add(hover);
            return tpl;
        }

        private Button MakeButton(string text, string tip, RoutedEventHandler onClick)
        {
            Button b = new Button();
            b.Content = text;
            b.ToolTip = tip;
            b.Template = FlatButtonTemplate();
            b.BorderThickness = new Thickness(0);
            b.Background = Brushes.Transparent;
            b.Cursor = Cursors.Hand;
            b.FontSize = 12;
            b.FontFamily = new FontFamily("Segoe UI Emoji, Microsoft YaHei UI");
            b.Focusable = false;
            b.Margin = new Thickness(1, 0, 1, 0);
            b.Click += onClick;
            _buttons.Add(b);
            return b;
        }

        private void BuildUi()
        {
            Grid root = new Grid();
            root.Background = Brushes.Transparent;

            _frame = new Border();
            _frame.CornerRadius = new CornerRadius(10);
            _frame.BorderThickness = new Thickness(1);
            _frame.BorderBrush = new SolidColorBrush(Color.FromArgb(36, 0, 0, 0));
            _frame.Background = Brushes.Transparent;
            _frame.ClipToBounds = true;
            root.Children.Add(_frame);

            // ---------------- expanded panel ----------------
            _panel = new Grid();
            _panel.RowDefinitions.Add(new RowDefinition { Height = new GridLength(34) });
            _panel.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            _frame.Child = _panel;

            // toolbar
            Border toolbar = new Border();
            toolbar.Background = Brushes.Transparent;
            Grid.SetRow(toolbar, 0);
            _panel.Children.Add(toolbar);

            Grid tbGrid = new Grid();
            tbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            tbGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            toolbar.Child = tbGrid;

            Border dragZone = new Border();
            dragZone.Background = Brushes.Transparent;
            dragZone.Cursor = Cursors.SizeAll;
            dragZone.Margin = new Thickness(10, 0, 0, 0);
            dragZone.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e)
            {
                if (e.ButtonState == MouseButtonState.Pressed)
                {
                    _app.StartDrag(Note);
                    e.Handled = true;
                }
            };
            Grid.SetColumn(dragZone, 0);
            tbGrid.Children.Add(dragZone);

            StackPanel titleRow = new StackPanel();
            titleRow.Orientation = Orientation.Horizontal;
            titleRow.VerticalAlignment = VerticalAlignment.Center;
            dragZone.Child = titleRow;
            Ellipse dot = new Ellipse();
            dot.Width = 8; dot.Height = 8;
            dot.Fill = new SolidColorBrush(Color.FromRgb(0x25, 0x63, 0xeb));
            dot.VerticalAlignment = VerticalAlignment.Center;
            titleRow.Children.Add(dot);
            _titleText = new TextBlock();
            _titleText.FontSize = 13;
            _titleText.FontWeight = FontWeights.SemiBold;
            _titleText.VerticalAlignment = VerticalAlignment.Center;
            _titleText.Margin = new Thickness(6, 0, 0, 0);
            _titleText.TextTrimming = TextTrimming.CharacterEllipsis;
            _titleText.Text = Note.Title;
            titleRow.Children.Add(_titleText);

            StackPanel btns = new StackPanel();
            btns.Orientation = Orientation.Horizontal;
            btns.VerticalAlignment = VerticalAlignment.Center;
            btns.Margin = new Thickness(0, 0, 6, 0);
            Grid.SetColumn(btns, 1);
            tbGrid.Children.Add(btns);

            _btnMode = MakeButton("✎ 编辑", "切换 编辑 / 预览 (Ctrl+E)", delegate { ToggleMode(); });
            btns.Children.Add(_btnMode);
            _btnStyle = MakeButton("🎨", "外观与颜色（背景、透明度、字号）", delegate { ToggleAppearance(); });
            btns.Children.Add(_btnStyle);
            btns.Children.Add(MakeButton("＋", "新建便签 (Ctrl+Alt+N)", delegate { _app.CreateNote(); }));
            btns.Children.Add(MakeButton("▤", "收起为边缘细条", delegate { _app.CollapseFromUi(Note); }));
            btns.Children.Add(MakeButton("⋯", "更多", delegate { ShowMoreMenu(); }));

            // content area
            Grid content = new Grid();
            Grid.SetRow(content, 1);
            _panel.Children.Add(content);

            _preview = new FlowDocumentScrollViewer();
            _preview.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            _preview.HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled;
            _preview.IsToolBarVisible = false;
            _preview.Background = Brushes.Transparent;
            _preview.BorderThickness = new Thickness(0);
            _preview.Padding = new Thickness(14, 4, 14, 12);
            _preview.Focusable = true;
            _preview.Document = new FlowDocument();
            content.Children.Add(_preview);

            _editor = new TextBox();
            _editor.AcceptsReturn = true;
            _editor.AcceptsTab = true;
            _editor.TextWrapping = TextWrapping.Wrap;
            _editor.VerticalScrollBarVisibility = ScrollBarVisibility.Auto;
            _editor.HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled;
            _editor.Background = Brushes.Transparent;
            _editor.BorderThickness = new Thickness(0);
            _editor.Padding = new Thickness(14, 6, 14, 12);
            _editor.FontFamily = new FontFamily("Microsoft YaHei UI, Segoe UI");
            _editor.Visibility = Visibility.Collapsed;
            _editor.TextChanged += OnEditorTextChanged;
            content.Children.Add(_editor);

            _emptyHint = new TextBlock();
            _emptyHint.Text = "这张便签还是空的，点击 ✎ 开始输入";
            _emptyHint.HorizontalAlignment = HorizontalAlignment.Center;
            _emptyHint.VerticalAlignment = VerticalAlignment.Center;
            _emptyHint.FontSize = 13;
            _emptyHint.Opacity = 0.55;
            _emptyHint.IsHitTestVisible = false;
            _emptyHint.Visibility = Visibility.Collapsed;
            content.Children.Add(_emptyHint);

            BuildAppearancePanel();
            content.Children.Add(_appearancePanel);

            _saveTimer = new DispatcherTimer();
            _saveTimer.Interval = TimeSpan.FromMilliseconds(400);
            _saveTimer.Tick += delegate
            {
                _saveTimer.Stop();
                _app.SaveNote(Note);
            };

            // ---------------- collapsed handle ----------------
            _handle = new Grid();
            _handle.Visibility = Visibility.Collapsed;
            _frame.Child = _panel; // (replaced below when collapsed)

            _handleBg = new Border();
            _handleBg.CornerRadius = new CornerRadius(4);
            _handleBg.Background = new SolidColorBrush(Color.FromRgb(0x25, 0x63, 0xeb));
            _handle.Children.Add(_handleBg);
            _handleStack = new StackPanel();
            _handleStack.HorizontalAlignment = HorizontalAlignment.Center;
            _handleStack.VerticalAlignment = VerticalAlignment.Center;
            _handleBg.Child = _handleStack;
            _handleDots = new TextBlock();
            _handleDots.Text = "⋮⋮";
            _handleDots.Foreground = Brushes.White;
            _handleDots.FontSize = 10;
            _handleDots.HorizontalAlignment = HorizontalAlignment.Center;
            _handleStack.Children.Add(_handleDots);
            _handleTitle = new TextBlock();
            _handleTitle.Text = Note.Title;
            _handleTitle.Foreground = Brushes.White;
            _handleTitle.FontSize = 11;
            _handleTitle.Margin = new Thickness(2);
            _handleTitle.TextTrimming = TextTrimming.CharacterEllipsis;
            _handleTitle.HorizontalAlignment = HorizontalAlignment.Center;
            _handleStack.Children.Add(_handleTitle);

            // ---------------- resize grips ----------------
            _grips = new Grid();
            _grips.Background = Brushes.Transparent;
            Panel.SetZIndex(_grips, 50);
            root.Children.Add(_grips);
            AddGrip(HorizontalAlignment.Left, VerticalAlignment.Stretch, 5, double.NaN, 0, 0, 0, 0, Cursors.SizeWE, "w");
            AddGrip(HorizontalAlignment.Right, VerticalAlignment.Stretch, 5, double.NaN, 0, 0, 0, 0, Cursors.SizeWE, "e");
            AddGrip(HorizontalAlignment.Stretch, VerticalAlignment.Top, double.NaN, 5, 0, 0, 0, 0, Cursors.SizeNS, "n");
            AddGrip(HorizontalAlignment.Stretch, VerticalAlignment.Bottom, double.NaN, 5, 0, 0, 0, 0, Cursors.SizeNS, "s");
            AddGrip(HorizontalAlignment.Left, VerticalAlignment.Top, 12, 12, 0, 0, 0, 0, Cursors.SizeNWSE, "nw");
            AddGrip(HorizontalAlignment.Right, VerticalAlignment.Top, 12, 12, 0, 0, 0, 0, Cursors.SizeNESW, "ne");
            AddGrip(HorizontalAlignment.Left, VerticalAlignment.Bottom, 12, 12, 0, 0, 0, 0, Cursors.SizeNESW, "sw");
            AddGrip(HorizontalAlignment.Right, VerticalAlignment.Bottom, 12, 12, 0, 0, 0, 0, Cursors.SizeNWSE, "se");

            Content = root;
        }

        private void AddGrip(HorizontalAlignment ha, VerticalAlignment va, double width, double height, double ml, double mt, double mr, double mb, Cursor cursor, string dir)
        {
            Border g = new Border();
            g.Background = Brushes.Transparent;
            g.HorizontalAlignment = ha;
            g.VerticalAlignment = va;
            if (!double.IsNaN(width)) g.Width = width;
            if (!double.IsNaN(height)) g.Height = height;
            g.Margin = new Thickness(ml, mt, mr, mb);
            g.Cursor = cursor;
            g.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e)
            {
                if (e.ButtonState == MouseButtonState.Pressed)
                {
                    _app.StartResize(Note, dir);
                    e.Handled = true;
                }
            };
            _grips.Children.Add(g);
        }

        private void BuildAppearancePanel()
        {
            _appearancePanel = new Border();
            _appearancePanel.CornerRadius = new CornerRadius(8);
            _appearancePanel.Background = new SolidColorBrush(Color.FromArgb(245, 255, 255, 255));
            _appearancePanel.BorderBrush = new SolidColorBrush(Color.FromArgb(40, 0, 0, 0));
            _appearancePanel.BorderThickness = new Thickness(1);
            _appearancePanel.Margin = new Thickness(8, 0, 8, 8);
            _appearancePanel.Padding = new Thickness(10, 8, 10, 8);
            _appearancePanel.HorizontalAlignment = HorizontalAlignment.Stretch;
            _appearancePanel.VerticalAlignment = VerticalAlignment.Bottom;
            _appearancePanel.Visibility = Visibility.Collapsed;

            StackPanel sp = new StackPanel();
            _appearancePanel.Child = sp;

            // opacity row
            Grid row1 = new Grid();
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(70) });
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row1.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(40) });
            TextBlock l1 = new TextBlock();
            l1.Text = "背景透明度";
            l1.FontSize = 12;
            l1.Foreground = new SolidColorBrush(Color.FromRgb(0x37, 0x41, 0x51));
            l1.VerticalAlignment = VerticalAlignment.Center;
            row1.Children.Add(l1);
            _opacitySlider = new Slider();
            _opacitySlider.Minimum = 0; _opacitySlider.Maximum = 100;
            _opacitySlider.VerticalAlignment = VerticalAlignment.Center;
            _opacitySlider.ValueChanged += delegate
            {
                if (_suppressSliders) return;
                Note.Opacity = Math.Round(_opacitySlider.Value) / 100.0;
                _opacityVal.Text = ((int)Math.Round(_opacitySlider.Value)) + "%";
                ApplyVisual();
                _app.SaveNote(Note);
            };
            Grid.SetColumn(_opacitySlider, 1);
            row1.Children.Add(_opacitySlider);
            _opacityVal = new TextBlock();
            _opacityVal.FontSize = 12;
            _opacityVal.Foreground = new SolidColorBrush(Color.FromRgb(0x37, 0x41, 0x51));
            _opacityVal.VerticalAlignment = VerticalAlignment.Center;
            _opacityVal.TextAlignment = TextAlignment.Right;
            Grid.SetColumn(_opacityVal, 2);
            row1.Children.Add(_opacityVal);
            sp.Children.Add(row1);

            // font size row
            Grid row2 = new Grid();
            row2.Margin = new Thickness(0, 4, 0, 0);
            row2.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(70) });
            row2.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row2.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(40) });
            TextBlock l2 = new TextBlock();
            l2.Text = "字号";
            l2.FontSize = 12;
            l2.Foreground = new SolidColorBrush(Color.FromRgb(0x37, 0x41, 0x51));
            l2.VerticalAlignment = VerticalAlignment.Center;
            row2.Children.Add(l2);
            _fontSlider = new Slider();
            _fontSlider.Minimum = 12; _fontSlider.Maximum = 40;
            _fontSlider.VerticalAlignment = VerticalAlignment.Center;
            _fontSlider.ValueChanged += delegate
            {
                if (_suppressSliders) return;
                Note.FontSize = Math.Round(_fontSlider.Value);
                _fontVal.Text = ((int)Math.Round(_fontSlider.Value)) + "px";
                ApplyVisual();
                _app.SaveNote(Note);
            };
            Grid.SetColumn(_fontSlider, 1);
            row2.Children.Add(_fontSlider);
            _fontVal = new TextBlock();
            _fontVal.FontSize = 12;
            _fontVal.Foreground = new SolidColorBrush(Color.FromRgb(0x37, 0x41, 0x51));
            _fontVal.VerticalAlignment = VerticalAlignment.Center;
            _fontVal.TextAlignment = TextAlignment.Right;
            Grid.SetColumn(_fontVal, 2);
            row2.Children.Add(_fontVal);
            sp.Children.Add(row2);

            // swatches row
            StackPanel row3 = new StackPanel();
            row3.Orientation = Orientation.Horizontal;
            row3.Margin = new Thickness(0, 6, 0, 0);
            TextBlock l3 = new TextBlock();
            l3.Text = "背景颜色";
            l3.FontSize = 12;
            l3.Width = 70;
            l3.Foreground = new SolidColorBrush(Color.FromRgb(0x37, 0x41, 0x51));
            l3.VerticalAlignment = VerticalAlignment.Center;
            row3.Children.Add(l3);
            foreach (string hex in SwatchColors)
            {
                string colorHex = hex;
                Border sw = new Border();
                sw.Width = 20; sw.Height = 20;
                sw.CornerRadius = new CornerRadius(4);
                sw.Margin = new Thickness(0, 0, 4, 0);
                sw.Background = new SolidColorBrush(ParseHex(colorHex, Colors.White));
                sw.BorderBrush = new SolidColorBrush(Color.FromArgb(60, 0, 0, 0));
                sw.BorderThickness = new Thickness(1);
                sw.Cursor = Cursors.Hand;
                sw.Tag = colorHex;
                sw.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e)
                {
                    Border b = (Border)s;
                    Note.BgColor = (string)b.Tag;
                    ApplyVisual();
                    _app.SaveNote(Note);
                    e.Handled = true;
                };
                _swatches.Add(sw);
                row3.Children.Add(sw);
            }
            sp.Children.Add(row3);
        }

        private void ShowMoreMenu()
        {
            ContextMenu menu = new ContextMenu();
            MenuItem miDelete = new MenuItem();
            miDelete.Header = "删除便签…";
            miDelete.Click += delegate
            {
                MessageBoxResult res = MessageBox.Show(this, "确定删除「" + (Note.Title ?? "未命名便签") + "」吗？\n内容将永久删除，无法恢复。", "删除便签", MessageBoxButton.OKCancel, MessageBoxImage.Warning);
                if (res == MessageBoxResult.OK) _app.RemoveNote(Note);
            };
            menu.Items.Add(miDelete);
            MenuItem miDir = new MenuItem();
            miDir.Header = "打开数据文件夹";
            miDir.Click += delegate { _app.OpenDataDir(); };
            menu.Items.Add(miDir);
            menu.Items.Add(new Separator());
            MenuItem miQuit = new MenuItem();
            miQuit.Header = "退出";
            miQuit.Click += delegate { _app.Quit(); };
            menu.Items.Add(miQuit);
            menu.PlacementTarget = _btnStyle;
            menu.IsOpen = true;
        }

        // ------------------------------------------------------------------
        // Window events
        // ------------------------------------------------------------------
        private void OnSourceInitialized(object sender, EventArgs e)
        {
            _hwnd = new WindowInteropHelper(this).Handle;
            if (Note.ContentProtection)
            {
                Native.SetWindowDisplayAffinity(_hwnd, Native.WDA_EXCLUDEFROMCAPTURE);
            }
            _app.ApplyGeometry(Note);
        }

        private void OnPreviewKeyDown(object sender, KeyEventArgs e)
        {
            bool ctrl = (Keyboard.Modifiers & ModifierKeys.Control) == ModifierKeys.Control;
            if (ctrl && e.Key == Key.E)
            {
                ToggleMode();
                e.Handled = true;
            }
            else if (ctrl && e.Key == Key.F)
            {
                // simple find: switch to edit mode where TextBox search is available via Ctrl+F? keep simple: open edit
                if (Note.Mode == "preview") { ToggleMode(); }
                e.Handled = true;
            }
            else if (e.Key == Key.Escape)
            {
                if (_appearanceOpen) { ToggleAppearance(); e.Handled = true; }
            }
        }

        protected override void OnClosing(CancelEventArgs e)
        {
            if (!_app.Quitting && !_allowClose)
            {
                e.Cancel = true;
                Hide();
            }
            base.OnClosing(e);
        }

        public void ForceClose()
        {
            _allowClose = true;
            try { Close(); } catch { }
        }

        // ------------------------------------------------------------------
        // Mode / content
        // ------------------------------------------------------------------
        private void ToggleMode()
        {
            if (Note.Mode == "edit")
            {
                CommitEditor();
                Note.Mode = "preview";
                Note.Editing = false;
            }
            else
            {
                Note.Mode = "edit";
                Note.Editing = true;
                _app.ClearLeave(Note);
            }
            _app.SaveNote(Note);
            RefreshMode();
        }

        private void CommitEditor()
        {
            if (_editor.Text != Note.Content)
            {
                Note.Content = _editor.Text ?? "";
                string derived = NoteFormat.DeriveTitle(Note.Content);
                if (derived.Length > 0) Note.Title = derived;
            }
        }

        public void RefreshMode()
        {
            bool edit = Note.Mode == "edit";
            if (edit)
            {
                _suppressEditor = true;
                _editor.Text = Note.Content ?? "";
                _suppressEditor = false;
                _editor.Visibility = Visibility.Visible;
                _preview.Visibility = Visibility.Collapsed;
                _btnMode.Content = "👁 预览";
                _app.ClearLeave(Note);
            }
            else
            {
                _editor.Visibility = Visibility.Collapsed;
                _preview.Visibility = Visibility.Visible;
                _btnMode.Content = "✎ 编辑";
                RenderPreview();
            }
            _titleText.Text = Note.Title;
            _handleTitle.Text = Note.Title;
            UpdateEmptyHint();
        }

        private void UpdateEmptyHint()
        {
            bool empty = string.IsNullOrEmpty((Note.Content ?? "").Trim());
            _emptyHint.Visibility = (empty && Note.Mode == "preview") ? Visibility.Visible : Visibility.Collapsed;
        }

        private void OnEditorTextChanged(object sender, TextChangedEventArgs e)
        {
            if (_suppressEditor) return;
            Note.Content = _editor.Text ?? "";
            string derived = NoteFormat.DeriveTitle(Note.Content);
            if (derived.Length > 0)
            {
                Note.Title = derived;
                _titleText.Text = derived;
                _handleTitle.Text = derived;
            }
            UpdateEmptyHint();
            _saveTimer.Stop();
            _saveTimer.Start();
        }

        public void RenderPreview()
        {
            MarkdownStyle st = new MarkdownStyle();
            st.FontSize = Note.FontSize;
            st.LineHeight = Note.LineHeight;
            st.Foreground = _fgColor;
            st.Background = _bgColor;
            st.AllowLinks = Note.AllowLinks;
            st.OpenUrl = delegate(string url) { _app.OpenExternal(url); };
            FlowDocument doc = MarkdownRenderer.Render(Note.Content, st);
            doc.Foreground = new SolidColorBrush(_fgColor);
            doc.FontSize = Note.FontSize;
            doc.LineHeight = Note.FontSize * Note.LineHeight;
            _preview.Document = doc;
            UpdateEmptyHint();
        }

        // ------------------------------------------------------------------
        // Visuals
        // ------------------------------------------------------------------
        public void ApplyVisual()
        {
            Color bg = ParseHex(Note.BgColor, Color.FromRgb(0xff, 0xfd, 0xf3));
            double lum = (0.299 * bg.R + 0.587 * bg.G + 0.114 * bg.B) / 255.0;
            Color fg;
            if (Note.TextMode == "dark") fg = Color.FromRgb(0x11, 0x18, 0x27);
            else if (Note.TextMode == "light") fg = Color.FromRgb(0xf9, 0xfa, 0xfb);
            else fg = lum < 0.5 ? Color.FromRgb(0xf3, 0xf4, 0xf6) : Color.FromRgb(0x1f, 0x29, 0x37);
            _fgColor = fg;
            _bgColor = bg;

            bool collapsed = IsCollapsedState();
            if (!collapsed)
            {
                byte a = (byte)Math.Round(Clamp(Note.Opacity, 0, 1) * 255);
                _frame.Background = new SolidColorBrush(Color.FromArgb(a, bg.R, bg.G, bg.B));
            }
            _frame.BorderBrush = new SolidColorBrush(Color.FromArgb(36, fg.R, fg.G, fg.B));

            SolidColorBrush fgBrush = new SolidColorBrush(fg);
            _titleText.Foreground = fgBrush;
            _preview.Foreground = fgBrush;
            _editor.Foreground = fgBrush;
            _editor.CaretBrush = fgBrush;
            _editor.FontSize = Note.FontSize;
            _emptyHint.Foreground = fgBrush;
            foreach (Button b in _buttons) b.Foreground = fgBrush;
            if (_preview.Document != null)
            {
                _preview.Document.Foreground = fgBrush;
                _preview.Document.FontSize = Note.FontSize;
                _preview.Document.LineHeight = Note.FontSize * Note.LineHeight;
            }
            _handleBg.Background = new SolidColorBrush(ParseHex(Note.HandleColor, Color.FromRgb(0x25, 0x63, 0xeb)));
            if (_flashRun != null)
            {
                // keep flash visible on top of new foreground
            }
            if (Note.Mode == "preview" && _preview.Document != null && _preview.Visibility == Visibility.Visible)
            {
                // re-render with new colors so links/code/quote colors follow
                if (_flashRun == null) RenderPreview();
            }
        }

        private bool IsCollapsedState()
        {
            return Note.Edge != null && !Note.Expanded && !Note.Pinned && Note.AutoHide;
        }

        public void SetCollapsedVisual(bool collapsed)
        {
            if (collapsed)
            {
                _panel.Visibility = Visibility.Collapsed;
                _handle.Visibility = Visibility.Visible;
                _grips.Visibility = Visibility.Collapsed;
                _frame.Child = _handle;
                _frame.CornerRadius = new CornerRadius(4);
                _frame.BorderThickness = new Thickness(0);
                _frame.Background = new SolidColorBrush(ParseHex(Note.HandleColor, Color.FromRgb(0x25, 0x63, 0xeb)));
                bool side = Note.Edge == "left" || Note.Edge == "right";
                _handleStack.Orientation = side ? Orientation.Vertical : Orientation.Horizontal;
                _handleTitle.LayoutTransform = side ? (Transform)new RotateTransform(90) : Transform.Identity;
                _handleTitle.Visibility = Note.HideHandleTitle ? Visibility.Collapsed : Visibility.Visible;
                _handleDots.Text = side ? "⋮" : "⋮⋮";
                _handleTitle.Text = Note.Title;
            }
            else
            {
                _handle.Visibility = Visibility.Collapsed;
                _panel.Visibility = Visibility.Visible;
                _grips.Visibility = Visibility.Visible;
                _frame.Child = _panel;
                _frame.CornerRadius = new CornerRadius(10);
                _frame.BorderThickness = new Thickness(1);
                ApplyVisual();
            }
        }

        public void ToggleAppearance()
        {
            _appearanceOpen = !_appearanceOpen;
            _appearancePanel.Visibility = _appearanceOpen ? Visibility.Visible : Visibility.Collapsed;
            if (_appearanceOpen) SyncAppearanceControls();
        }

        private void SyncAppearanceControls()
        {
            _suppressSliders = true;
            _opacitySlider.Value = Math.Round(Clamp(Note.Opacity, 0, 1) * 100);
            _opacityVal.Text = ((int)Math.Round(_opacitySlider.Value)) + "%";
            _fontSlider.Value = Math.Round(Clamp(Note.FontSize, 12, 40));
            _fontVal.Text = ((int)Math.Round(_fontSlider.Value)) + "px";
            _suppressSliders = false;
        }

        // ------------------------------------------------------------------
        // Focus / highlight command (from local API)
        // ------------------------------------------------------------------
        public void FlashFocus(string text, int occurrence, int highlightMs)
        {
            if (string.IsNullOrEmpty(text)) return;
            if (Note.Mode != "preview")
            {
                Note.Mode = "preview";
                Note.Editing = false;
                _app.SaveNote(Note);
                RefreshMode();
            }
            ClearFlash();
            if (_preview.Document == null) return;
            int remaining = occurrence;
            Run foundRun = null;
            InlineCollection foundCol = null;
            Paragraph foundPara = null;
            int matchIdx = -1;
            foreach (Paragraph p in EnumerateParagraphs(_preview.Document))
            {
                if (SearchInlines(p.Inlines, text, ref remaining, out foundRun, out foundCol))
                {
                    foundPara = p;
                    matchIdx = foundRun.Text.IndexOf(text, StringComparison.OrdinalIgnoreCase);
                    break;
                }
            }
            if (foundRun == null || foundCol == null || foundPara == null || matchIdx < 0) return;

            string before = foundRun.Text.Substring(0, matchIdx);
            string match = foundRun.Text.Substring(matchIdx, text.Length);
            string after = foundRun.Text.Substring(matchIdx + text.Length);

            if (before.Length > 0) foundCol.InsertBefore(foundRun, CloneRun(foundRun, before));
            if (after.Length > 0) foundCol.InsertAfter(foundRun, CloneRun(foundRun, after));
            Run matchRun = CloneRun(foundRun, match);
            foundCol.InsertBefore(foundRun, matchRun);
            foundCol.Remove(foundRun);

            matchRun.Background = new SolidColorBrush(Color.FromRgb(0xff, 0xe6, 0x78));
            matchRun.Foreground = new SolidColorBrush(Color.FromRgb(0x11, 0x18, 0x27));
            _flashRun = matchRun;
            _flashPara = foundPara;

            _flashTimer = new DispatcherTimer();
            _flashTimer.Interval = TimeSpan.FromMilliseconds(highlightMs);
            _flashTimer.Tick += delegate
            {
                _flashTimer.Stop();
                ClearFlash();
            };
            _flashTimer.Start();
            try { foundPara.BringIntoView(); } catch { }
        }

        private void ClearFlash()
        {
            if (_flashTimer != null) { try { _flashTimer.Stop(); } catch { } _flashTimer = null; }
            if (_flashRun != null)
            {
                try
                {
                    _flashRun.ClearValue(TextElement.BackgroundProperty);
                    _flashRun.ClearValue(TextElement.ForegroundProperty);
                }
                catch { }
                _flashRun = null;
                _flashPara = null;
            }
        }

        private static Run CloneRun(Run src, string text)
        {
            Run r = new Run(text);
            r.FontFamily = src.FontFamily;
            r.FontSize = src.FontSize;
            r.FontWeight = src.FontWeight;
            r.FontStyle = src.FontStyle;
            if (src.TextDecorations != null) r.TextDecorations = src.TextDecorations;
            return r;
        }

        private static bool SearchInlines(InlineCollection col, string text, ref int remaining, out Run foundRun, out InlineCollection foundCol)
        {
            foundRun = null;
            foundCol = null;
            foreach (Inline inl in col)
            {
                Run r = inl as Run;
                if (r != null && r.Background == null && r.Text != null && r.Text.IndexOf(text, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    remaining--;
                    if (remaining <= 0)
                    {
                        foundRun = r;
                        foundCol = col;
                        return true;
                    }
                    continue;
                }
                Span sp = inl as Span;
                if (sp != null && sp.Inlines != null && sp.Inlines.Count > 0)
                {
                    if (SearchInlines(sp.Inlines, text, ref remaining, out foundRun, out foundCol)) return true;
                }
            }
            return false;
        }

        private static IEnumerable<Paragraph> EnumerateParagraphs(FlowDocument doc)
        {
            foreach (Block b in doc.Blocks)
            {
                Paragraph p = b as Paragraph;
                if (p != null) { yield return p; continue; }
                Table t = b as Table;
                if (t != null)
                {
                    foreach (TableRowGroup g in t.RowGroups)
                        foreach (TableRow row in g.Rows)
                            foreach (TableCell cell in row.Cells)
                                foreach (Block cb in cell.Blocks)
                                {
                                    Paragraph cp = cb as Paragraph;
                                    if (cp != null) yield return cp;
                                }
                }
            }
        }

        // ------------------------------------------------------------------
        // helpers
        // ------------------------------------------------------------------
        public static Color ParseHex(string hex, Color fallback)
        {
            if (string.IsNullOrEmpty(hex) || hex.Length != 7 || hex[0] != '#') return fallback;
            try
            {
                int v = int.Parse(hex.Substring(1), System.Globalization.NumberStyles.HexNumber);
                return Color.FromRgb((byte)((v >> 16) & 0xff), (byte)((v >> 8) & 0xff), (byte)(v & 0xff));
            }
            catch { return fallback; }
        }

        private static double Clamp(double v, double min, double max)
        {
            if (double.IsNaN(v)) return min;
            return Math.Min(max, Math.Max(min, v));
        }
    }
}
