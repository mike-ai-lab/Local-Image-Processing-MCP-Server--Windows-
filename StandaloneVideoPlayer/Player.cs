// Standalone Video Player — Phase 2 (Library Panel)
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;

using WpfApp     = System.Windows.Application;
using WpfBrushes = System.Windows.Media.Brushes;
using WpfColor   = System.Windows.Media.Color;
using WpfCursors = System.Windows.Input.Cursors;
using WpfOri     = System.Windows.Controls.Orientation;
using WpfMsgBox  = System.Windows.MessageBox;
using WpfFormats = System.Windows.DataFormats;
using WpfHAlign  = System.Windows.HorizontalAlignment;
using WpfVAlign  = System.Windows.VerticalAlignment;
using WpfKeyArgs = System.Windows.Input.KeyEventArgs;
using WpfButton  = System.Windows.Controls.Button;

// ─────────────────────────────────────────────────────────────
//  Library data model
// ─────────────────────────────────────────────────────────────
public sealed class LibraryEntry
{
    public string Path       { get; set; } = "";
    public string Title      { get; set; } = "";
    public double Duration   { get; set; }
    public string LastPlayed { get; set; } = "";
    public double LastPos    { get; set; }
}

// ─────────────────────────────────────────────────────────────
//  Entry point
// ─────────────────────────────────────────────────────────────
public static class Program
{
    [STAThread]
    public static void Main() => new WpfApp().Run(new PlayerWindow());
}

// ─────────────────────────────────────────────────────────────
//  Main window
// ─────────────────────────────────────────────────────────────
public sealed class PlayerWindow : Window
{
    // ── Audio extensions ──────────────────────────────────────
    private static readonly HashSet<string> AudioExts =
        new(StringComparer.OrdinalIgnoreCase)
        { ".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg", ".wma", ".opus" };

    // ── Playback ──────────────────────────────────────────────
    private readonly MediaPlayer _player = new();
    private readonly System.Windows.Shapes.Rectangle _videoRect = new();
    private VideoDrawing? _videoDrawing;   // kept as field so we can update Rect after open
    private bool   _playing;
    private bool   _hasSource;
    private bool   _muted;
    private double _savedVol = 1.0;

    // ── Color correction ──────────────────────────────────────
    private readonly ColorCorrectionEffect _colorFx = new();
    private Border?    _colorPanel;
    private TextBlock? _colorLog;          // on-screen log line inside the panel

    // ── Custom seek bar ───────────────────────────────────────
    private readonly Grid   _seekOuter       = new();
    private readonly Border _seekRail        = new();
    private readonly Border _seekFilled      = new();
    private readonly Border _seekPreview     = new();
    private readonly System.Windows.Shapes.Ellipse _seekThumb = new();
    private readonly Border    _seekTooltip     = new();
    private readonly TextBlock _seekTooltipText = new();

    private bool   _seekActive;
    private double _seekDur;
    private bool   _seekWasPlaying;
    private double _seekTargetRatio;
    private bool   _seekPending;
    private DateTime _seekLastDispatchUtc = DateTime.MinValue;
    private double _seekReleaseRatio;
    private readonly DispatcherTimer _seekDispatch = new() { Interval = TimeSpan.FromMilliseconds(50) };
    private readonly DispatcherTimer _seekFinalize = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private bool   _seekFinalizing;

    // ── Volume slider ─────────────────────────────────────────
    private readonly Slider _vol = new();

    // ── Overlay UI ────────────────────────────────────────────
    private readonly Grid      _overlay  = new();
    private readonly TextBlock _elapsed  = new();
    private readonly TextBlock _dur      = new();
    private readonly System.Windows.Shapes.Path _playIcon = new();
    private readonly TextBlock _volIcon  = new();
    private readonly TextBlock _hint     = new();

    // ── Music mode UI ─────────────────────────────────────────
    private readonly Grid      _musicView      = new();      // shown when audio is playing
    private readonly Border    _albumArtBox    = new();
    private readonly TextBlock _musicTitle     = new();
    private readonly TextBlock _musicArtist    = new();
    private readonly TextBlock _musicGenre     = new();

    // ── Library panel ─────────────────────────────────────────
    private readonly Grid      _libPanel      = new();       // the sliding panel
    private readonly Border    _libBg         = new();       // translucent background
    private readonly StackPanel _videoList    = new();
    private readonly StackPanel _musicList    = new();
    private bool _libOpen;
    private bool _libExpanded;
    private WpfButton? _videoTabBtn;
    private WpfButton? _musicTabBtn;
    private bool _videoTabActive = true;

    // Panel width constants
    private const double PanelNarrow  = 320;
    private const double PanelExpanded = 0; // computed as half of window

    // ── Library data ──────────────────────────────────────────
    private List<LibraryEntry> _videoLib = new();
    private List<LibraryEntry> _musicLib = new();
    private string? _currentPath;

    // ── Root layout ───────────────────────────────────────────
    // We use a single Grid where Column 0 = library (optional), Column 1 = video
    private readonly Grid _rootGrid = new();

    // ── Timers ────────────────────────────────────────────────
    private readonly DispatcherTimer _tick      = new() { Interval = TimeSpan.FromMilliseconds(150) };
    private readonly DispatcherTimer _hide      = new() { Interval = TimeSpan.FromSeconds(3) };
    private readonly DispatcherTimer _autoPlay  = new() { Interval = TimeSpan.FromMilliseconds(80) };
    private int _autoPlayAttempts;

    // ── Misc ──────────────────────────────────────────────────
    private bool        _overlayOn;
    private WindowStyle _savedStyle = WindowStyle.SingleBorderWindow;
    private WindowState _savedState = WindowState.Normal;
    private readonly string _log;
    private readonly string _dataDir;

    public PlayerWindow()
    {
        Title      = "Video Player";
        Width      = 1100;
        Height     = 680;
        MinWidth   = 640;
        MinHeight  = 400;
        Background = WpfBrushes.Black;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        UseLayoutRounding     = true;
        KeyboardNavigation.SetDirectionalNavigation(this, KeyboardNavigationMode.None);
        KeyboardNavigation.SetTabNavigation(this, KeyboardNavigationMode.None);

        _dataDir = System.AppContext.BaseDirectory;
        _log = System.IO.Path.Combine(_dataDir, "player.log");
        Log("=== App started (Phase 2) ===");

        LoadLibraries();
        BuildUI();
        WireEvents();

        _tick.Tick += (_, _) => TickUI();
        _tick.Start();
        _hide.Tick    += (_, _) => { _hide.Stop(); FadeOverlay(false); };
        _autoPlay.Tick += (_, _) => TryAutoPlay();
        _seekDispatch.Tick += (_, _) => DispatchPendingSeek();
        _seekFinalize.Tick += (_, _) => FinalizeSeek();

        AllowDrop = true;
        Loaded   += (_, _) => { FadeOverlay(true); Focus(); };
        SizeChanged += (_, _) => RefreshLibPanelGeometry();
    }

    // ─────────────────────────────────────────────────────────
    //  UI Construction
    // ─────────────────────────────────────────────────────────
    private void BuildUI()
    {
        // Root: two columns — library column (width driven by animation) + video column
        _rootGrid.Background = WpfBrushes.Black;
        _rootGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(0) });  // col 0: library
        _rootGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) }); // col 1: video
        Content = _rootGrid;

        // ── Media display via VideoDrawing → DrawingBrush → Rectangle ──
        // VideoDrawing renders through WPF's compositor visual tree, avoiding
        // the EVR HWND overlay that MediaElement uses. Critically, VideoDrawing.Rect
        // must match the video's natural pixel dimensions (set in OnMediaOpened) so
        // DrawingBrush.Stretch=Uniform can correctly compute the aspect ratio.
        // Using a 1×1 placeholder here — gets replaced once MediaOpened fires.
        _videoDrawing = new VideoDrawing
        {
            Player = _player,
            Rect   = new Rect(0, 0, 1920, 1080), // default 16:9 — overwritten after open
        };
        var drawingBrush = new DrawingBrush(_videoDrawing)
        {
            Stretch    = Stretch.Uniform,
            AlignmentX = AlignmentX.Center,
            AlignmentY = AlignmentY.Center,
        };

        _videoRect.Fill                = drawingBrush;
        _videoRect.HorizontalAlignment = WpfHAlign.Stretch;
        _videoRect.VerticalAlignment   = WpfVAlign.Stretch;
        // Disable layout rounding on the video rect so sub-pixel sizing doesn't
        // shift the aspect-ratio calculation.
        RenderOptions.SetBitmapScalingMode(_videoRect, BitmapScalingMode.HighQuality);
        // Attach the color-correction shader — off by default (identity values).
        // User can adjust via the color panel (⚙ button in footer).
        _videoRect.Effect = _colorFx;
        Grid.SetColumn(_videoRect, 1);
        _rootGrid.Children.Add(_videoRect);

        // ── Overlay sits on col 1 ─────────────────────────────
        _overlay.HorizontalAlignment = WpfHAlign.Stretch;
        _overlay.VerticalAlignment   = WpfVAlign.Stretch;
        _overlay.Opacity             = 0;
        Grid.SetColumn(_overlay, 1);
        _rootGrid.Children.Add(_overlay);

        _hint.Text                = "Drop a video here  ·  press Open";
        _hint.Foreground          = new SolidColorBrush(WpfColor.FromRgb(110, 110, 110));
        _hint.FontSize            = 15;
        _hint.HorizontalAlignment = WpfHAlign.Center;
        _hint.VerticalAlignment   = WpfVAlign.Center;
        _hint.IsHitTestVisible    = false;
        _overlay.Children.Add(_hint);

        BuildFooter();
        BuildColorCorrectionPanel();

        // ── Music mode view (audio-only, centered) ────────────
        BuildMusicView();

        // ── Library panel sits on col 0 ───────────────────────
        BuildLibraryPanel();
    }

    private void BuildFooter()
    {
        var footer = new Border
        {
            VerticalAlignment   = WpfVAlign.Bottom,
            HorizontalAlignment = WpfHAlign.Stretch,
            Background = new LinearGradientBrush(
                WpfColor.FromArgb(0,   0, 0, 0),
                WpfColor.FromArgb(230, 0, 0, 0),
                new Point(0, 0), new Point(0, 1)),
            Padding = new Thickness(16, 56, 16, 12),
        };
        _overlay.Children.Add(footer);

        var stack = new StackPanel();
        footer.Child = stack;

        // Seek row
        var seekRow = new Grid { Margin = new Thickness(0, 0, 0, 8) };
        seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        MakeTimeBlock(_elapsed, 0, 10);
        Grid.SetColumn(_elapsed, 0);
        seekRow.Children.Add(_elapsed);

        BuildSeekBar();
        Grid.SetColumn(_seekOuter, 1);
        seekRow.Children.Add(_seekOuter);

        MakeTimeBlock(_dur, 10, 0);
        Grid.SetColumn(_dur, 2);
        seekRow.Children.Add(_dur);

        stack.Children.Add(seekRow);

        // Buttons row
        var btnRow = new Grid();
        btnRow.ColumnDefinitions.Add(new ColumnDefinition());
        btnRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        btnRow.ColumnDefinitions.Add(new ColumnDefinition());

        var left = MakeRow(WpfHAlign.Left);
        Grid.SetColumn(left, 0);
        btnRow.Children.Add(left);
        left.Children.Add(MakeTextBtn("Open",    OpenDialog));
        left.Children.Add(MakeTextBtn("Library", ToggleLibrary));

        var center = MakeRow(WpfHAlign.Center);
        Grid.SetColumn(center, 1);
        btnRow.Children.Add(center);
        center.Children.Add(MakeIconBtn(Icons.Prev,  "Previous",  PlayPrev));
        center.Children.Add(MakeIconBtn(Icons.Back5, "Back 5s ←", () => Seek(-5)));
        center.Children.Add(MakePlayBtn());
        center.Children.Add(MakeIconBtn(Icons.Fwd5,  "Fwd 5s →",  () => Seek(5)));
        center.Children.Add(MakeIconBtn(Icons.Next,  "Next",       PlayNext));

        var right = MakeRow(WpfHAlign.Right);
        Grid.SetColumn(right, 2);
        btnRow.Children.Add(right);

        _volIcon.Text              = "🔊";
        _volIcon.FontSize          = 15;
        _volIcon.Foreground        = WpfBrushes.White;
        _volIcon.VerticalAlignment = WpfVAlign.Center;
        _volIcon.Margin            = new Thickness(0, 0, 6, 0);
        _volIcon.Cursor            = WpfCursors.Hand;
        _volIcon.MouseLeftButtonDown += (_, _) => ToggleMute();
        right.Children.Add(_volIcon);

        _vol.Width             = 80;
        _vol.Minimum           = 0;
        _vol.Maximum           = 1;
        _vol.Value             = 1;
        _vol.IsMoveToPointEnabled = true;
        _vol.VerticalAlignment = WpfVAlign.Center;
        _vol.Focusable         = false;
        _vol.Margin            = new Thickness(0, 0, 10, 0);
        _vol.Template          = BuildVolTemplate();
        _vol.ValueChanged      += (_, _) =>
        {
            if (!_muted) { _savedVol = _vol.Value; _player.Volume = _vol.Value; }
            _volIcon.Text = _vol.Value < 0.01 ? "🔇" : _vol.Value < 0.5 ? "🔉" : "🔊";
        };
        right.Children.Add(_vol);
        right.Children.Add(MakeIconBtn(Icons.Fullscreen, "Fullscreen F", ToggleFullscreen));

        stack.Children.Add(btnRow);
    }

    // ─────────────────────────────────────────────────────────
    //  Color correction controls
    // ─────────────────────────────────────────────────────────
    private void BuildColorCorrectionPanel()
    {
        _colorPanel = new Border
        {
            Width = 330,
            Padding = new Thickness(14),
            CornerRadius = new CornerRadius(8),
            Background = new SolidColorBrush(WpfColor.FromArgb(235, 22, 22, 22)),
            BorderBrush = new SolidColorBrush(WpfColor.FromArgb(70, 255, 255, 255)),
            BorderThickness = new Thickness(1),
            HorizontalAlignment = WpfHAlign.Right,
            VerticalAlignment = WpfVAlign.Bottom,
            Margin = new Thickness(0, 0, 18, 86),
            Visibility = Visibility.Collapsed,
            Effect = null
        };

        var panel = new StackPanel();
        _colorPanel.Child = panel;

        var titleRow = new Grid { Margin = new Thickness(0, 0, 0, 10) };
        titleRow.ColumnDefinitions.Add(new ColumnDefinition());
        titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var title = new TextBlock
        {
            Text = "Video Color",
            Foreground = WpfBrushes.White,
            FontSize = 13,
            FontWeight = FontWeights.SemiBold
        };
        Grid.SetColumn(title, 0);
        titleRow.Children.Add(title);

        var reset = MakeTextBtn("Reset", ResetColorCorrection);
        reset.Height = 26;
        reset.Margin = new Thickness(0);
        Grid.SetColumn(reset, 1);
        titleRow.Children.Add(reset);
        panel.Children.Add(titleRow);

        var enable = new CheckBox
        {
            Content = "Enable correction",
            IsChecked = true,
            Foreground = WpfBrushes.White,
            FontSize = 11,
            Margin = new Thickness(0, 0, 0, 8)
        };
        enable.Checked += (_, _) => { _videoRect.Effect = _colorFx; LogColorChange("Correction enabled"); };
        enable.Unchecked += (_, _) => { _videoRect.Effect = null; LogColorChange("Correction disabled"); };
        panel.Children.Add(enable);

        AddColorSlider(panel, "Saturation", 0.70, 1.20, _colorFx.Saturation,
            v => _colorFx.Saturation = v,
            v => $"Saturation {v:0.00}");

        AddColorSlider(panel, "Brightness", -0.12, 0.12, _colorFx.Brightness,
            v => _colorFx.Brightness = v,
            v => $"Brightness {v:+0.00;-0.00;0.00}");

        AddColorSlider(panel, "Contrast", 0.75, 1.25, _colorFx.Contrast,
            v => _colorFx.Contrast = v,
            v => $"Contrast {v:0.00}");

        var range = new CheckBox
        {
            Content = "Expand limited video range (16-235)",
            IsChecked = false,
            Foreground = WpfBrushes.White,
            FontSize = 11,
            Margin = new Thickness(0, 5, 0, 6)
        };
        range.Checked += (_, _) => { _colorFx.EnableLimitedRange = 1.0; LogColorChange("Limited range expansion ON"); };
        range.Unchecked += (_, _) => { _colorFx.EnableLimitedRange = 0.0; LogColorChange("Limited range expansion OFF"); };
        panel.Children.Add(range);

        _colorLog = new TextBlock
        {
            Text = "Identity / no range expansion",
            Foreground = new SolidColorBrush(WpfColor.FromRgb(150, 150, 150)),
            FontSize = 10,
            TextTrimming = TextTrimming.CharacterEllipsis,
            Margin = new Thickness(0, 4, 0, 0)
        };
        panel.Children.Add(_colorLog);

        Grid.SetColumn(_colorPanel, 1);
        _rootGrid.Children.Add(_colorPanel);

        // Keep the shader identity until the user enables a correction.
        _colorFx.Saturation = 1.0;
        _colorFx.Brightness = 0.0;
        _colorFx.Contrast = 1.0;
        _colorFx.EnableLimitedRange = 0.0;

        // Footer control: compact text button, no dependency on an icon font.
        var colorButton = MakeTextBtn("Color", ToggleColorPanel);
        colorButton.Margin = new Thickness(0, 0, 6, 0);
        colorButton.Height = 28;

        // Add the button to the footer's right control row by finding the volume slider parent.
        if (_vol.Parent is Panel rightPanel)
            rightPanel.Children.Insert(Math.Max(0, rightPanel.Children.Count - 1), colorButton);
    }

    private void AddColorSlider(
        Panel panel, string label, double min, double max, double value,
        Action<double> setter, Func<double, string> formatter)
    {
        var row = new Grid { Margin = new Thickness(0, 2, 0, 2) };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(78) });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(48) });

        var text = new TextBlock
        {
            Text = label,
            Foreground = new SolidColorBrush(WpfColor.FromRgb(205, 205, 205)),
            FontSize = 10,
            VerticalAlignment = WpfVAlign.Center
        };
        Grid.SetColumn(text, 0);
        row.Children.Add(text);

        var slider = new Slider
        {
            Minimum = min,
            Maximum = max,
            Value = value,
            VerticalAlignment = WpfVAlign.Center,
            Focusable = false,
            IsMoveToPointEnabled = true,
            Margin = new Thickness(4, 0, 8, 0)
        };
        slider.ValueChanged += (_, _) =>
        {
            setter(slider.Value);
            string msg = formatter(slider.Value);
            if (_colorLog != null) _colorLog.Text = msg;
            LogColorChange(msg);
        };
        Grid.SetColumn(slider, 1);
        row.Children.Add(slider);

        var valueText = new TextBlock
        {
            Text = formatter(value),
            Foreground = new SolidColorBrush(WpfColor.FromRgb(150, 150, 150)),
            FontSize = 10,
            HorizontalAlignment = WpfHAlign.Right,
            VerticalAlignment = WpfVAlign.Center
        };
        slider.ValueChanged += (_, _) => valueText.Text = formatter(slider.Value);
        Grid.SetColumn(valueText, 2);
        row.Children.Add(valueText);

        panel.Children.Add(row);
    }

    private void ToggleColorPanel()
    {
        if (_colorPanel == null) return;
        _colorPanel.Visibility = _colorPanel.Visibility == Visibility.Visible
            ? Visibility.Collapsed
            : Visibility.Visible;
        BumpOverlay();
    }

    private void ResetColorCorrection()
    {
        _colorFx.Saturation = 1.0;
        _colorFx.Brightness = 0.0;
        _colorFx.Contrast = 1.0;
        _colorFx.EnableLimitedRange = 0.0;
        _videoRect.Effect = _colorFx;
        if (_colorLog != null) _colorLog.Text = "Reset: identity / no range expansion";
        LogColorChange("Reset");
    }

    private void LogColorChange(string message)
    {
        Log("ColorCorrection: " + message);
    }

    // ─────────────────────────────────────────────────────────
    //  Music mode view — shown instead of blank black when audio plays
    // ─────────────────────────────────────────────────────────
    private void BuildMusicView()
    {
        _musicView.HorizontalAlignment = WpfHAlign.Stretch;
        _musicView.VerticalAlignment   = WpfVAlign.Stretch;
        _musicView.Visibility          = Visibility.Collapsed;
        Grid.SetColumn(_musicView, 1);
        _rootGrid.Children.Insert(1, _musicView); // between video display and overlay

        // Centered content column
        var centerCol = new StackPanel
        {
            Orientation         = WpfOri.Vertical,
            HorizontalAlignment = WpfHAlign.Center,
            VerticalAlignment   = WpfVAlign.Center,
            Margin              = new Thickness(0, 0, 0, 80), // leave room for controls
        };
        _musicView.Children.Add(centerCol);

        // Album art box — rounded square, 200×200
        _albumArtBox.Width         = 200;
        _albumArtBox.Height        = 200;
        _albumArtBox.CornerRadius  = new CornerRadius(12);
        _albumArtBox.Background    = new SolidColorBrush(WpfColor.FromRgb(30, 30, 30));
        _albumArtBox.Margin        = new Thickness(0, 0, 0, 16);
        _albumArtBox.HorizontalAlignment = WpfHAlign.Center;

        // Placeholder icon inside the box
        var placeholderIcon = new TextBlock
        {
            Text              = "♪",
            FontSize          = 64,
            Foreground        = new SolidColorBrush(WpfColor.FromRgb(70, 70, 70)),
            HorizontalAlignment = WpfHAlign.Center,
            VerticalAlignment   = WpfVAlign.Center,
        };
        _albumArtBox.Child = placeholderIcon;
        centerCol.Children.Add(_albumArtBox);

        // Artist / Genre info row below the art box (inside the box border area)
        var infoSp = new StackPanel
        {
            Orientation         = WpfOri.Vertical,
            HorizontalAlignment = WpfHAlign.Center,
        };

        _musicArtist.Text      = "";
        _musicArtist.Foreground = new SolidColorBrush(WpfColor.FromRgb(180, 180, 180));
        _musicArtist.FontSize  = 11;
        _musicArtist.HorizontalAlignment = WpfHAlign.Center;
        _musicArtist.Margin    = new Thickness(0, 0, 0, 2);
        _musicArtist.Visibility = Visibility.Collapsed;
        infoSp.Children.Add(_musicArtist);

        _musicGenre.Text       = "";
        _musicGenre.Foreground = new SolidColorBrush(WpfColor.FromRgb(140, 140, 140));
        _musicGenre.FontSize   = 10;
        _musicGenre.HorizontalAlignment = WpfHAlign.Center;
        _musicGenre.Visibility  = Visibility.Collapsed;
        infoSp.Children.Add(_musicGenre);

        centerCol.Children.Add(infoSp);

        // Track title below the art
        _musicTitle.Text                = "";
        _musicTitle.Foreground          = WpfBrushes.White;
        _musicTitle.FontSize            = 16;
        _musicTitle.FontWeight          = FontWeights.SemiBold;
        _musicTitle.HorizontalAlignment = WpfHAlign.Center;
        _musicTitle.TextAlignment       = TextAlignment.Center;
        _musicTitle.TextTrimming        = TextTrimming.CharacterEllipsis;
        _musicTitle.MaxWidth            = 440;
        _musicTitle.Margin              = new Thickness(0, 16, 0, 0);
        centerCol.Children.Add(_musicTitle);
    }

    private void ShowMusicView(string path)
    {
        _musicTitle.Text = System.IO.Path.GetFileNameWithoutExtension(path);
        _musicArtist.Visibility = Visibility.Collapsed;
        _musicGenre.Visibility  = Visibility.Collapsed;

        // Reset album art to placeholder
        var placeholderIcon = new TextBlock
        {
            Text                = "♪",
            FontSize            = 64,
            Foreground          = new SolidColorBrush(WpfColor.FromRgb(70, 70, 70)),
            HorizontalAlignment = WpfHAlign.Center,
            VerticalAlignment   = WpfVAlign.Center,
        };
        _albumArtBox.Child = placeholderIcon;

        // Try reading tags with TagLib
        try
        {
            using var tagFile = TagLib.File.Create(path);
            var tag = tagFile.Tag;

            // Artist
            string artist = tag.FirstPerformer ?? tag.FirstAlbumArtist ?? "";
            if (!string.IsNullOrWhiteSpace(artist))
            {
                _musicArtist.Text       = "ARTIST: " + artist;
                _musicArtist.Visibility = Visibility.Visible;
            }

            // Genre
            string genre = tag.FirstGenre ?? "";
            if (!string.IsNullOrWhiteSpace(genre))
            {
                _musicGenre.Text       = "GENRE: " + genre;
                _musicGenre.Visibility = Visibility.Visible;
            }

            // Album art (first embedded picture)
            var pic = tag.Pictures?.FirstOrDefault();
            if (pic?.Data?.Data != null && pic.Data.Data.Length > 0)
            {
                using var ms = new MemoryStream(pic.Data.Data);
                var bmp = new System.Windows.Media.Imaging.BitmapImage();
                bmp.BeginInit();
                bmp.StreamSource    = ms;
                bmp.CacheOption     = System.Windows.Media.Imaging.BitmapCacheOption.OnLoad;
                bmp.EndInit();
                bmp.Freeze();

                var img = new System.Windows.Controls.Image
                {
                    Source  = bmp,
                    Stretch = Stretch.UniformToFill,
                };
                // Clip the image to the rounded corner of the box
                _albumArtBox.ClipToBounds = true;
                _albumArtBox.Child = img;
            }
        }
        catch (Exception ex) { Log("TagLib error: " + ex.Message); }

        _musicView.Visibility = Visibility.Visible;
        _videoRect.Visibility = Visibility.Collapsed;
    }

    private void HideMusicView()
    {
        _musicView.Visibility = Visibility.Collapsed;
        _videoRect.Visibility = Visibility.Visible;
    }

    // ─────────────────────────────────────────────────────────
    //  Library Panel
    // ─────────────────────────────────────────────────────────
    private void BuildLibraryPanel()
    {
        // The panel goes in col 0 of _rootGrid
        // It contains a translucent backdrop + content
        _libPanel.VerticalAlignment   = WpfVAlign.Stretch;
        _libPanel.HorizontalAlignment = WpfHAlign.Stretch;
        _libPanel.Visibility          = Visibility.Collapsed;
        Grid.SetColumn(_libPanel, 0);
        _rootGrid.Children.Add(_libPanel);

        // Translucent dark background
        _libBg.Background     = new SolidColorBrush(WpfColor.FromArgb(220, 18, 18, 18));
        _libBg.VerticalAlignment   = WpfVAlign.Stretch;
        _libBg.HorizontalAlignment = WpfHAlign.Stretch;
        _libPanel.Children.Add(_libBg);

        // Content layout
        var content = new Grid();
        content.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto }); // header + tabs
        content.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) }); // list
        _libPanel.Children.Add(content);

        // ── Header ──────────────────────────────────────────
        var header = new Grid
        {
            Background = new SolidColorBrush(WpfColor.FromArgb(60, 255, 255, 255)),
            Height     = 48,
        };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetRow(header, 0);
        content.Children.Add(header);

        // Title
        var titleBlock = new TextBlock
        {
            Text              = "Library",
            Foreground        = WpfBrushes.White,
            FontSize          = 14,
            FontWeight        = FontWeights.SemiBold,
            VerticalAlignment = WpfVAlign.Center,
            Margin            = new Thickness(16, 0, 0, 0),
        };
        Grid.SetColumn(titleBlock, 0);
        header.Children.Add(titleBlock);

        // Expand/Collapse button
        var expandBtn = MakeTextBtn("⇔", ToggleLibExpand);
        expandBtn.ToolTip = "Expand / Collapse";
        Grid.SetColumn(expandBtn, 1);
        header.Children.Add(expandBtn);

        // Close button
        var closeBtn = MakeTextBtn("✕", () => CloseLibrary());
        closeBtn.Margin = new Thickness(0, 0, 8, 0);
        Grid.SetColumn(closeBtn, 2);
        header.Children.Add(closeBtn);

        // ── Tabs ───────────────────────────────────────────
        var tabRow = new StackPanel
        {
            Orientation = WpfOri.Horizontal,
            Height      = 36,
            Margin      = new Thickness(8, 0, 0, 0),
        };
        var tabBorder = new Border
        {
            Height     = 36,
            Background = new SolidColorBrush(WpfColor.FromArgb(40, 255, 255, 255)),
            Child      = tabRow,
        };
        var tabContainer = new Border { Child = tabBorder };
        Grid.SetRow(tabContainer, 0);

        // We embed tabs inside the header area — easier: put tabs below header in a separate row
        var tabRowContainer = new Border
        {
            Height     = 40,
            Background = new SolidColorBrush(WpfColor.FromArgb(40, 0, 0, 0)),
        };
        var tabsSp = new StackPanel { Orientation = WpfOri.Horizontal, Margin = new Thickness(8, 0, 0, 0) };
        tabRowContainer.Child = tabsSp;

        // Insert a new row for tabs
        var tabGridRow = new RowDefinition { Height = GridLength.Auto };
        content.RowDefinitions.Insert(1, tabGridRow);
        // Shift list row index
        Grid.SetRow(tabRowContainer, 1);
        content.Children.Add(tabRowContainer);

        // Tab buttons
        _videoTabBtn = MakeTabBtn("Videos", true,  () => SwitchTab(true));
        _musicTabBtn = MakeTabBtn("Music",  false, () => SwitchTab(false));
        tabsSp.Children.Add(_videoTabBtn);
        tabsSp.Children.Add(_musicTabBtn);

        // ── Scrollable list + Add button (DockPanel, row 2) ──
        var listsContainer = new Grid();

        // Video list
        _videoList.Orientation = WpfOri.Vertical;
        _videoList.Margin      = new Thickness(0, 4, 0, 4);
        listsContainer.Children.Add(_videoList);

        // Music list
        _musicList.Orientation = WpfOri.Vertical;
        _musicList.Margin      = new Thickness(0, 4, 0, 4);
        _musicList.Visibility  = Visibility.Collapsed;
        listsContainer.Children.Add(_musicList);

        var scroll = new ScrollViewer
        {
            VerticalScrollBarVisibility   = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Content                       = listsContainer,
        };

        // Add button docked to bottom
        var addRow = new StackPanel
        {
            Orientation         = WpfOri.Horizontal,
            HorizontalAlignment = WpfHAlign.Center,
            Margin              = new Thickness(0, 8, 0, 8),
        };
        var addBtn = MakeTextBtn("＋ Add Files", AddFilesToLibrary);
        addBtn.Margin = new Thickness(4);
        addRow.Children.Add(addBtn);

        var dock = new DockPanel { LastChildFill = true };
        var addRowBorder = new Border { Child = addRow };
        DockPanel.SetDock(addRowBorder, Dock.Bottom);
        dock.Children.Add(addRowBorder);
        dock.Children.Add(scroll);  // scroll added last so it fills remaining space
        Grid.SetRow(dock, 2);
        content.Children.Add(dock);

        RefreshLibraryUI();
    }

    private WpfButton MakeTabBtn(string text, bool active, Action act)
    {
        var b = new WpfButton
        {
            Content    = text,
            Height     = 32,
            FontSize   = 12,
            Foreground = WpfBrushes.White,
            Focusable  = false,
            Cursor     = WpfCursors.Hand,
            Margin     = new Thickness(4, 4, 4, 0),
            Padding    = new Thickness(16, 0, 16, 0),
            Template   = BuildTabBtnTemplate(active),
        };
        b.Click += (_, _) => act();
        return b;
    }

    private static ControlTemplate BuildTabBtnTemplate(bool active)
    {
        var t  = new ControlTemplate(typeof(WpfButton));
        var bd = new FrameworkElementFactory(typeof(Border));
        bd.Name = "Bd";
        bd.SetValue(Border.BackgroundProperty,
            active
                ? (Brush)new SolidColorBrush(WpfColor.FromArgb(180, 255, 255, 255))
                : new SolidColorBrush(System.Windows.Media.Colors.Transparent));
        bd.SetValue(Border.CornerRadiusProperty, new CornerRadius(6));
        var cp = new FrameworkElementFactory(typeof(ContentPresenter));
        cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, WpfHAlign.Center);
        cp.SetValue(ContentPresenter.VerticalAlignmentProperty,   WpfVAlign.Center);
        bd.AppendChild(cp);
        t.VisualTree = bd;
        var hov = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hov.Setters.Add(new Setter(
            Border.BackgroundProperty,
            (object)new SolidColorBrush(WpfColor.FromArgb(100, 255, 255, 255)),
            "Bd"));
        t.Triggers.Add(hov);
        return t;
    }

    private void SwitchTab(bool toVideo)
    {
        _videoTabActive     = toVideo;
        _videoList.Visibility = toVideo ? Visibility.Visible : Visibility.Collapsed;
        _musicList.Visibility = toVideo ? Visibility.Collapsed : Visibility.Visible;
        if (_videoTabBtn != null) _videoTabBtn.Template = BuildTabBtnTemplate(toVideo);
        if (_musicTabBtn != null) _musicTabBtn.Template = BuildTabBtnTemplate(!toVideo);
    }

    private void RefreshLibraryUI()
    {
        _videoList.Children.Clear();
        foreach (var e in _videoLib) _videoList.Children.Add(MakeLibItem(e));

        _musicList.Children.Clear();
        foreach (var e in _musicLib) _musicList.Children.Add(MakeLibItem(e));
    }

    private FrameworkElement MakeLibItem(LibraryEntry entry)
    {
        bool isCurrent = entry.Path == _currentPath;
        var row = new Border
        {
            Background   = isCurrent
                ? new SolidColorBrush(WpfColor.FromArgb(80, 255, 255, 255))
                : new SolidColorBrush(Colors.Transparent),
            CornerRadius = new CornerRadius(6),
            Margin       = new Thickness(8, 2, 8, 2),
            Padding      = new Thickness(10, 8, 10, 8),
            Cursor       = WpfCursors.Hand,
        };

        var g = new Grid();
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.Child = g;

        var info = new StackPanel { Orientation = WpfOri.Vertical };
        Grid.SetColumn(info, 0);
        g.Children.Add(info);

        var title = new TextBlock
        {
            Text         = entry.Title,
            Foreground   = WpfBrushes.White,
            FontSize     = 12,
            TextTrimming = TextTrimming.CharacterEllipsis,
        };
        info.Children.Add(title);

        if (entry.Duration > 0 || !string.IsNullOrEmpty(entry.LastPlayed))
        {
            var meta = new TextBlock
            {
                Text       = BuildMetaText(entry),
                Foreground = new SolidColorBrush(WpfColor.FromRgb(160, 160, 160)),
                FontSize   = 10,
                Margin     = new Thickness(0, 2, 0, 0),
            };
            info.Children.Add(meta);
        }

        // Remove button
        var removeBtn = new TextBlock
        {
            Text              = "✕",
            Foreground        = new SolidColorBrush(WpfColor.FromArgb(120, 255, 255, 255)),
            FontSize          = 10,
            VerticalAlignment = WpfVAlign.Center,
            Cursor            = WpfCursors.Hand,
            Margin            = new Thickness(6, 0, 0, 0),
        };
        removeBtn.MouseEnter += (_, _) => removeBtn.Foreground = WpfBrushes.White;
        removeBtn.MouseLeave += (_, _) => removeBtn.Foreground = new SolidColorBrush(WpfColor.FromArgb(120, 255, 255, 255));
        removeBtn.MouseLeftButtonDown += (_, e) =>
        {
            e.Handled = true;
            RemoveFromLibrary(entry);
        };
        Grid.SetColumn(removeBtn, 1);
        g.Children.Add(removeBtn);

        // Hover effect on row
        row.MouseEnter += (_, _) =>
        {
            if (entry.Path != _currentPath)
                row.Background = new SolidColorBrush(WpfColor.FromArgb(40, 255, 255, 255));
        };
        row.MouseLeave += (_, _) =>
        {
            if (entry.Path != _currentPath)
                row.Background = new SolidColorBrush(Colors.Transparent);
        };
        // Single click: no action (don't interrupt current playback)
        // Double click: load and play
        row.MouseLeftButtonDown += (_, e) =>
        {
            if (e.ClickCount == 2)
                LoadFile(entry.Path);
        };

        return row;
    }

    private static string BuildMetaText(LibraryEntry e)
    {
        var parts = new List<string>();
        if (e.Duration > 0) parts.Add(Fmt(e.Duration));
        if (!string.IsNullOrEmpty(e.LastPlayed)) parts.Add("Last: " + e.LastPlayed);
        return string.Join("  ·  ", parts);
    }

    // ─────────────────────────────────────────────────────────
    //  Library open / close / expand
    // ─────────────────────────────────────────────────────────
    private void ToggleLibrary()
    {
        if (_libOpen) CloseLibrary();
        else          OpenLibrary();
        Focus();
    }

    private void OpenLibrary()
    {
        _libOpen = true;
        _libPanel.Visibility = Visibility.Visible;
        if (_libExpanded)
            AnimateLibColumn(ActualWidth / 2);
        else
            AnimateLibColumn(PanelNarrow);
    }

    private void CloseLibrary(bool instant = false)
    {
        _libOpen = false;
        if (instant)
        {
            _rootGrid.ColumnDefinitions[0].Width = new GridLength(0);
            _libPanel.Visibility = Visibility.Collapsed;
        }
        else
        {
            AnimateLibColumn(0, onComplete: () => _libPanel.Visibility = Visibility.Collapsed);
        }
        Focus();
    }

    private void ToggleLibExpand()
    {
        _libExpanded = !_libExpanded;
        if (_libOpen)
        {
            if (_libExpanded) AnimateLibColumn(ActualWidth / 2);
            else              AnimateLibColumn(PanelNarrow);
        }
        Focus();
    }

    private void AnimateLibColumn(double toWidth, Action? onComplete = null)
    {
        var col = _rootGrid.ColumnDefinitions[0];
        double from = col.Width.Value;

        var anim = new GridLengthAnimation
        {
            From     = new GridLength(from),
            To       = new GridLength(toWidth),
            Duration = new Duration(TimeSpan.FromMilliseconds(260)),
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
        };
        if (onComplete != null)
            anim.Completed += (_, _) => onComplete();

        col.BeginAnimation(ColumnDefinition.WidthProperty, anim);
    }

    private void RefreshLibPanelGeometry()
    {
        if (_libOpen && _libExpanded)
            _rootGrid.ColumnDefinitions[0].Width = new GridLength(ActualWidth / 2);
    }

    // ─────────────────────────────────────────────────────────
    //  Library data operations
    // ─────────────────────────────────────────────────────────
    private void AddFilesToLibrary()
    {
        // Filter depends on which tab is active
        string filter = _videoTabActive
            ? "Video Files|*.mp4;*.m4v;*.mkv;*.wmv;*.avi;*.mov|All Files|*.*"
            : "Audio Files|*.mp3;*.m4a;*.aac;*.flac;*.wav;*.ogg;*.wma;*.opus|All Files|*.*";

        var dlg = new Microsoft.Win32.OpenFileDialog
        {
            Multiselect = true,
            Filter      = filter,
        };
        if (dlg.ShowDialog() != true) return;
        foreach (var f in dlg.FileNames) AddToLibrary(f);
        SaveLibraries();
        RefreshLibraryUI();
        Focus();
    }

    private void AddToLibrary(string path)
    {
        if (!File.Exists(path)) return;
        var ext = System.IO.Path.GetExtension(path);
        bool isAudio = AudioExts.Contains(ext);
        var list = isAudio ? _musicLib : _videoLib;
        if (list.Any(e => string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase))) return;
        list.Add(new LibraryEntry
        {
            Path  = path,
            Title = System.IO.Path.GetFileNameWithoutExtension(path),
        });
    }

    private void RemoveFromLibrary(LibraryEntry entry)
    {
        _videoLib.RemoveAll(e => e.Path == entry.Path);
        _musicLib.RemoveAll(e => e.Path == entry.Path);
        SaveLibraries();
        RefreshLibraryUI();
    }

    private void UpdateLibraryEntry(string path, double duration)
    {
        var ext     = System.IO.Path.GetExtension(path);
        bool isAudio = AudioExts.Contains(ext);
        var list    = isAudio ? _musicLib : _videoLib;
        var entry   = list.FirstOrDefault(e => string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase));
        if (entry == null) { AddToLibrary(path); SaveLibraries(); RefreshLibraryUI(); return; }
        entry.Duration   = duration;
        entry.LastPlayed = DateTime.Now.ToString("MM/dd HH:mm");
        SaveLibraries();
        RefreshLibraryUI();
    }

    private void SaveLibraries()
    {
        try
        {
            var opts = new JsonSerializerOptions { WriteIndented = true };
            File.WriteAllText(System.IO.Path.Combine(_dataDir, "video_library.json"),
                JsonSerializer.Serialize(_videoLib, opts));
            File.WriteAllText(System.IO.Path.Combine(_dataDir, "music_library.json"),
                JsonSerializer.Serialize(_musicLib, opts));
        }
        catch (Exception ex) { Log("SaveLibraries error: " + ex.Message); }
    }

    private void LoadLibraries()
    {
        _videoLib = LoadLib("video_library.json");
        _musicLib = LoadLib("music_library.json");
    }

    private List<LibraryEntry> LoadLib(string filename)
    {
        try
        {
            var path = System.IO.Path.Combine(_dataDir, filename);
            if (!File.Exists(path)) return new();
            return JsonSerializer.Deserialize<List<LibraryEntry>>(File.ReadAllText(path)) ?? new();
        }
        catch { return new(); }
    }

    // ─────────────────────────────────────────────────────────
    //  Prev / Next
    // ─────────────────────────────────────────────────────────
    private void PlayNext()
    {
        var list = GetCurrentList();
        if (list.Count == 0 || _currentPath == null) return;
        int idx = list.FindIndex(e => e.Path == _currentPath);
        if (idx < 0 || idx + 1 >= list.Count) return;
        LoadFile(list[idx + 1].Path);
    }

    private void PlayPrev()
    {
        var list = GetCurrentList();
        if (list.Count == 0 || _currentPath == null) return;
        int idx = list.FindIndex(e => e.Path == _currentPath);
        if (idx <= 0) return;
        LoadFile(list[idx - 1].Path);
    }

    private List<LibraryEntry> GetCurrentList()
    {
        if (_currentPath == null) return _videoLib;
        var ext = System.IO.Path.GetExtension(_currentPath);
        return AudioExts.Contains(ext) ? _musicLib : _videoLib;
    }

    // ─────────────────────────────────────────────────────────
    //  Custom seek bar (identical to Phase 1)
    // ─────────────────────────────────────────────────────────
    private void BuildSeekBar()
    {
        _seekOuter.Height            = 18;
        _seekOuter.VerticalAlignment = WpfVAlign.Center;
        _seekOuter.Cursor            = WpfCursors.Hand;
        _seekOuter.Background        = System.Windows.Media.Brushes.Transparent;

        _seekRail.Height              = 3;
        _seekRail.CornerRadius        = new CornerRadius(2);
        _seekRail.Background          = new SolidColorBrush(WpfColor.FromRgb(0xB2, 0xAD, 0xAD));
        _seekRail.VerticalAlignment   = WpfVAlign.Center;
        _seekRail.HorizontalAlignment = WpfHAlign.Stretch;
        _seekOuter.Children.Add(_seekRail);

        _seekPreview.Height              = 3;
        _seekPreview.CornerRadius        = new CornerRadius(2);
        _seekPreview.Background          = new SolidColorBrush(WpfColor.FromArgb(80, 255, 255, 255));
        _seekPreview.VerticalAlignment   = WpfVAlign.Center;
        _seekPreview.HorizontalAlignment = WpfHAlign.Left;
        _seekPreview.Width               = 0;
        _seekPreview.IsHitTestVisible    = false;
        _seekOuter.Children.Add(_seekPreview);

        _seekFilled.Height              = 3;
        _seekFilled.CornerRadius        = new CornerRadius(2);
        _seekFilled.Background          = new SolidColorBrush(WpfColor.FromRgb(0xFF, 0xFF, 0xFF));
        _seekFilled.VerticalAlignment   = WpfVAlign.Center;
        _seekFilled.HorizontalAlignment = WpfHAlign.Left;
        _seekFilled.Width               = 0;
        _seekFilled.IsHitTestVisible    = false;
        _seekOuter.Children.Add(_seekFilled);

        _seekThumb.Width               = 12;
        _seekThumb.Height              = 12;
        _seekThumb.Fill                = WpfBrushes.White;
        _seekThumb.VerticalAlignment   = WpfVAlign.Center;
        _seekThumb.HorizontalAlignment = WpfHAlign.Left;
        _seekThumb.Margin              = new Thickness(0);
        _seekThumb.IsHitTestVisible    = false;
        _seekThumb.RenderTransformOrigin = new Point(0.5, 0.5);
        _seekOuter.Children.Add(_seekThumb);

        _seekTooltipText.Foreground = WpfBrushes.White;
        _seekTooltipText.FontSize   = 10;
        _seekTooltipText.Margin     = new Thickness(6, 3, 6, 3);
        _seekTooltip.Child          = _seekTooltipText;
        _seekTooltip.Background     = new SolidColorBrush(WpfColor.FromArgb(210, 0, 0, 0));
        _seekTooltip.CornerRadius   = new CornerRadius(4);
        _seekTooltip.IsHitTestVisible = false;
        _seekTooltip.Visibility     = Visibility.Collapsed;
        _seekTooltip.VerticalAlignment   = WpfVAlign.Top;
        _seekTooltip.HorizontalAlignment = WpfHAlign.Left;
        _seekTooltip.Margin         = new Thickness(0, -28, 0, 0);
        _seekOuter.Children.Add(_seekTooltip);

        _seekOuter.MouseEnter          += SeekMouseEnter;
        _seekOuter.MouseLeave          += SeekMouseLeave;
        _seekOuter.MouseMove           += SeekMouseMove;
        _seekOuter.MouseLeftButtonDown += SeekMouseDown;
    }

    private void SeekMouseEnter(object s, System.Windows.Input.MouseEventArgs e)
    {
        _seekTooltip.Visibility = Visibility.Visible;
        AnimSeekRail(5);
    }

    private void SeekMouseLeave(object s, System.Windows.Input.MouseEventArgs e)
    {
        if (!_seekActive)
        {
            _seekTooltip.Visibility = Visibility.Collapsed;
            _seekPreview.Width      = 0;
            AnimSeekRail(3);
        }
    }

    private void SeekMouseMove(object s, System.Windows.Input.MouseEventArgs e)
    {
        double ratio  = SeekRatioFromMouse(e.GetPosition(_seekOuter).X);
        double totalW = _seekOuter.ActualWidth;
        _seekPreview.Width = ratio * totalW;
        double tipX = Math.Clamp(e.GetPosition(_seekOuter).X - 18, 0, totalW - 40);
        _seekTooltip.Margin   = new Thickness(tipX, -28, 0, 0);
        _seekTooltipText.Text = _seekDur > 0 ? Fmt(ratio * _seekDur) : "0:00";

        if (_seekActive) ApplySeekRatio(ratio);
    }

    private void SeekMouseDown(object s, System.Windows.Input.MouseButtonEventArgs e)
    {
        if (_seekDur <= 0 || !_hasSource) return;
        _seekActive     = true;
        _seekFinalizing = false;
        _seekWasPlaying = _playing;
        _seekDispatch.Stop();
        _seekFinalize.Stop();
        Focus();
        if (_seekWasPlaying) _player.Pause();
        _seekOuter.CaptureMouse();
        AnimSeekRail(5);
        double ratio = SeekRatioFromMouse(e.GetPosition(_seekOuter).X);
        _seekTargetRatio = ratio;
        _seekPending = true;
        ApplySeekRatio(ratio);
        DispatchPendingSeek(force: true);
        _seekOuter.MouseMove -= SeekMouseMove;
        _seekOuter.MouseMove += SeekDragMove;
        Mouse.AddPreviewMouseUpHandler(_seekOuter, SeekMouseUp);
    }

    private void SeekDragMove(object s, System.Windows.Input.MouseEventArgs e)
    {
        double ratio  = SeekRatioFromMouse(e.GetPosition(_seekOuter).X);
        double totalW = _seekOuter.ActualWidth;
        _seekPreview.Width    = ratio * totalW;
        double tipX = Math.Clamp(e.GetPosition(_seekOuter).X - 18, 0, totalW - 40);
        _seekTooltip.Margin   = new Thickness(tipX, -28, 0, 0);
        _seekTooltipText.Text = Fmt(ratio * _seekDur);
        ApplySeekRatio(ratio);
        _seekTargetRatio = ratio;
        _seekPending     = true;
        DispatchPendingSeek();
    }

    private void SeekMouseUp(object s, MouseButtonEventArgs e)
    {
        if (!_seekActive) return;
        double ratio = SeekRatioFromMouse(e.GetPosition(_seekOuter).X);
        _seekTargetRatio  = ratio;
        _seekReleaseRatio = ratio;
        _seekPending      = false;
        _seekDispatch.Stop();
        _seekActive     = false;
        _seekFinalizing = true;
        ApplySeekRatio(ratio);
        _seekOuter.ReleaseMouseCapture();
        Mouse.RemovePreviewMouseUpHandler(_seekOuter, SeekMouseUp);
        _seekOuter.MouseMove -= SeekDragMove;
        _seekOuter.MouseMove += SeekMouseMove;
        _player.Position = TimeSpan.FromSeconds(ratio * _seekDur);
        _seekFinalize.Start();
        AnimSeekRail(3);
    }

    private void DispatchPendingSeek(bool force = false)
    {
        if (!_seekActive || !_seekPending || !_hasSource || _seekDur <= 0) return;
        DateTime now = DateTime.UtcNow;
        if (!force && (now - _seekLastDispatchUtc).TotalMilliseconds < 50)
        {
            _seekDispatch.Start();
            return;
        }
        _seekPending         = false;
        _seekLastDispatchUtc = now;
        _player.Position     = TimeSpan.FromSeconds(_seekTargetRatio * _seekDur);
        _seekDispatch.Stop();
    }

    private void FinalizeSeek()
    {
        _seekFinalize.Stop();
        if (!_seekFinalizing) return;
        _player.Position = TimeSpan.FromSeconds(_seekReleaseRatio * _seekDur);
        _seekFinalizing = false;
        if (_seekWasPlaying) _player.Play();
    }

    private double SeekRatioFromMouse(double mouseX)
        => Math.Clamp(mouseX / Math.Max(1, _seekOuter.ActualWidth), 0, 1);

    private void ApplySeekRatio(double ratio)
    {
        double totalW = _seekOuter.ActualWidth;
        double px     = ratio * totalW;
        _seekFilled.Width = px;
        _seekThumb.Margin = new Thickness(px - 6, 0, 0, 0);
    }

    private void UpdateSeekFromPos(double pos)
    {
        if (_seekActive) return;
        double ratio  = _seekDur > 0 ? Math.Clamp(pos / _seekDur, 0, 1) : 0;
        double totalW = _seekOuter.ActualWidth;
        double px     = ratio * totalW;
        _seekFilled.Width = px;
        _seekThumb.Margin = new Thickness(px - 6, 0, 0, 0);
    }

    private void AnimSeekRail(double h)
    {
        _seekRail.Height              = h;
        _seekFilled.Height            = h;
        _seekPreview.Height           = h;
        _seekRail.CornerRadius        = new CornerRadius(h / 2);
        _seekFilled.CornerRadius      = new CornerRadius(h / 2);
        _seekPreview.CornerRadius     = new CornerRadius(h / 2);
    }

    // ─────────────────────────────────────────────────────────
    //  Volume slider template
    // ─────────────────────────────────────────────────────────
    private static ControlTemplate BuildVolTemplate()
    {
        string xaml = @"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
                 TargetType='Slider'>
  <Grid VerticalAlignment='Center' Height='16'>
    <Track Name='PART_Track'>
      <Track.DecreaseRepeatButton>
        <RepeatButton Command='Slider.DecreaseLarge' Focusable='False'>
          <RepeatButton.Template>
            <ControlTemplate TargetType='RepeatButton'>
              <Border Height='4' CornerRadius='2' Background='#FFFFFFFF'/>
            </ControlTemplate>
          </RepeatButton.Template>
        </RepeatButton>
      </Track.DecreaseRepeatButton>
      <Track.Thumb>
        <Thumb Cursor='Hand' Width='10' Height='10'>
          <Thumb.Template>
            <ControlTemplate TargetType='Thumb'>
              <Ellipse Width='10' Height='10' Fill='White'/>
            </ControlTemplate>
          </Thumb.Template>
        </Thumb>
      </Track.Thumb>
      <Track.IncreaseRepeatButton>
        <RepeatButton Command='Slider.IncreaseLarge' Focusable='False'>
          <RepeatButton.Template>
            <ControlTemplate TargetType='RepeatButton'>
              <Border Height='4' CornerRadius='2' Background='#FFB2ADAD'/>
            </ControlTemplate>
          </RepeatButton.Template>
        </RepeatButton>
      </Track.IncreaseRepeatButton>
    </Track>
  </Grid>
</ControlTemplate>";
        return (ControlTemplate)System.Windows.Markup.XamlReader.Parse(xaml);
    }

    // ─────────────────────────────────────────────────────────
    //  Events
    // ─────────────────────────────────────────────────────────
    private void WireEvents()
    {
        MouseDown += (_, _) => Focus();
        MouseMove += (_, _) => BumpOverlay();

        // MediaPlayer events fire on a worker thread — marshal to UI thread
        _player.MediaOpened += (_, _) => Dispatcher.Invoke(OnMediaOpened);
        _player.MediaEnded  += (_, _) => Dispatcher.Invoke(() => { Log("MediaEnded"); SetPlaying(false); });
        _player.MediaFailed += (_, e) => Dispatcher.Invoke(() =>
        {
            string msg = e.ErrorException?.Message ?? "unknown";
            Log("MediaFailed: " + msg);
            WpfMsgBox.Show("Playback error: " + msg, "Error");
        });

        KeyDown      += OnKey;
        StateChanged += (_, _) => { if (WindowState == WindowState.Minimized) FadeOverlay(false); };
        Closing      += (_, _) =>
        {
            _tick.Stop();
            _hide.Stop();
            _autoPlay.Stop();
            _seekDispatch.Stop();
            _seekFinalize.Stop();
            _player.Close();
            Log("=== Closed ===");
        };

        Drop += (_, e) =>
        {
            if (e.Data.GetData(WpfFormats.FileDrop) is string[] f && f.Length > 0)
                LoadFile(f[0]);
        };

        _videoRect.MouseLeftButtonDown += (_, e) =>
        {
            Focus();
            if (e.ClickCount == 1) { TogglePlay(); BumpOverlay(); }
            if (e.ClickCount == 2)  ToggleFullscreen();
        };
    }

    private void OnMediaOpened()
    {
        // Stop the polling timer — MediaOpened is the authoritative signal
        _autoPlay.Stop();

        _seekDur  = _player.NaturalDuration.HasTimeSpan
            ? _player.NaturalDuration.TimeSpan.TotalSeconds : 0;

        // ── Fix aspect ratio ──────────────────────────────────────────────────
        // VideoDrawing.Rect must equal the video's natural pixel dimensions so
        // DrawingBrush.Stretch=Uniform can compute the correct aspect ratio.
        // Without this, any non-1:1 Rect (e.g. 1×1) causes the video to appear
        // squished or stretched regardless of the Stretch setting.
        int natW = _player.NaturalVideoWidth;
        int natH = _player.NaturalVideoHeight;
        if (natW > 0 && natH > 0 && _videoDrawing != null)
            _videoDrawing.Rect = new Rect(0, 0, natW, natH);

        Log($"MediaOpened dur={_seekDur:F2} videoSize={natW}x{natH}");
        _dur.Text        = Fmt(_seekDur);
        _player.Volume   = _muted ? 0 : _vol.Value;
        _hint.Visibility = Visibility.Collapsed;

        // Play immediately — MediaOpened signals the media engine is ready.
        _player.Play();
        SetPlaying(true);
        Log("Play() called from MediaOpened");

        BumpOverlay();
        if (_currentPath != null)
            UpdateLibraryEntry(_currentPath, _seekDur);
    }

    // Backup polling — fires if MediaOpened is delayed (e.g. network streams).
    // For local files this rarely triggers since MediaOpened fires first.
    private void TryAutoPlay()
    {
        _autoPlayAttempts++;
        if (_autoPlayAttempts > 50) { _autoPlay.Stop(); Log("AutoPlay timeout"); return; }
        if (!_hasSource)  { _autoPlay.Stop(); return; }
        if (_playing) { _autoPlay.Stop(); return; } // already playing via MediaOpened path

        if (_player.NaturalDuration.HasTimeSpan)
        {
            _autoPlay.Stop();
            _player.Volume = _muted ? 0 : _vol.Value;
            _player.Play();
            SetPlaying(true);
            Log($"AutoPlay backup fired after {_autoPlayAttempts} polls");
        }
    }

    private void OnKey(object? s, WpfKeyArgs e)
    {
        switch (e.Key)
        {
            case Key.Space:  e.Handled = true; TogglePlay(); BumpOverlay(); break;
            case Key.Left:   e.Handled = true; Seek(-5);  break;
            case Key.Right:  e.Handled = true; Seek(5);   break;
            case Key.Up:     e.Handled = true; _vol.Value = Math.Clamp(_vol.Value + 0.05, 0, 1); break;
            case Key.Down:   e.Handled = true; _vol.Value = Math.Clamp(_vol.Value - 0.05, 0, 1); break;
            case Key.M:      e.Handled = true; ToggleMute(); break;
            case Key.F:      e.Handled = true; ToggleFullscreen(); break;
            case Key.L:      e.Handled = true; ToggleLibrary(); break;
            case Key.Escape:
                if (_libOpen)    { e.Handled = true; CloseLibrary(); }
                else if (WindowStyle == WindowStyle.None) { e.Handled = true; ExitFullscreen(); }
                break;
        }
    }

    // ─────────────────────────────────────────────────────────
    //  Overlay
    // ─────────────────────────────────────────────────────────
    private void BumpOverlay()
    {
        if (!_overlayOn) FadeOverlay(true);
        _hide.Stop();
        if (_playing) _hide.Start();
    }

    private void FadeOverlay(bool show)
    {
        _overlayOn = show;
        _overlay.BeginAnimation(OpacityProperty,
            new DoubleAnimation(show ? 1.0 : 0.0,
                TimeSpan.FromMilliseconds(show ? 160 : 380)));
    }

    // ─────────────────────────────────────────────────────────
    //  Tick
    // ─────────────────────────────────────────────────────────
    private void TickUI()
    {
        if (!_hasSource || !_player.NaturalDuration.HasTimeSpan) return;
        if (_seekActive || _seekFinalizing) return;
        double pos = _player.Position.TotalSeconds;
        double dur = _player.NaturalDuration.TimeSpan.TotalSeconds;
        _elapsed.Text = Fmt(pos);
        _dur.Text     = Fmt(dur);
        UpdateSeekFromPos(pos);
    }

    // ─────────────────────────────────────────────────────────
    //  Playback
    // ─────────────────────────────────────────────────────────
    public void LoadFile(string path)
    {
        Log("LoadFile: " + path);
        if (!File.Exists(path)) { WpfMsgBox.Show("File not found:\n" + path, "Error"); return; }

        _seekActive     = false;
        _seekFinalizing = false;
        _seekPending    = false;
        _seekDispatch.Stop();
        _seekFinalize.Stop();
        _seekOuter.ReleaseMouseCapture();
        _player.Stop();
        _player.Close();
        _hasSource = false;
        SetPlaying(false);

        _seekDur          = 0;
        _seekFilled.Width = 0;
        _seekThumb.Margin = new Thickness(-6, 0, 0, 0);
        _elapsed.Text     = "0:00";
        _dur.Text         = "0:00";
        _currentPath      = path;
        Title             = System.IO.Path.GetFileNameWithoutExtension(path) + " — Video Player";
        _hint.Visibility  = Visibility.Collapsed; // hide immediately, not waiting for MediaOpened

        // Show music view for audio files, hide for video
        bool isAudio = AudioExts.Contains(System.IO.Path.GetExtension(path));
        if (isAudio) ShowMusicView(path);
        else         HideMusicView();

        _player.Open(new Uri(path));
        _hasSource = true;
        // Start polling for when media is ready to play
        _autoPlayAttempts = 0;
        _autoPlay.Stop();
        _autoPlay.Start();
        RefreshLibraryUI(); // highlight current
    }

    private void OpenDialog()
    {
        var dlg = new Microsoft.Win32.OpenFileDialog
        {
            Filter = "Media Files|*.mp4;*.m4v;*.mkv;*.wmv;*.avi;*.mov;*.mp3;*.m4a;*.aac;*.flac;*.wav;*.ogg;*.wma|Video Files|*.mp4;*.m4v;*.mkv;*.wmv;*.avi;*.mov|Audio Files|*.mp3;*.m4a;*.aac;*.flac;*.wav;*.ogg;*.wma|All Files|*.*",
        };
        if (dlg.ShowDialog() == true) LoadFile(dlg.FileName);
        Focus();
    }

    private void TogglePlay()
    {
        if (!_hasSource) return;
        if (_playing) { _player.Pause(); SetPlaying(false); }
        else          { _player.Play();  SetPlaying(true);  }
    }

    private void SetPlaying(bool v)
    {
        _playing       = v;
        _playIcon.Data = Geometry.Parse(v ? Icons.Pause : Icons.Play);
        if (!v) { _hide.Stop(); FadeOverlay(true); }
    }

    private void Seek(double sec)
    {
        if (!_hasSource || _seekDur <= 0) return;
        double p = Math.Clamp(_player.Position.TotalSeconds + sec, 0, _seekDur);
        _player.Position = TimeSpan.FromSeconds(p);
    }

    private void ToggleMute()
    {
        _muted = !_muted;
        if (_muted) { _savedVol = _vol.Value; _player.Volume = 0; _volIcon.Text = "🔇"; }
        else        { _player.Volume = _savedVol; _vol.Value = _savedVol; _volIcon.Text = "🔊"; }
    }

    private void ToggleFullscreen()
    {
        if (WindowStyle == WindowStyle.None) { ExitFullscreen(); return; }
        _savedStyle = WindowStyle;
        _savedState = WindowState;
        WindowStyle = WindowStyle.None;
        WindowState = WindowState.Maximized;
    }

    private void ExitFullscreen()
    {
        WindowStyle = _savedStyle;
        WindowState = _savedState;
    }

    // ─────────────────────────────────────────────────────────
    //  Button factories
    // ─────────────────────────────────────────────────────────
    private WpfButton MakePlayBtn()
    {
        _playIcon.Data    = Geometry.Parse(Icons.Play);
        _playIcon.Fill    = WpfBrushes.Black;
        _playIcon.Stretch = Stretch.Uniform;
        _playIcon.Width   = 20;
        _playIcon.Height  = 20;
        var b = new WpfButton
        {
            Content   = _playIcon,
            Width     = 44,
            Height    = 44,
            Focusable = false,
            Cursor    = WpfCursors.Hand,
            Margin    = new Thickness(6, 0, 6, 0),
            Template  = BuildBtnTemplate(isPlay: true),
        };
        b.Click += (_, _) => { TogglePlay(); BumpOverlay(); Focus(); };
        return b;
    }

    private static WpfButton MakeIconBtn(string data, string tip, Action act)
    {
        var icon = new System.Windows.Shapes.Path
        {
            Data    = Geometry.Parse(data),
            Fill    = WpfBrushes.White,
            Stretch = Stretch.Uniform,
            Width   = 16,
            Height  = 16,
        };
        var b = new WpfButton
        {
            Content   = icon,
            ToolTip   = tip,
            Width     = 36,
            Height    = 36,
            Focusable = false,
            Cursor    = WpfCursors.Hand,
            Margin    = new Thickness(2, 0, 2, 0),
            Template  = BuildBtnTemplate(isPlay: false),
        };
        b.Click += (_, _) => act();
        return b;
    }

    private static WpfButton MakeTextBtn(string text, Action act)
    {
        var b = new WpfButton
        {
            Content    = text,
            Height     = 28,
            FontSize   = 12,
            Foreground = WpfBrushes.White,
            Focusable  = false,
            Cursor     = WpfCursors.Hand,
            Margin     = new Thickness(0, 0, 6, 0),
            Padding    = new Thickness(12, 0, 12, 0),
            Template   = BuildBtnTemplate(isPlay: false, radius: 6, isPill: true),
        };
        b.Click += (_, _) => act();
        return b;
    }

    private static ControlTemplate BuildBtnTemplate(bool isPlay, double radius = 8, bool isPill = false)
    {
        var t  = new ControlTemplate(typeof(WpfButton));
        var bd = new FrameworkElementFactory(typeof(Border));
        bd.Name = "Bd";
        bd.SetValue(Border.BackgroundProperty,
            isPlay ? (Brush)WpfBrushes.White : System.Windows.Media.Brushes.Transparent);
        bd.SetValue(Border.CornerRadiusProperty,
            isPlay ? new CornerRadius(22) : new CornerRadius(radius));
        var cp = new FrameworkElementFactory(typeof(ContentPresenter));
        cp.SetValue(ContentPresenter.HorizontalAlignmentProperty, WpfHAlign.Center);
        cp.SetValue(ContentPresenter.VerticalAlignmentProperty,   WpfVAlign.Center);
        if (isPill) cp.SetValue(ContentPresenter.MarginProperty, new Thickness(12, 0, 12, 0));
        bd.AppendChild(cp);
        t.VisualTree = bd;
        var hov = new Trigger { Property = UIElement.IsMouseOverProperty, Value = true };
        hov.Setters.Add(new Setter(
            Border.BackgroundProperty,
            isPlay
                ? (object)new SolidColorBrush(WpfColor.FromRgb(220, 220, 220))
                : new SolidColorBrush(WpfColor.FromArgb(55, 255, 255, 255)),
            "Bd"));
        t.Triggers.Add(hov);
        return t;
    }

    // ─────────────────────────────────────────────────────────
    //  Helpers
    // ─────────────────────────────────────────────────────────
    private static StackPanel MakeRow(WpfHAlign ha) => new()
    {
        Orientation         = WpfOri.Horizontal,
        HorizontalAlignment = ha,
        VerticalAlignment   = WpfVAlign.Center,
    };

    private static void MakeTimeBlock(TextBlock tb, double ml, double mr)
    {
        tb.Text              = "0:00";
        tb.Foreground        = new SolidColorBrush(WpfColor.FromRgb(210, 210, 210));
        tb.FontSize          = 11;
        tb.VerticalAlignment = WpfVAlign.Center;
        tb.Margin            = new Thickness(ml, 0, mr, 0);
    }

    private static string Fmt(double sec)
    {
        var t = TimeSpan.FromSeconds(Math.Max(0, sec));
        return t.Hours > 0 ? t.ToString(@"h\:mm\:ss") : t.ToString(@"m\:ss");
    }

    private void Log(string msg)
    {
        try { File.AppendAllText(_log, $"[{DateTime.Now:HH:mm:ss.fff}] {msg}\n"); } catch { }
    }

    private static class Icons
    {
        public const string Play       = "M8 5v14l11-7z";
        public const string Pause      = "M6 19h4V5H6v14zm8-14v14h4V5h-4z";
        public const string Back5      = "M11 18V6l-8.5 6 8.5 6zm.5-6l8.5 6V6l-8.5 6z";
        public const string Fwd5       = "M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z";
        public const string Prev       = "M6 6h2v12H6zm3.5 6 8.5 6V6z";
        public const string Next       = "M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z";
        public const string Fullscreen = "M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z";
    }
}

// ─────────────────────────────────────────────────────────────
//  GridLengthAnimation — WPF doesn't include one natively
// ─────────────────────────────────────────────────────────────
public class GridLengthAnimation : System.Windows.Media.Animation.AnimationTimeline
{
    public static readonly DependencyProperty FromProperty =
        DependencyProperty.Register(nameof(From), typeof(GridLength), typeof(GridLengthAnimation));
    public static readonly DependencyProperty ToProperty =
        DependencyProperty.Register(nameof(To), typeof(GridLength), typeof(GridLengthAnimation));
    public static readonly DependencyProperty EasingFunctionProperty =
        DependencyProperty.Register(nameof(EasingFunction), typeof(IEasingFunction), typeof(GridLengthAnimation));

    public GridLength From
    {
        get => (GridLength)GetValue(FromProperty);
        set => SetValue(FromProperty, value);
    }
    public GridLength To
    {
        get => (GridLength)GetValue(ToProperty);
        set => SetValue(ToProperty, value);
    }
    public IEasingFunction EasingFunction
    {
        get => (IEasingFunction)GetValue(EasingFunctionProperty);
        set => SetValue(EasingFunctionProperty, value);
    }

    public override Type TargetPropertyType => typeof(GridLength);

    protected override System.Windows.Freezable CreateInstanceCore() => new GridLengthAnimation();

    public override object GetCurrentValue(object defaultOriginValue, object defaultDestinationValue,
        System.Windows.Media.Animation.AnimationClock animationClock)
    {
        double from = From.Value;
        double to   = To.Value;
        double progress = animationClock.CurrentProgress ?? 0;
        if (EasingFunction != null) progress = EasingFunction.Ease(progress);
        return new GridLength(from + (to - from) * progress);
    }
}
