using System;
using System.Collections.Generic;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Windows.Media;
using Windows.Storage;
using Windows.Storage.Pickers;
using Windows.Storage.Streams;
using Windows.UI.Xaml;
using Windows.UI.Xaml.Controls;
using Windows.UI.Xaml.Controls.Primitives;
using Windows.UI.Xaml.Navigation;

namespace ModplayXbox;

public sealed partial class MainPage : Page
{
    private EnginePlayer? _player;
    private SmtcTransport? _smtc;
    private readonly DispatcherTimer _timer;
    private readonly DispatcherTimer _seekDebounce;
    private readonly DispatcherTimer _patternTimer;
    private bool _updatingUi;
    private double _durationMs;
    private MediaPlaybackStatus _lastStatus = MediaPlaybackStatus.Closed;

    // Library (P1): the on-screen list, the scan in flight, and the cached
    // engineVersion that decides when a rescan is due.
    private List<LibraryEntry> _library = new();
    private CancellationTokenSource? _scanCts;
    private bool _scanning;
    private string _engineVersion = "";

    // Pattern pane (P1): rows of the pattern at the playhead, rebuilt only
    // when the pattern changes; follow-scroll keeps the current row visible.
    private bool _patternVisible;
    private int _patternShown = -1;
    private bool _patternBusy;

    public MainPage()
    {
        InitializeComponent();
        _timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        _timer.Tick += OnPollTick;
        // Seek from the slider (pointer, D-pad or media remote) is committed
        // after a short quiet period so a drag becomes one seek, not one per tick.
        _seekDebounce = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(400) };
        _seekDebounce.Tick += OnSeekDebounce;
        // Pattern rows advance every ~120 ms at speed 6; 150 ms is follow-smooth.
        _patternTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(150) };
        _patternTimer.Tick += OnPatternTick;
    }

    protected override async void OnNavigatedTo(NavigationEventArgs e)
    {
        base.OnNavigatedTo(e);
        try
        {
            // Manual SMTC (Smtc.cs) must be set up on the UI thread; it is what
            // keeps background playback alive now that the sink is a plain
            // AudioGraph instead of MediaPlayer.
            _smtc = new SmtcTransport(Dispatcher, DoPlay, DoPause, DoStop, DoSeek);

            var file = await StorageFile.GetFileFromApplicationUriAsync(new Uri("ms-appx:///engine/engine.js"));
            var script = await FileIO.ReadTextAsync(file);
            _player = new EnginePlayer(script);
            await _player.Ready;
            _player.Ended += OnEngineEnded;
            StatusText.Text = $"engine ready — {script.Length:N0} chars of engine.js in ChakraCore";
            _timer.Start();

            await StartLibraryScanAsync(force: false);
        }
        catch (Exception ex)
        {
            StatusText.Text = $"engine init failed: {ex.Message}";
        }
    }

    // ------------------------------------------------------------------
    // loading (shared by the file picker and the library list)
    // ------------------------------------------------------------------

    private async void OnPickClick(object sender, RoutedEventArgs e)
    {
        if (_player is null) return;
        try
        {
            var picker = new FileOpenPicker
            {
                SuggestedStartLocation = PickerLocationId.MusicLibrary,
            };
            foreach (var ext in LibraryScanner.SupportedFileTypes) picker.FileTypeFilter.Add(ext);

            var file = await picker.PickSingleFileAsync();
            if (file is null) return;
            await LoadFileAsync(file);
        }
        catch (Exception ex)
        {
            StatusText.Text = $"load failed: {ex.Message}";
        }
    }

    private async void OnLibraryItemClick(object sender, ItemClickEventArgs e)
    {
        if (_player is null) return;
        if (e.ClickedItem is LibraryEntry entry)
        {
            try
            {
                // removableStorage + the manifest FileTypeAssociation grant path
                // access to these files (app capability declarations docs).
                var file = await StorageFile.GetFileFromPathAsync(entry.Path);
                await LoadFileAsync(file);
            }
            catch (Exception ex)
            {
                StatusText.Text = $"load failed: {ex.Message}";
            }
        }
    }

    private async Task LoadFileAsync(StorageFile file)
    {
        if (_player is null) return;
        StatusText.Text = $"loading {file.Name}…";
        byte[] bytes;
        using (var stream = await file.OpenReadAsync())
        using (var reader = new DataReader(stream))
        {
            await reader.LoadAsync((uint)stream.Size);
            bytes = new byte[stream.Size];
            reader.ReadBytes(bytes);
        }

        await _player.LoadAsync(bytes, file.Name);

        // One snapshot for the track header + length (engine-entry
        // buildTrack/buildState: title, tracker, format, channels, durationMs).
        string title = file.Name;
        string info = "";
        string tracker = "";
        string format = "";
        _durationMs = 0;
        try
        {
            using JsonDocument doc = JsonDocument.Parse(await _player.SnapshotAsync());
            JsonElement track = doc.RootElement.GetProperty("track");
            JsonElement state = doc.RootElement.GetProperty("state");
            if (track.TryGetProperty("title", out var t) && t.GetString() is string s && s.Length > 0) title = s;
            format = track.TryGetProperty("format", out var f) ? f.GetString() ?? "" : "";
            tracker = track.TryGetProperty("tracker", out var tr) ? tr.GetString() ?? "" : "";
            int channels = track.TryGetProperty("channels", out var c) ? c.GetInt32() : 0;
            _durationMs = state.TryGetProperty("durationMs", out var d) ? d.GetDouble() : 0;
            info = $"{format} · {tracker} · {channels} ch · {file.Name}";
        }
        catch
        {
            info = file.Name;
        }

        _updatingUi = true;
        TitleText.Text = title;
        InfoText.Text = info;
        SeekBar.Maximum = Math.Max(1, _durationMs);
        SeekBar.Value = 0;
        _updatingUi = false;

        // Deterministic per-format cover tile (Android's accentColor stand-in),
        // pushed to the SMTC display as generated artwork.
        var artwork = await ArtworkTile.CreateAsync(format.Length > 0 ? format : title);
        _smtc?.SetTrack(title, tracker.Length > 0 ? tracker : "modplayjs", artwork);
        _smtc?.SetStatus(MediaPlaybackStatus.Stopped);
        _smtc?.UpdateTimeline(TimeSpan.Zero, TimeSpan.FromMilliseconds(_durationMs));
        _lastStatus = MediaPlaybackStatus.Stopped;
        _patternShown = -1; // the pane shows the new module's first pattern
        StatusText.Text = $"loaded {file.Name} ({bytes.Length:N0} bytes)";
    }

    // ------------------------------------------------------------------
    // transport
    // ------------------------------------------------------------------

    private void OnPlayClick(object sender, RoutedEventArgs e) => DoPlay();

    private void OnPauseClick(object sender, RoutedEventArgs e) => DoPause();

    private void OnStopClick(object sender, RoutedEventArgs e) => DoStop();

    private void DoPlay()
    {
        _player?.Play();
        SetStatus(MediaPlaybackStatus.Playing);
    }

    private void DoPause()
    {
        _player?.Pause();
        SetStatus(MediaPlaybackStatus.Paused);
    }

    private void DoStop()
    {
        _player?.Stop();
        SetStatus(MediaPlaybackStatus.Stopped);
    }

    private void DoSeek(TimeSpan position)
    {
        if (_player is null) return;
        _player.Seek(position);
    }

    private void SetStatus(MediaPlaybackStatus status)
    {
        if (status == _lastStatus) return;
        _lastStatus = status;
        _smtc?.SetStatus(status);
    }

    private void OnEngineEnded()
    {
        _ = Dispatcher.RunAsync(Windows.UI.Core.CoreDispatcherPriority.Normal, () =>
        {
            SetStatus(MediaPlaybackStatus.Stopped);
            StatusText.Text = "ended";
        });
    }

    private void OnSeekValueChanged(object sender, RangeBaseValueChangedEventArgs e)
    {
        if (_updatingUi || _player is null) return;
        _seekDebounce.Stop();
        _seekDebounce.Start();
    }

    private void OnSeekDebounce(object sender, object e)
    {
        _seekDebounce.Stop();
        DoSeek(TimeSpan.FromMilliseconds(SeekBar.Value));
    }

    // Fields match engine-entry.ts buildState(): playing, paused, ended,
    // positionMs, ord, row, pattern. The poll is the full snapshot at 2 Hz —
    // the engine's documented snapshot cadence — so it also feeds the channel
    // strip (channels[]); the 150 ms pattern poll stays on the cheap playhead.
    private async void OnPollTick(object sender, object e)
    {
        if (_player is null) return;
        try
        {
            var json = await _player.SnapshotAsync();
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            var state = root.GetProperty("state");
            double ms = state.GetProperty("positionMs").GetDouble();
            bool playing = state.GetProperty("playing").GetBoolean();
            bool paused = state.GetProperty("paused").GetBoolean();
            bool ended = state.GetProperty("ended").GetBoolean();
            int pattern = state.GetProperty("pattern").GetInt32();
            int row = state.GetProperty("row").GetInt32();

            string stateText = playing ? "playing" : paused ? "paused" : ended ? "ended" : "stopped";
            string pos = TimeSpan.FromMilliseconds(ms).ToString(@"hh\:mm\:ss");
            string dur = _durationMs > 0 ? TimeSpan.FromMilliseconds(_durationMs).ToString(@"hh\:mm\:ss") : "--:--:--";
            PositionText.Text = $"{stateText} — {pos} / {dur} — pattern {pattern} row {row}";

            _updatingUi = true;
            SeekBar.Value = Math.Min(ms, SeekBar.Maximum);
            _updatingUi = false;

            SetStatus(playing ? MediaPlaybackStatus.Playing : paused ? MediaPlaybackStatus.Paused : MediaPlaybackStatus.Stopped);
            _smtc?.UpdateTimeline(TimeSpan.FromMilliseconds(ms), TimeSpan.FromMilliseconds(_durationMs));

            if (root.TryGetProperty("channels", out var chans) && chans.ValueKind == JsonValueKind.Array)
            {
                UpdateChannelStrip(chans);
            }
        }
        catch
        {
            // Polling must never crash the UI; ignore transient parse errors.
        }
    }

    // ------------------------------------------------------------------
    // channel strip (mute / solo per tracker channel)
    // ------------------------------------------------------------------

    private readonly List<(ToggleButton Mute, Button Solo)> _channelButtons = new();
    private int _channelCount = -1;

    private void EnsureChannelButtons(int n)
    {
        if (n == _channelCount) return;
        _channelCount = n;
        _channelButtons.Clear();
        ChannelPanel.Children.Clear();
        for (int i = 0; i < n; i++)
        {
            var mute = new ToggleButton
            {
                Content = $"C{i + 1}",
                MinWidth = 64,
                Tag = i,
            };
            mute.Click += OnMuteClick;
            var solo = new Button
            {
                Content = "S",
                MinWidth = 28,
                Tag = i,
                Opacity = 0.5,
            };
            solo.Click += OnSoloClick;
            var tile = new StackPanel { Spacing = 4 };
            tile.Children.Add(mute);
            tile.Children.Add(solo);
            ChannelPanel.Children.Add(tile);
            _channelButtons.Add((mute, solo));
        }
    }

    private void UpdateChannelStrip(JsonElement channels)
    {
        int n = channels.GetArrayLength();
        EnsureChannelButtons(n);
        for (int i = 0; i < n && i < _channelButtons.Count; i++)
        {
            JsonElement ch = channels[i];
            bool muted = ch.TryGetProperty("muted", out var mu) && mu.GetBoolean();
            bool solo = ch.TryGetProperty("solo", out var so) && so.GetBoolean();
            bool canMute = !ch.TryGetProperty("canMute", out var cm) || cm.GetBoolean();
            var (mute, soloButton) = _channelButtons[i]!;
            // ToggleButton.Click is a user gesture only — programmatic
            // IsChecked updates do not raise it.
            mute.IsChecked = muted;
            mute.IsEnabled = canMute;
            soloButton.Opacity = solo ? 1.0 : 0.5;
            soloButton.IsEnabled = canMute;
        }
    }

    private void OnMuteClick(object sender, RoutedEventArgs e)
    {
        if (sender is ToggleButton b && b.Tag is int i)
        {
            SendCommand($"{{\"type\":\"toggleChannelMute\",\"index\":{i}}}");
        }
    }

    private void OnSoloClick(object sender, RoutedEventArgs e)
    {
        if (sender is Button b && b.Tag is int i)
        {
            SendCommand($"{{\"type\":\"soloChannel\",\"index\":{i}}}");
        }
    }

    private void OnMuteAllClick(object sender, RoutedEventArgs e) => SendCommand("{\"type\":\"muteAllChannels\"}");

    private void OnUnmuteAllClick(object sender, RoutedEventArgs e) => SendCommand("{\"type\":\"unmuteAllChannels\"}");

    private void OnResetChannelsClick(object sender, RoutedEventArgs e) => SendCommand("{\"type\":\"resetChannels\"}");

    private void SendCommand(string json)
    {
        // Fire and forget: the 2 Hz snapshot poll refreshes the strip state.
        if (_player is not null) _ = _player.QueryAsync(json);
    }

    // ------------------------------------------------------------------
    // library (P1: offline USB scanner)
    // ------------------------------------------------------------------

    private async void OnRescanClick(object sender, RoutedEventArgs e) =>
        await StartLibraryScanAsync(force: true);

    private async Task StartLibraryScanAsync(bool force)
    {
        if (_player is null || _scanning) return;
        _scanning = true;
        try
        {
            _engineVersion = await GetEngineVersionAsync();
            // Cache first: the list appears instantly, the scan refreshes it.
            var cache = await LibraryScanner.LoadCacheAsync();
            if (cache is not null && !force)
            {
                _library = cache.Entries;
                RefreshLibraryList();
            }
            if (cache is null || force || cache.EngineVersion != _engineVersion)
            {
                await ScanLibraryAsync();
            }
        }
        finally
        {
            _scanning = false;
        }
    }

    private async Task ScanLibraryAsync()
    {
        _scanCts?.Cancel();
        var cts = _scanCts = new CancellationTokenSource();
        LibraryStatus.Text = "scanning USB…";
        try
        {
            var entries = await LibraryScanner.ScanAsync(cts.Token);
            if (cts.IsCancellationRequested) return;
            _library = entries;
            RefreshLibraryList();
            LibraryStatus.Text = entries.Count > 0 ? $"{entries.Count} tracks" : "no modules on USB";
            await LibraryScanner.SaveCacheAsync(new LibraryCache
            {
                EngineVersion = _engineVersion,
                Entries = entries,
            });
        }
        catch (OperationCanceledException)
        {
            // A newer scan replaced this one.
        }
        catch (Exception ex)
        {
            LibraryStatus.Text = $"scan failed: {ex.Message}";
        }
    }

    private void RefreshLibraryList()
    {
        LibraryList.ItemsSource = null;
        LibraryList.ItemsSource = _library;
    }

    private async Task<string> GetEngineVersionAsync()
    {
        try
        {
            using JsonDocument doc = JsonDocument.Parse(await _player!.SnapshotAsync());
            return doc.RootElement.TryGetProperty("engineVersion", out var v) ? v.GetString() ?? "" : "";
        }
        catch
        {
            return "";
        }
    }

    // ------------------------------------------------------------------
    // pattern pane (P1)
    // ------------------------------------------------------------------

    private void OnPatternClick(object sender, RoutedEventArgs e)
    {
        _patternVisible = !_patternVisible;
        PatternList.Visibility = _patternVisible ? Visibility.Visible : Visibility.Collapsed;
        PatternButton.Content = _patternVisible ? "Hide pattern" : "Pattern view";
        if (_patternVisible)
        {
            _patternShown = -1;
            _patternTimer.Start();
        }
        else
        {
            _patternTimer.Stop();
        }
    }

    private async void OnPatternTick(object sender, object e)
    {
        if (_player is null || _patternBusy || !_patternVisible) return;
        _patternBusy = true;
        try
        {
            // playhead is cheap and carries both the pattern index (for
            // content) and the row (for follow).
            int pattern = -1;
            int row = 0;
            using (var doc = JsonDocument.Parse(await _player.QueryAsync("{\"type\":\"playhead\"}")))
            {
                var root = doc.RootElement;
                pattern = root.GetProperty("pattern").GetInt32();
                row = root.GetProperty("row").GetInt32();
            }
            if (pattern != _patternShown)
            {
                await LoadPatternAsync(pattern);
                _patternShown = pattern;
            }
            if (row >= 0 && row < PatternList.Items.Count)
            {
                PatternList.ScrollIntoView(PatternList.Items[row]);
            }
        }
        catch
        {
            // Pane polling must never crash the UI.
        }
        finally
        {
            _patternBusy = false;
        }
    }

    private async Task LoadPatternAsync(int patternIndex)
    {
        // engine-entry patternObject(): { pattern, rows, channels, cells } with
        // preformatted tracker text ("C-4 01 40 A0F") row-major.
        var json = await _player!.QueryAsync($"{{\"type\":\"getPattern\",\"pattern\":{patternIndex}}}");
        using JsonDocument doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        int rows = root.GetProperty("rows").GetInt32();
        int channels = root.GetProperty("channels").GetInt32();
        var cells = root.GetProperty("cells");
        var lines = new List<string>(rows);
        for (int r = 0; r < rows; r++)
        {
            string line = r.ToString("D2");
            for (int c = 0; c < channels; c++)
            {
                int i = r * channels + c;
                line += " " + (i < cells.GetArrayLength() ? cells[i].GetString() ?? "..." : "...");
            }
            lines.Add(line);
        }
        PatternList.ItemsSource = lines;
    }

    // ------------------------------------------------------------------
    // P2: background memory discipline (App.xaml.cs drives this)
    // ------------------------------------------------------------------

    internal void ShedTransientState()
    {
        _scanCts?.Cancel();
        _patternShown = -1;
        if (!_patternVisible)
        {
            PatternList.ItemsSource = null;
        }
    }
}
