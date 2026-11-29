// Host-side playback session for the Xbox shell: one engine thread driving the
// ChakraCore-hosted engine, with a pure WinRT AudioGraph pulling PCM through an
// AudioFrameInputNode (float32 interleaved stereo @ 48 kHz) — the direct analog
// of the XR/Android host's AudioTrack(float32) sink. No media-stack wrapper and
// no audio library: the graph is the platform's own PCM API.
//
// Threading model (same discipline as PlaybackSession.renderLoop + PcmRing on
// Android):
//  - the engine thread owns ChakraCore (the JS context is bound to that
//    thread) and renders AHEAD into a small float ring;
//  - the graph's QuantumStarted handler (graph worker thread) drains the ring
//    into an AudioFrame and zero-fills any shortfall (underrun/pause = silence).
//    It never touches the engine.
//
// API facts used below are from Microsoft docs (see README "Verified surface"):
//  - AudioGraph.CreateAsync -> CreateAudioGraphResult (Status, Graph);
//    CreateDeviceOutputNodeAsync -> CreateAudioDeviceOutputNodeResult
//    (Status, DeviceOutputNode); "Only 32-bit float formats are supported"
//    (AudioGraphSettings.EncodingProperties) — AudioEncodingProperties.CreatePcm
//    with Subtype = MediaEncodingSubtypes.Float is the documented float form.
//    learn.microsoft.com/windows/uwp/audio-video-camera/audio-graphs
//  - AudioFrameInputNode: QuantumStarted -> FrameInputNodeQuantumStartedEventArgs
//    .RequiredSamples; "For minimum latency, only provide the required amount of
//    samples"; pass the frame via AddFrame (same page).
//  - AudioFrame buffer access is COM interop: the IMemoryBufferByteAccess
//    declaration below is verbatim from
//    learn.microsoft.com/windows/uwp/audio-video-camera/custom-audio-effects
//    ("Accessing the data buffer of a AudioFrame requires COM interop").
//  - Background audio: with uap3:Capability backgroundMediaPlayback "all media
//    playback APIs become background enabled ... MediaPlayer, AudioGraph,
//    XAudio2" (Background media playback sample); SMTC is wired manually in
//    Smtc.cs per learn.microsoft.com/windows/apps/develop/media-playback/
//    system-media-transport-controls.
using System;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using Windows.Foundation;
using Windows.Media;
using Windows.Media.Audio;
using Windows.Media.MediaProperties;
using Windows.Media.Render;

namespace ModplayXbox;

[ComImport]
[Guid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
unsafe interface IMemoryBufferByteAccess
{
    void GetBuffer(out byte* buffer, out uint capacity);
}

internal sealed class EnginePlayer : IDisposable
{
    internal const uint SampleRate = 48000;
    internal const int Channels = 2;
    // Engine render granularity (~42.7 ms of audio per chunk at 48 kHz).
    internal const int RenderChunkFrames = 2048;

    // Render-ahead depth: ~128 ms of audio. Small enough that the reported
    // position stays close to what is audible, large enough to absorb thread
    // scheduling jitter around the ~10 ms graph quanta.
    private const int HighWaterFloats = 6144 * Channels;
    private const int RingCapacityFloats = (int)SampleRate * Channels; // 1 s

    private readonly BlockingCollection<Action> _jobs = new();
    private readonly Thread _thread;
    private readonly TaskCompletionSource<bool> _ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private ModplayEngine? _engine;

    // Pure WinRT PCM output.
    private AudioGraph? _graph;
    private AudioFrameInputNode? _inputNode;

    // Float32 interleaved-stereo ring (the PcmRing shape): _ringCount floats at
    // _ring[0.._ringCount). The engine thread appends, the quantum handler
    // drains; both under _ringLock.
    private readonly float[] _ring = new float[RingCapacityFloats];
    private readonly object _ringLock = new();
    private int _ringCount;

    // Transport state. Mutated only on the engine thread (jobs + render loop);
    // _playing is volatile because the quantum handler reads it.
    private volatile bool _playing;
    private bool _paused;

    /// <summary>Raised (engine thread) when the engine reports end of track.</summary>
    internal event Action? Ended;

    internal EnginePlayer(string engineScript)
    {
        _thread = new Thread(() =>
        {
            while (true)
            {
                Action? job = null;
                try
                {
                    if (!_jobs.TryTake(out job, 20 /* ms — also paces render-ahead */))
                    {
                        if (_jobs.IsCompleted) break;
                    }
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                if (job is not null)
                {
                    try { job(); }
                    catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"[engine] {ex}"); }
                }
                RenderAhead();
            }
        })
        {
            IsBackground = true,
            Name = "modplay-engine",
        };
        _thread.Start();
        Post(() =>
        {
            _engine = new ModplayEngine(engineScript);
            _ready.TrySetResult(true);
        });
        _audioTask = InitAudioAsync();
    }

    private readonly Task _audioTask;

    internal Task Ready => Task.WhenAll(_ready.Task, _audioTask);

    /// <summary>Loads a module (or streamed file) as __modplay.load(bytes, name).</summary>
    internal Task LoadAsync(byte[] bytes, string name)
    {
        var tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() =>
        {
            _playing = false;
            _paused = false;
            ClearRing();
            _engine!.Load(bytes, name);
            _engine.Command("{\"type\":\"setSampleRate\",\"value\":48000}");
            tcs.TrySetResult(true);
        });
        return tcs.Task;
    }

    /// <summary>Starts or resumes playback (engine play handles both).</summary>
    internal void Play()
    {
        Post(() =>
        {
            if (_playing && !_paused) return;
            if (!_paused) ClearRing(); // fresh start/replay: drop stale render-ahead
            _engine!.Command("{\"type\":\"play\"}");
            _paused = false;
            _playing = true;
        });
    }

    /// <summary>Pauses. The ring is kept: it is the exact continuation point.</summary>
    internal void Pause()
    {
        Post(() =>
        {
            if (!_playing || _paused) return;
            _playing = false;
            _paused = true;
            _engine!.Command("{\"type\":\"pause\"}");
        });
    }

    internal void Stop()
    {
        Post(() =>
        {
            _playing = false;
            _paused = false;
            ClearRing();
            _engine!.Command("{\"type\":\"stop\"}");
        });
    }

    /// <summary>Seeks (engine seekTime); drops the render-ahead around the old position.</summary>
    internal void Seek(TimeSpan position)
    {
        Post(() =>
        {
            _engine!.Command($"{{\"type\":\"seek\",\"positionMs\":{position.TotalMilliseconds:0}}}");
            ClearRing();
        });
    }

    /// <summary>Runs one out-android JSON command on the engine thread.</summary>
    internal Task<string> QueryAsync(string commandJson)
    {
        var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() => tcs.TrySetResult(_engine!.Command(commandJson)));
        return tcs.Task;
    }

    /// <summary>Returns the out-android snapshot JSON (track/state/settings).</summary>
    internal Task<string> SnapshotAsync()
    {
        var tcs = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(() => tcs.TrySetResult(_engine!.Snapshot()));
        return tcs.Task;
    }

    public void Dispose()
    {
        _playing = false;
        _jobs.CompleteAdding();
        _thread.Join(2000);
        _inputNode?.Dispose();
        _graph?.Dispose();
        _inputNode = null;
        _graph = null;
        if (_engine is not null)
        {
            _engine.Dispose();
            _engine = null;
        }
        _jobs.Dispose();
    }

    private void Post(Action job) => _jobs.Add(job);

    private void ClearRing()
    {
        lock (_ringLock) { _ringCount = 0; }
    }

    // ------------------------------------------------------------------
    // pure WinRT PCM output (AudioGraph)
    // ------------------------------------------------------------------

    private async Task InitAudioAsync()
    {
        // The graph runs 32-bit float only ("Audio graphs" doc); CreatePcm with
        // Subtype = Float is the documented float encoding (custom-audio-effects).
        AudioEncodingProperties props = AudioEncodingProperties.CreatePcm(SampleRate, Channels, 32);
        props.Subtype = MediaEncodingSubtypes.Float;
        AudioGraphSettings settings = new AudioGraphSettings(AudioRenderCategory.Media)
        {
            EncodingProperties = props,
            // Normal speed only: the doc recommends capping this at 1 to keep
            // the graph's buffering (and our 128 MB background budget) minimal.
            MaxPlaybackSpeedFactor = 1,
        };
        // Quantum size stays at the 10 ms default: no DesiredSamplesPerQuantum.
        CreateAudioGraphResult result = await AudioGraph.CreateAsync(settings);
        if (result.Status != AudioGraphCreationStatus.Success)
        {
            throw new InvalidOperationException($"AudioGraph creation failed: {result.Status}");
        }
        _graph = result.Graph;
        _graph.UnrecoverableErrorOccurred += OnGraphError;

        CreateAudioDeviceOutputNodeResult outResult = await _graph.CreateDeviceOutputNodeAsync();
        if (outResult.Status != AudioDeviceNodeCreationStatus.Success)
        {
            throw new InvalidOperationException($"AudioDeviceOutputNode creation failed: {outResult.Status}");
        }
        AudioDeviceOutputNode outputNode = outResult.DeviceOutputNode;

        // The frame input node runs at the graph's own format (audio-graphs doc).
        _inputNode = _graph.CreateFrameInputNode(_graph.EncodingProperties);
        _inputNode.QuantumStarted += OnQuantumStarted;
        _inputNode.AddOutgoingConnection(outputNode);
        _inputNode.Start();
        _graph.Start();
    }

    private void OnGraphError(AudioGraph sender, AudioGraphUnrecoverableErrorOccurredEventArgs args)
    {
        if (args.Error == AudioGraphUnrecoverableError.None) return;
        System.Diagnostics.Debug.WriteLine($"[audio] unrecoverable graph error: {args.Error}");
        _playing = false;
    }

    /// <summary>
    /// Graph worker thread: hand the next quantum of PCM to the graph. Audio is
    /// taken from the ring while the transport runs; everything else (pause,
    /// underrun, before the first note) is silence. Never blocks on the engine.
    /// </summary>
    private void OnQuantumStarted(AudioFrameInputNode sender, FrameInputNodeQuantumStartedEventArgs args)
    {
        int frames = args.RequiredSamples;
        if (frames <= 0) return;
        int needed = frames * Channels;
        using AudioFrame frame = new AudioFrame((uint)(needed * sizeof(float)));
        using (AudioBuffer buffer = frame.LockBuffer(AudioBufferAccessMode.Write))
        using (IMemoryBufferReference reference = buffer.CreateReference())
        {
            unsafe
            {
                byte* dataInBytes;
                uint capacityInBytes;
                ((IMemoryBufferByteAccess)reference).GetBuffer(out dataInBytes, out capacityInBytes);
                float* dst = (float*)dataInBytes;
                lock (_ringLock)
                {
                    int copied = 0;
                    if (_playing)
                    {
                        copied = Math.Min(needed, _ringCount);
                        for (int i = 0; i < copied; i++) dst[i] = _ring[i];
                        if (copied > 0)
                        {
                            Array.Copy(_ring, copied, _ring, 0, _ringCount - copied);
                            _ringCount -= copied;
                        }
                    }
                    for (int i = copied; i < needed; i++) dst[i] = 0f;
                }
            }
        }
        sender.AddFrame(frame);
    }

    /// <summary>
    /// Engine thread: render ahead into the ring while the transport runs and
    /// the ring is below the high-water mark. The engine's render() returns
    /// empty only when stopped/paused/ended — with the transport marked running
    /// that means end of track.
    /// </summary>
    private void RenderAhead()
    {
        if (!_playing || _engine is null) return;
        while (_playing)
        {
            lock (_ringLock)
            {
                if (_ringCount > HighWaterFloats) return;
            }
            int floats = _engine.RenderInto(RenderChunkFrames);
            if (floats <= 0)
            {
                _playing = false;
                _paused = false;
                Ended?.Invoke();
                return;
            }
            lock (_ringLock)
            {
                int take = Math.Min(floats, _ring.Length - _ringCount);
                if (take > 0)
                {
                    Array.Copy(_engine.RenderFloats, 0, _ring, _ringCount, take);
                    _ringCount += take;
                }
            }
        }
    }
}
