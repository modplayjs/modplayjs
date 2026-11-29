using System;
using Windows.ApplicationModel;
using Windows.ApplicationModel.Activation;
using Windows.System;
using Windows.UI.Xaml;
using Windows.UI.Xaml.Controls;
using Windows.UI.Xaml.Navigation;

namespace ModplayXbox;

/// <summary>
/// Single-process UWP app with background media playback (the manifest carries
/// uap3:Capability backgroundMediaPlayback). Lifecycle handlers follow the
/// documented pattern for background audio:
/// learn.microsoft.com/windows/uwp/audio-video-camera/background-audio
/// (EnteredBackground / LeavingBackground, plus the MemoryManager events).
/// </summary>
sealed partial class App : Application
{
    private bool _isInBackgroundMode;

    public App()
    {
        InitializeComponent();
        EnteredBackground += OnEnteredBackground;
        LeavingBackground += OnLeavingBackground;
        MemoryManager.AppMemoryUsageIncreased += OnAppMemoryUsageIncreased;
        MemoryManager.AppMemoryUsageLimitChanging += OnAppMemoryUsageLimitChanging;
    }

    protected override void OnLaunched(LaunchActivatedEventArgs e)
    {
        var rootFrame = Window.Current.Content as Frame;
        if (rootFrame is null)
        {
            rootFrame = new Frame();
            rootFrame.NavigationFailed += OnNavigationFailed;
            Window.Current.Content = rootFrame;
        }

        if (e.PrelaunchActivated == false && rootFrame.Content is null)
        {
            rootFrame.Navigate(typeof(MainPage), e.Arguments);
        }
        Window.Current.Activate();
    }

    private void OnNavigationFailed(object sender, NavigationFailedEventArgs e) =>
        throw new Exception("Failed to load Page " + e.SourcePageType.FullName);

    // Background memory budget on Xbox drops from 1 GB to 128 MB
    // (learn.microsoft.com/windows/uwp/launch-resume/reduce-memory-usage).
    // P2 sheds transient state here — the engine, the audio ring and the
    // loaded module must survive so background playback keeps running.
    private void OnEnteredBackground(object sender, EnteredBackgroundEventArgs e)
    {
        _isInBackgroundMode = true;
        ShedTransientMemory();
    }

    private void OnLeavingBackground(object sender, LeavingBackgroundEventArgs e) => _isInBackgroundMode = false;

    private void OnAppMemoryUsageIncreased(object sender, object e) =>
        System.Diagnostics.Debug.WriteLine($"[memory] usage {MemoryManager.AppMemoryUsage:N0} limit {MemoryManager.AppMemoryUsageLimit:N0}");

    private void OnAppMemoryUsageLimitChanging(object sender, AppMemoryUsageLimitChangingEventArgs e)
    {
        System.Diagnostics.Debug.WriteLine($"[memory] limit {e.OldLimit:N0} -> {e.NewLimit:N0}");
        // The limit is about to drop (backgrounding): shed what we can first.
        ShedTransientMemory();
    }

    /// <summary>
    /// Drop transient state and collect. Keeps playback alive on purpose: the
    /// ChakraCore runtime, the loaded module bytes and the PcmRing are the
    /// minimum working set while audio continues in the background.
    /// </summary>
    private void ShedTransientMemory()
    {
        if (Window.Current?.Content is Frame frame && frame.Content is MainPage page)
        {
            page.ShedTransientState();
        }
        GC.Collect();
    }
}
