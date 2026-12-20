// SPDX-License-Identifier: BSD-3-Clause
//
// Single-stream native binaural spatial engine using Google Oboe (AAudio
// exclusive low-latency Float32) + Valve Steam Audio (libphonon.so).
//
// Replaces 33 separate Android AudioTracks with one hardware-paced Float32
// stereo stream:
//   - Direct per-channel bilinear MIT KEMAR HRTF (no 32-bus VBAP double-panning)
//   - Near-field (< 1.0 m) proximity gain, low-shelf warmth, and head-shadowing ILD
//   - 4th-order Linkwitz-Riley (LR4) 90 Hz bass split (flat in-phase sum)
//   - Occlusion & distance air absorption (bypassed when unoccluded <= 2 m)
//   - 8-comb / 4-allpass Order-1 AmbiX room reverb rotated to 90 Hz head pose
//     and binauralized via Steam Audio, phase-locked with the dry stems
//   - Single transparent master soft-limiter before the lock-free Oboe ring buffer

#pragma once

#include <oboe/Oboe.h>
#include <phonon.h>

#include <atomic>
#include <cstdint>
#include <mutex>
#include <vector>

class BinauralEngine : public oboe::AudioStreamDataCallback,
                       public oboe::AudioStreamErrorCallback {
public:
    static constexpr int kMaxSources = 64;
    static constexpr int kFrameSize = 240;     // 5 ms at 48 kHz; 960 = 4 * 240 exact
    static constexpr int kRingFrames = 8192;   // ~170 ms SPSC stereo ring capacity
    static constexpr int kRingMask = kRingFrames - 1;
    static constexpr int kTargetBuffered = 2880; // 60 ms producer pacing target

    BinauralEngine() = default;
    ~BinauralEngine() override;

    /** Initialize Steam Audio context/HRTF and open Oboe Float32 stereo stream. */
    bool start(int sampleRate, int blockFrames);

    /** Stop Oboe stream and release all Steam Audio resources. */
    void stop();

    /** Pause/resume Oboe output (flushes ring on pause for instant silence). */
    void setPaused(bool paused);

    /** Flush queued ring-buffer audio (on seek / track change). */
    void flush();

    /**
     * Live 90 Hz listener head pose in Meta Spatial world space (+X right, +Y up, +Z front).
     * Thread-safe; called from main/frame thread at 90 Hz.
     */
    void setListenerPose(float px, float py, float pz,
                         float fx, float fy, float fz,
                         float ux, float uy, float uz);

    /**
     * Per-source parameters (9 floats per source):
     *   worldX, worldY, worldZ, distanceM, gain, spreadDeg, occlusion01, elevDeg, azDeg
     */
    void setSources(const float* params, int count);

    /** Room size in metres and absorption (0..1) for Sabine reverb. */
    void setRoom(float width, float depth, float height, float absorption);

    /** Reverb wet mix 0..100%. */
    void setWet(int percent);

    /** 0 = Realistic (-12 dB / 1800 Hz), 1 = Bunker (-100% / 400 Hz). */
    void setOcclusionMode(int mode);

    /**
     * Render `sources` mono stems of `frames` (planar [source][frame]) through
     * per-channel Steam Audio HRTF + near-field + AmbiX reverb and push the
     * resulting stereo Float32 block into the lock-free Oboe ring buffer.
     * Blocks briefly when the ring buffer is full to pace the V8 render thread.
     */
    bool processAndEnqueue(const float* stems, int sources, int frames);

    // oboe::AudioStreamDataCallback
    oboe::DataCallbackResult onAudioReady(
        oboe::AudioStream* stream, void* audioData, int32_t numFrames) override;

    // oboe::AudioStreamErrorCallback
    void onErrorAfterClose(oboe::AudioStream* stream, oboe::Result error) override;

    bool isRunning() const { return running_.load(std::memory_order_acquire); }

private:
    struct Biquad {
        float b0 = 1.f, b1 = 0.f, b2 = 0.f, a1 = 0.f, a2 = 0.f;
        float z1 = 0.f, z2 = 0.f;
        void reset() { z1 = z2 = 0.f; }
        inline float process(float x) {
            const float y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            return y;
        }
    };

    struct Comb {
        std::vector<float> buf;
        int idx = 0;
        float damp = 0.30f;
        float g = 0.8f;
        float store = 0.f;
        inline float process(float x) {
            const float y = buf[size_t(idx)];
            store = y * (1.f - damp) + store * damp;
            buf[size_t(idx)] = x + store * g;
            if (++idx >= int(buf.size())) idx = 0;
            return y;
        }
    };

    struct Allpass {
        std::vector<float> buf;
        int idx = 0;
        inline float process(float x) {
            const float y = buf[size_t(idx)];
            buf[size_t(idx)] = x + y * 0.5f;
            if (++idx >= int(buf.size())) idx = 0;
            return y - x;
        }
    };

    struct ReverbChannel {
        Comb combs[8];
        Allpass allpasses[4];
        void configure(int sampleRate, float rt60, int offset, bool allocBuffers);
        float process(float x);
    };

    struct SourceState {
        IPLBinauralEffect binaural = nullptr;
        Biquad lp1, lp2, hp1, hp2;
        float airState = 0.f;
        float airCoef = 1.f;
        float nearWarmState = 0.f;
        float highGain = 0.f, tgtHigh = 0.f;
        float lowGain = 0.f, tgtLow = 0.f;
        float wx = 0.f, wy = 1.4f, wz = 1.8f;
        float dist = 1.8f;
        float spread = 0.f;
    };

    struct ListenerPose {
        float px = 0.f, py = 1.4f, pz = 0.f;
        float fx = 0.f, fy = 0.f, fz = 1.f;
        float ux = 0.f, uy = 1.f, uz = 0.f;
    };

    bool openStream();
    void ensureBinauralEffect(int s);
    void rebuildReverb(bool allocBuffers);
    void enqueueStereo(const float* interleaved, int frames);

    static void lowPassCoef(Biquad& q, float sampleRate, float hz);
    static void highPassCoef(Biquad& q, float sampleRate, float hz);

    int sampleRate_ = 48000;
    int blockFrames_ = 960;
    std::atomic<bool> running_{false};
    std::atomic<bool> paused_{false};

    // Oboe stream + lock-free SPSC stereo ring buffer
    std::shared_ptr<oboe::AudioStream> stream_;
    std::vector<float> ring_; // kRingFrames * 2
    std::atomic<uint32_t> writePos_{0};
    std::atomic<uint32_t> readPos_{0};

    // Steam Audio handles
    IPLContext iplContext_ = nullptr;
    IPLHRTF iplHrtf_ = nullptr;
    IPLAmbisonicsRotationEffect iplAmbiRot_ = nullptr;
    IPLAmbisonicsBinauralEffect iplAmbiBin_ = nullptr;

    // Scratch planar buffers (kFrameSize each)
    float monoIn_[kFrameSize] = {};
    float lowSum_[kFrameSize] = {};
    float binOutL_[kFrameSize] = {};
    float binOutR_[kFrameSize] = {};
    float mixL_[kFrameSize] = {};
    float mixR_[kFrameSize] = {};
    float ambiWorld_[4][kFrameSize] = {};
    float ambiRot_[4][kFrameSize] = {};
    float revBinL_[kFrameSize] = {};
    float revBinR_[kFrameSize] = {};
    std::vector<float> interleavedOut_;

    // Source & listener state
    std::mutex paramMutex_;
    ListenerPose listener_;
    SourceState src_[kMaxSources];
    int sourceCount_ = 0;

    // Reverb state (AmbiX W, Y, Z, X)
    ReverbChannel reverb_[4];
    std::vector<float> preDelay_[4];
    int preDelaySamples_ = 0;
    int preDelayIdx_ = 0;
    float roomWidth_ = 4.f, roomDepth_ = 5.f, roomHeight_ = 2.6f;
    float absorption_ = 0.25f;
    float wet_ = 0.25f;
    int occlusionMode_ = 0;
};
