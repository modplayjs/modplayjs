// Manual System Media Transport Controls integration for the Xbox shell.
// The audio sink is a raw AudioGraph (no MediaPlayer), so there is no automatic
// SMTC integration — the documented contract applies
// (learn.microsoft.com/windows/apps/develop/media-playback/
// system-media-transport-controls, "Use the system media transport controls for
// background audio"):
//   "If you are not using the automatic SMTC integration provided by MediaPlayer
//    you must manually integrate with the SMTC to enable background audio. At a
//    minimum, your app must enable the play and pause buttons ... Your app must
//    also handle the ButtonPressed event. If your app does not meet these
//    requirements, audio playback will stop when your app moves to the
//    background."
// This class is that integration: transport buttons (Xbox Guide / media
// remote), playback status, track metadata and the timeline (which also powers
// seek-from-SMTC via PlaybackPositionChangeRequested).
//
// API facts (same doc + the SystemMediaTransportControls class page):
//  - Windows.Media.SystemMediaTransportControls; the manual path gets the
//    instance from GetForCurrentView() ("Call GetForCurrentView to get an
//    instance of the SystemMediaTransportControls for current view").
//  - ButtonPressed is NOT raised on the UI thread — marshal before touching UI.
//  - DisplayUpdater: set Type (MediaPlaybackType.Music) even without other
//    metadata ("This value helps the system handle your media content
//    correctly, including preventing the screen saver from activating during
//    playback"), then MusicProperties + Update().
//  - Timeline: SystemMediaTransportControlsTimelineProperties needs StartTime,
//    EndTime and Position; MinSeekTime/MaxSeekTime must be set for
//    PlaybackPositionChangeRequested to fire, whose args carry
//    RequestedPlaybackPosition (PlaybackPositionChangeRequestedEventArgs
//    class page).
using System;
using Windows.Media;
using Windows.Storage.Streams;
using Windows.UI.Core;

namespace ModplayXbox;

internal sealed class SmtcTransport : IDisposable
{
    private readonly SystemMediaTransportControls _smtc;
    private readonly CoreDispatcher _dispatcher;
    private readonly Action _play;
    private readonly Action _pause;
    private readonly Action _stop;
    private readonly Action<TimeSpan> _seek;

    /// <summary>Must be constructed on the UI thread (GetForCurrentView).</summary>
    internal SmtcTransport(
        CoreDispatcher dispatcher,
        Action play,
        Action pause,
        Action stop,
        Action<TimeSpan> seek)
    {
        _dispatcher = dispatcher;
        _play = play;
        _pause = pause;
        _stop = stop;
        _seek = seek;
        _smtc = SystemMediaTransportControls.GetForCurrentView();
        _smtc.IsEnabled = true;
        // The manual background-audio contract requires play + pause at minimum;
        // stop is part of the transport set we support.
        _smtc.IsPlayEnabled = true;
        _smtc.IsPauseEnabled = true;
        _smtc.IsStopEnabled = true;
        _smtc.ButtonPressed += OnButtonPressed;
        _smtc.PlaybackPositionChangeRequested += OnPositionChangeRequested;
    }

    private void OnButtonPressed(
        SystemMediaTransportControls sender,
        SystemMediaTransportControlsButtonPressedEventArgs args)
    {
        // Not raised on the UI thread (docs) — marshal before touching UI state.
        _ = _dispatcher.RunAsync(CoreDispatcherPriority.Normal, () =>
        {
            switch (args.Button)
            {
                case SystemMediaTransportControlsButton.Play:
                    _play();
                    break;
                case SystemMediaTransportControlsButton.Pause:
                    _pause();
                    break;
                case SystemMediaTransportControlsButton.Stop:
                    _stop();
                    break;
            }
        });
    }

    private void OnPositionChangeRequested(
        SystemMediaTransportControls sender,
        PlaybackPositionChangeRequestedEventArgs args)
    {
        TimeSpan position = args.RequestedPlaybackPosition;
        _ = _dispatcher.RunAsync(CoreDispatcherPriority.Normal, () => _seek(position));
    }

    internal void SetStatus(MediaPlaybackStatus status) => _smtc.PlaybackStatus = status;

    /// <summary>Track metadata for the Guide / media remote display.</summary>
    internal void SetTrack(string title, string artist, RandomAccessStreamReference? thumbnail = null)
    {
        SystemMediaTransportControlsDisplayUpdater updater = _smtc.DisplayUpdater;
        updater.Type = MediaPlaybackType.Music;
        updater.MusicProperties.Title = title;
        updater.MusicProperties.Artist = artist;
        if (thumbnail is not null) updater.Thumbnail = thumbnail;
        updater.Update();
    }

    /// <summary>
    /// Timeline for the on-screen transport (docs: update ~every 5 s during
    /// playback and on every state change). Unknown length leaves the timeline
    /// unset, which keeps SMTC seek disabled for endless tracks.
    /// </summary>
    internal void UpdateTimeline(TimeSpan position, TimeSpan duration)
    {
        if (duration <= TimeSpan.Zero) return;
        var timeline = new SystemMediaTransportControlsTimelineProperties
        {
            StartTime = TimeSpan.Zero,
            MinSeekTime = TimeSpan.Zero,
            Position = position,
            MaxSeekTime = duration,
            EndTime = duration,
        };
        _smtc.UpdateTimelineProperties(timeline);
    }

    public void Dispose()
    {
        _smtc.ButtonPressed -= OnButtonPressed;
        _smtc.PlaybackPositionChangeRequested -= OnPositionChangeRequested;
    }
}
