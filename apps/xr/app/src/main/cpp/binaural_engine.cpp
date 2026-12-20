// SPDX-License-Identifier: BSD-3-Clause
#include "binaural_engine.h"
#include "spatial_bus_mixer.h"

#include <android/log.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstring>
#include <thread>

#define BLOGI(...) __android_log_print(ANDROID_LOG_INFO, "modplay-binaural", __VA_ARGS__)
#define BLOGE(...) __android_log_print(ANDROID_LOG_ERROR, "modplay-binaural", __VA_ARGS__)

namespace {

constexpr float kPi = 3.14159265358979f;
constexpr float kCrossoverHz = 90.f;
constexpr float kGainSmooth = 0.14f;       // per 5 ms sub-block, tau ~ 33 ms
constexpr float kDenormalGuard = 1e-20f;
constexpr float kNearWarmAlpha = 0.0285f;  // ~220 Hz 1-pole at 48 kHz

inline float clampf(float v, float lo, float hi) {
    return v < lo ? lo : (v > hi ? hi : v);
}

inline IPLVector3 normalizeVec(float x, float y, float z, IPLVector3 fallback) {
    const float len = std::sqrt(x * x + y * y + z * z);
    if (len < 1e-6f) return fallback;
    const float inv = 1.f / len;
    return {x * inv, y * inv, z * inv};
}

inline IPLVector3 crossVec(IPLVector3 a, IPLVector3 b) {
    return {
        a.y * b.z - a.z * b.y,
        a.z * b.x - a.x * b.z,
        a.x * b.y - a.y * b.x,
    };
}

} // namespace

// ---------------------------------------------------------------- biquads

void BinauralEngine::lowPassCoef(Biquad& q, float sampleRate, float hz) {
    const float w0 = 2.f * kPi * hz / sampleRate;
    const float cw = std::cos(w0);
    const float alpha = std::sin(w0) / (2.f * 0.70710678f);
    const float a0 = 1.f + alpha;
    q.b0 = (1.f - cw) * 0.5f / a0;
    q.b1 = (1.f - cw) / a0;
    q.b2 = q.b0;
    q.a1 = -2.f * cw / a0;
    q.a2 = (1.f - alpha) / a0;
}

void BinauralEngine::highPassCoef(Biquad& q, float sampleRate, float hz) {
    const float w0 = 2.f * kPi * hz / sampleRate;
    const float cw = std::cos(w0);
    const float alpha = std::sin(w0) / (2.f * 0.70710678f);
    const float a0 = 1.f + alpha;
    q.b0 = (1.f + cw) * 0.5f / a0;
    q.b1 = -(1.f + cw) / a0;
    q.b2 = q.b0;
    q.a1 = -2.f * cw / a0;
    q.a2 = (1.f - alpha) / a0;
}

// ---------------------------------------------------------------- reverb

void BinauralEngine::ReverbChannel::configure(int sampleRate, float rt60, int offset, bool allocBuffers) {
    static const int kComb[8] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617};
    static const int kAllpass[4] = {556, 441, 341, 225};
    const float scale = float(sampleRate) / 44100.f;

    for (int i = 0; i < 8; ++i) {
        const int len = std::max(int(float(kComb[i]) * scale) + offset, 8);
        if (allocBuffers || int(combs[i].buf.size()) != len) {
            combs[i].buf.assign(size_t(len), 0.f);
            combs[i].idx = 0;
            combs[i].store = 0.f;
        }
        const float delaySec = float(len) / float(sampleRate);
        combs[i].g = std::pow(10.f, -3.f * delaySec / std::max(rt60, 0.05f));
        combs[i].damp = 0.30f;
    }
    if (allocBuffers) {
        for (int i = 0; i < 4; ++i) {
            const int len = std::max(int(float(kAllpass[i]) * scale) + offset, 8);
            allpasses[i].buf.assign(size_t(len), 0.f);
            allpasses[i].idx = 0;
        }
    }
}

float BinauralEngine::ReverbChannel::process(float x) {
    float sum = 0.f;
    for (auto& c : combs) sum += c.process(x + kDenormalGuard);
    sum *= 0.275f;
    for (auto& a : allpasses) sum = a.process(sum);
    return sum;
}

void BinauralEngine::rebuildReverb(bool allocBuffers) {
    const float v = roomWidth_ * roomDepth_ * roomHeight_;
    const float s = 2.f * (roomWidth_ * roomDepth_ + roomWidth_ * roomHeight_ +
                           roomDepth_ * roomHeight_);
    const float rt60 = clampf(0.161f * v / (s * absorption_), 0.15f, 2.5f);

    const float mfp = 4.f * v / std::max(s, 0.1f);
    const int maxPreDelay = sampleRate_ / 10;
    preDelaySamples_ = std::clamp(int(mfp / 343.f * float(sampleRate_)), 0, maxPreDelay);

    for (int c = 0; c < 4; ++c) {
        if (allocBuffers) {
            preDelay_[c].assign(size_t(maxPreDelay + 1), 0.f);
        }
        reverb_[c].configure(sampleRate_, rt60, c * 37, allocBuffers);
    }
    if (allocBuffers) preDelayIdx_ = 0;
}

// ---------------------------------------------------------------- lifecycle

BinauralEngine::~BinauralEngine() {
    stop();
}

bool BinauralEngine::openStream() {
    oboe::AudioStreamBuilder builder;
    builder.setDirection(oboe::Direction::Output)
        ->setPerformanceMode(oboe::PerformanceMode::LowLatency)
        ->setSharingMode(oboe::SharingMode::Exclusive)
        ->setFormat(oboe::AudioFormat::Float)
        ->setChannelCount(oboe::ChannelCount::Stereo)
        ->setSampleRate(sampleRate_)
        ->setUsage(oboe::Usage::Media)
        ->setContentType(oboe::ContentType::Music)
        ->setDataCallback(this)
        ->setErrorCallback(this);

    oboe::Result res = builder.openStream(stream_);
    if (res != oboe::Result::OK || !stream_) {
        BLOGE("Oboe openStream (exclusive) failed: %s; retrying shared", oboe::convertToText(res));
        builder.setSharingMode(oboe::SharingMode::Shared);
        res = builder.openStream(stream_);
        if (res != oboe::Result::OK || !stream_) {
            BLOGE("Oboe openStream failed: %s", oboe::convertToText(res));
            return false;
        }
    }

    // Set buffer to 2 bursts for minimal latency without underruns.
    const int32_t burst = stream_->getFramesPerBurst();
    if (burst > 0) {
        stream_->setBufferSizeInFrames(burst * 2);
    }

    res = stream_->requestStart();
    if (res != oboe::Result::OK) {
        BLOGE("Oboe requestStart failed: %s", oboe::convertToText(res));
        stream_->close();
        stream_.reset();
        return false;
    }

    BLOGI("Oboe stream started: api=%s rate=%dHz ch=%d fmt=%s burst=%d buf=%d sharing=%s",
          oboe::convertToText(stream_->getAudioApi()),
          stream_->getSampleRate(),
          stream_->getChannelCount(),
          oboe::convertToText(stream_->getFormat()),
          stream_->getFramesPerBurst(),
          stream_->getBufferSizeInFrames(),
          oboe::convertToText(stream_->getSharingMode()));
    return true;
}

bool BinauralEngine::start(int sampleRate, int blockFrames) {
    stop();
    sampleRate_ = std::max(sampleRate, 8000);
    blockFrames_ = std::max(blockFrames, kFrameSize);
    ring_.assign(size_t(kRingFrames) * 2, 0.f);
    interleavedOut_.assign(size_t(blockFrames_) * 2, 0.f);
    writePos_.store(0, std::memory_order_relaxed);
    readPos_.store(0, std::memory_order_relaxed);
    paused_.store(false, std::memory_order_relaxed);

    IPLContextSettings ctxSettings{};
    ctxSettings.version = STEAMAUDIO_VERSION;
    ctxSettings.simdLevel = IPL_SIMDLEVEL_NEON;
    if (iplContextCreate(&ctxSettings, &iplContext_) != IPL_STATUS_SUCCESS) {
        BLOGE("iplContextCreate failed");
        return false;
    }

    IPLAudioSettings audioSettings{};
    audioSettings.samplingRate = sampleRate_;
    audioSettings.frameSize = kFrameSize;

    IPLHRTFSettings hrtfSettings{};
    hrtfSettings.type = IPL_HRTFTYPE_DEFAULT;
    hrtfSettings.volume = 1.0f;
    hrtfSettings.normType = IPL_HRTFNORMTYPE_RMS;
    if (iplHRTFCreate(iplContext_, &audioSettings, &hrtfSettings, &iplHrtf_) != IPL_STATUS_SUCCESS) {
        BLOGE("iplHRTFCreate failed");
        stop();
        return false;
    }

    IPLAmbisonicsRotationEffectSettings rotSettings{};
    rotSettings.maxOrder = 1;
    if (iplAmbisonicsRotationEffectCreate(iplContext_, &audioSettings, &rotSettings, &iplAmbiRot_) != IPL_STATUS_SUCCESS) {
        BLOGE("iplAmbisonicsRotationEffectCreate failed");
        stop();
        return false;
    }

    IPLAmbisonicsBinauralEffectSettings ambiSettings{};
    ambiSettings.hrtf = iplHrtf_;
    ambiSettings.maxOrder = 1;
    if (iplAmbisonicsBinauralEffectCreate(iplContext_, &audioSettings, &ambiSettings, &iplAmbiBin_) != IPL_STATUS_SUCCESS) {
        BLOGE("iplAmbisonicsBinauralEffectCreate failed");
        stop();
        return false;
    }

    for (int s = 0; s < kMaxSources; ++s) {
        auto& st = src_[s];
        st.lp1.reset();
        st.lp2.reset();
        st.hp1.reset();
        st.hp2.reset();
        lowPassCoef(st.lp1, float(sampleRate_), kCrossoverHz);
        lowPassCoef(st.lp2, float(sampleRate_), kCrossoverHz);
        highPassCoef(st.hp1, float(sampleRate_), kCrossoverHz);
        highPassCoef(st.hp2, float(sampleRate_), kCrossoverHz);
        st.airState = 0.f;
        st.airCoef = 1.f;
        st.nearWarmState = 0.f;
        st.highGain = st.tgtHigh = 0.f;
        st.lowGain = st.tgtLow = 0.f;
    }

    rebuildReverb(true);

    if (!openStream()) {
        stop();
        return false;
    }

    running_.store(true, std::memory_order_release);
    BLOGI("Steam Audio 4.8.1 + Oboe binaural engine ready (%d Hz, frame=%d)", sampleRate_, kFrameSize);
    return true;
}

void BinauralEngine::stop() {
    running_.store(false, std::memory_order_release);
    if (stream_) {
        stream_->requestStop();
        stream_->close();
        stream_.reset();
    }
    for (int s = 0; s < kMaxSources; ++s) {
        if (src_[s].binaural) {
            iplBinauralEffectRelease(&src_[s].binaural);
            src_[s].binaural = nullptr;
        }
    }
    if (iplAmbiBin_) {
        iplAmbisonicsBinauralEffectRelease(&iplAmbiBin_);
        iplAmbiBin_ = nullptr;
    }
    if (iplAmbiRot_) {
        iplAmbisonicsRotationEffectRelease(&iplAmbiRot_);
        iplAmbiRot_ = nullptr;
    }
    if (iplHrtf_) {
        iplHRTFRelease(&iplHrtf_);
        iplHrtf_ = nullptr;
    }
    if (iplContext_) {
        iplContextRelease(&iplContext_);
        iplContext_ = nullptr;
    }
}

void BinauralEngine::setPaused(bool paused) {
    paused_.store(paused, std::memory_order_release);
    if (paused) flush();
}

void BinauralEngine::flush() {
    readPos_.store(writePos_.load(std::memory_order_acquire), std::memory_order_release);
}

void BinauralEngine::ensureBinauralEffect(int s) {
    if (src_[s].binaural || !iplContext_ || !iplHrtf_) return;
    IPLAudioSettings audioSettings{};
    audioSettings.samplingRate = sampleRate_;
    audioSettings.frameSize = kFrameSize;
    IPLBinauralEffectSettings binSettings{};
    binSettings.hrtf = iplHrtf_;
    iplBinauralEffectCreate(iplContext_, &audioSettings, &binSettings, &src_[s].binaural);
}

// ---------------------------------------------------------------- parameters

void BinauralEngine::setListenerPose(float px, float py, float pz,
                                     float fx, float fy, float fz,
                                     float ux, float uy, float uz) {
    std::lock_guard<std::mutex> lock(paramMutex_);
    listener_ = {px, py, pz, fx, fy, fz, ux, uy, uz};
}

void BinauralEngine::setRoom(float width, float depth, float height, float absorption) {
    std::lock_guard<std::mutex> lock(paramMutex_);
    roomWidth_ = std::max(width, 0.5f);
    roomDepth_ = std::max(depth, 0.5f);
    roomHeight_ = std::max(height, 0.5f);
    absorption_ = clampf(absorption, 0.05f, 0.9f);
    if (iplContext_) rebuildReverb(false);
}

void BinauralEngine::setWet(int percent) {
    std::lock_guard<std::mutex> lock(paramMutex_);
    wet_ = clampf(float(percent) / 100.f, 0.f, 1.f);
}

void BinauralEngine::setOcclusionMode(int mode) {
    std::lock_guard<std::mutex> lock(paramMutex_);
    occlusionMode_ = std::clamp(mode, 0, 1);
}

void BinauralEngine::setSources(const float* params, int count) {
    if (!params) return;
    std::lock_guard<std::mutex> lock(paramMutex_);
    sourceCount_ = std::clamp(count, 0, kMaxSources);
    for (int s = 0; s < sourceCount_; ++s) {
        const float* p = params + size_t(s) * 9;
        auto& st = src_[s];
        st.wx = p[0];
        st.wy = p[1];
        st.wz = p[2];
        const float dist = clampf(p[3], 0.15f, 40.f);
        st.dist = dist;
        const float gain = std::max(p[4], 0.f);
        st.spread = std::max(p[5], 0.f);
        const float occ = clampf(p[6], 0.f, 1.f);

        // Near-field (< 1.0 m) proximity boost up to +6 dB at 0.20 m;
        // inverse distance attenuation beyond 1.0 m.
        float distGain;
        if (dist < 1.0f) {
            const float nearT = clampf((1.0f - dist) / 0.80f, 0.f, 1.f);
            distGain = 1.0f + 1.0f * nearT; // 1.0x at 1m -> 2.0x at 0.20m
        } else {
            distGain = clampf(1.0f / dist, 0.05f, 1.0f);
        }
        const float g = gain * distGain;

        const bool bypassAir = (occ <= 0.001f && dist <= 2.0f);
        if (occlusionMode_ == 1) {
            st.tgtHigh = g * (1.f - 1.00f * occ);
            st.tgtLow = g * (1.f - 0.90f * occ);
            if (bypassAir) {
                st.airCoef = 1.f;
            } else {
                const float fcAir = 1500.f + 20500.f * std::exp(-std::max(dist - 2.f, 0.f) / 12.f);
                const float fcOcc = 22000.f * (1.f - occ) + 400.f * occ;
                const float fc = clampf(std::min(fcAir, fcOcc), 300.f, 22000.f);
                st.airCoef = clampf(1.f - std::exp(-2.f * kPi * fc / float(sampleRate_)), 0.f, 1.f);
            }
        } else {
            st.tgtHigh = g * (1.f - 0.75f * occ);
            st.tgtLow = g * (1.f - 0.30f * occ);
            if (bypassAir) {
                st.airCoef = 1.f;
            } else {
                const float fcAir = 1500.f + 20500.f * std::exp(-std::max(dist - 2.f, 0.f) / 12.f);
                const float fcOcc = 22000.f * (1.f - occ) + 1800.f * occ;
                const float fc = clampf(std::min(fcAir, fcOcc), 400.f, 22000.f);
                st.airCoef = clampf(1.f - std::exp(-2.f * kPi * fc / float(sampleRate_)), 0.f, 1.f);
            }
        }
    }
}

// ---------------------------------------------------------------- DSP & render

bool BinauralEngine::processAndEnqueue(const float* stems, int sources, int frames) {
    if (!running_.load(std::memory_order_acquire) || !stems || sources <= 0 || frames <= 0) {
        return false;
    }
    const int activeSources = std::min({sources, sourceCount_, kMaxSources});
    if (int(interleavedOut_.size()) < frames * 2) {
        interleavedOut_.assign(size_t(frames) * 2, 0.f);
    }

    ListenerPose lp;
    float wet;
    {
        std::lock_guard<std::mutex> lock(paramMutex_);
        lp = listener_;
        wet = wet_;
    }

    // Convert Meta Spatial world (+X right, +Y up, +Z front) to Steam Audio
    // right-handed coordinates (+X right, +Y up, -Z ahead) by negating Z.
    const IPLVector3 listenerOrigin = {lp.px, lp.py, -lp.pz};
    const IPLVector3 listenerAhead = normalizeVec(lp.fx, lp.fy, -lp.fz, {0.f, 0.f, -1.f});
    const IPLVector3 listenerUp = normalizeVec(lp.ux, lp.uy, -lp.uz, {0.f, 1.f, 0.f});
    const IPLVector3 listenerRight = normalizeVec(
        crossVec(listenerAhead, listenerUp).x,
        crossVec(listenerAhead, listenerUp).y,
        crossVec(listenerAhead, listenerUp).z,
        {1.f, 0.f, 0.f});
    const IPLCoordinateSpace3 listenerSpace{listenerRight, listenerUp, listenerAhead, listenerOrigin};

    for (int off = 0; off < frames; off += kFrameSize) {
        const int n = std::min(kFrameSize, frames - off);
        std::memset(lowSum_, 0, sizeof(lowSum_));
        std::memset(mixL_, 0, sizeof(mixL_));
        std::memset(mixR_, 0, sizeof(mixR_));
        if (wet > 0.f) {
            for (int c = 0; c < 4; ++c) std::memset(ambiWorld_[c], 0, sizeof(ambiWorld_[c]));
        }

        for (int s = 0; s < activeSources; ++s) {
            ensureBinauralEffect(s);
            auto& st = src_[s];
            if (!st.binaural) continue;

            const float* src = stems + size_t(s) * size_t(frames) + off;
            const float prevHigh = st.highGain;
            const float prevLow = st.lowGain;
            st.highGain += (st.tgtHigh - st.highGain) * kGainSmooth;
            st.lowGain += (st.tgtLow - st.lowGain) * kGainSmooth;
            const float invN = 1.f / float(n);
            const float dHigh = (st.highGain - prevHigh) * invN;
            const float dLow = (st.lowGain - prevLow) * invN;
            float gHigh = prevHigh;
            float gLow = prevLow;

            const float airCoef = st.airCoef;
            const float nearT = st.dist < 1.0f ? clampf((1.0f - st.dist) / 0.80f, 0.f, 1.f) : 0.f;
            const float nearWarmGain = nearT * 0.35f; // up to +2.6 dB proximity warmth below ~220 Hz

            float energy = 0.f;
            for (int i = 0; i < n; ++i) {
                gHigh += dHigh;
                gLow += dLow;
                const float x = src[i];
                const float lo = st.lp2.process(st.lp1.process(x)) * gLow;
                const float hi = st.hp2.process(st.hp1.process(x));
                if (airCoef >= 0.999f) {
                    st.airState = hi;
                } else {
                    st.airState += airCoef * (hi - st.airState);
                }
                float sig = st.airState * gHigh;
                if (nearWarmGain > 0.001f) {
                    st.nearWarmState += kNearWarmAlpha * (sig - st.nearWarmState);
                    sig += st.nearWarmState * nearWarmGain;
                }
                monoIn_[i] = sig;
                lowSum_[i] += lo;
                energy += sig * sig;
            }
            if (n < kFrameSize) {
                std::memset(monoIn_ + n, 0, sizeof(float) * size_t(kFrameSize - n));
            }
            if (energy < 1e-12f && st.highGain < 1e-4f) continue;

            // Direction in listener-local right-handed space via Steam Audio.
            const IPLVector3 srcPos = {st.wx, st.wy, -st.wz};
            const IPLVector3 relDir = iplCalculateRelativeDirection(
                iplContext_, srcPos, listenerOrigin, listenerAhead, listenerUp);

            IPLfloat32* inPtrs[1] = {monoIn_};
            IPLfloat32* outPtrs[2] = {binOutL_, binOutR_};
            IPLAudioBuffer inBuf{1, kFrameSize, inPtrs};
            IPLAudioBuffer outBuf{2, kFrameSize, outPtrs};

            IPLBinauralEffectParams binParams{};
            binParams.direction = relDir;
            binParams.interpolation = IPL_HRTFINTERPOLATION_BILINEAR;
            // Source width gently relaxes spatialBlend for wide pads (0° -> 1.0, 60° -> 0.7).
            binParams.spatialBlend = clampf(1.0f - (st.spread / 200.f), 0.5f, 1.0f);
            binParams.hrtf = iplHrtf_;
            binParams.peakDelays = nullptr;

            iplBinauralEffectApply(st.binaural, &binParams, &inBuf, &outBuf);

            // Near-field (< 1 m) head-shadowing ILD boost: attenuates far ear
            // up to -8.4 dB when a channel sphere is pulled right beside one ear.
            float earGainL = 1.0f;
            float earGainR = 1.0f;
            if (nearT > 0.001f) {
                const float shadow = 0.62f * nearT * std::fabs(relDir.x);
                if (relDir.x < 0.f) {
                    earGainR = 1.0f - shadow; // source on left -> shadow right ear
                } else {
                    earGainL = 1.0f - shadow; // source on right -> shadow left ear
                }
            }

            for (int i = 0; i < n; ++i) {
                mixL_[i] += binOutL_[i] * earGainL;
                mixR_[i] += binOutR_[i] * earGainR;
            }

            // Encode dry high signal into world-space AmbiX (ACN: W, Y, Z, X) for room reverb.
            if (wet > 0.f) {
                const IPLVector3 worldDir = normalizeVec(
                    srcPos.x - listenerOrigin.x,
                    srcPos.y - listenerOrigin.y,
                    srcPos.z - listenerOrigin.z,
                    {0.f, 0.f, -1.f});
                // AmbiX SN3D 1st-order weights in right-handed space (-Z front, -X left, +Y up):
                // W = 1/sqrt(2), Y = -x (left+), Z = y (up+), X = -z (front+)
                const float send = 0.22f;
                const float gw = send * 0.70710678f;
                const float gy = send * (-worldDir.x);
                const float gz = send * worldDir.y;
                const float gx = send * (-worldDir.z);
                for (int i = 0; i < n; ++i) {
                    const float m = monoIn_[i];
                    ambiWorld_[0][i] += m * gw;
                    ambiWorld_[1][i] += m * gy;
                    ambiWorld_[2][i] += m * gz;
                    ambiWorld_[3][i] += m * gx;
                }
            }
        }

        // Sum omni bass band (< 90 Hz, constant-power 0.7071 L/R).
        for (int i = 0; i < n; ++i) {
            const float lo = lowSum_[i] * 0.70710678f;
            mixL_[i] += lo;
            mixR_[i] += lo;
        }

        // Room reverb in AmbiX -> rotated to 90 Hz head pose -> Steam Audio binaural decode.
        if (wet > 0.f && iplAmbiRot_ && iplAmbiBin_ && !preDelay_[0].empty()) {
            const bool predelay = preDelaySamples_ > 0;
            const int pdLen = int(preDelay_[0].size());
            for (int i = 0; i < n; ++i) {
                float delayed[4];
                for (int c = 0; c < 4; ++c) {
                    auto& buf = preDelay_[c];
                    const float x = ambiWorld_[c][i];
                    buf[size_t(preDelayIdx_)] = x;
                    if (!predelay) {
                        delayed[c] = x;
                    } else {
                        int r = preDelayIdx_ - preDelaySamples_;
                        if (r < 0) r += pdLen;
                        delayed[c] = buf[size_t(r)];
                    }
                    ambiWorld_[c][i] = reverb_[c].process(delayed[c]) * wet;
                }
                if (++preDelayIdx_ >= pdLen) preDelayIdx_ = 0;
            }
            if (n < kFrameSize) {
                for (int c = 0; c < 4; ++c) {
                    std::memset(ambiWorld_[c] + n, 0, sizeof(float) * size_t(kFrameSize - n));
                }
            }

            IPLfloat32* wPtrs[4] = {ambiWorld_[0], ambiWorld_[1], ambiWorld_[2], ambiWorld_[3]};
            IPLfloat32* rPtrs[4] = {ambiRot_[0], ambiRot_[1], ambiRot_[2], ambiRot_[3]};
            IPLAudioBuffer wBuf{4, kFrameSize, wPtrs};
            IPLAudioBuffer rBuf{4, kFrameSize, rPtrs};

            IPLAmbisonicsRotationEffectParams rotParams{};
            rotParams.orientation = listenerSpace;
            rotParams.order = 1;
            iplAmbisonicsRotationEffectApply(iplAmbiRot_, &rotParams, &wBuf, &rBuf);

            IPLfloat32* revOutPtrs[2] = {revBinL_, revBinR_};
            IPLAudioBuffer revOutBuf{2, kFrameSize, revOutPtrs};
            IPLAmbisonicsBinauralEffectParams ambiParams{};
            ambiParams.hrtf = iplHrtf_;
            ambiParams.order = 1;
            iplAmbisonicsBinauralEffectApply(iplAmbiBin_, &ambiParams, &rBuf, &revOutBuf);

            for (int i = 0; i < n; ++i) {
                mixL_[i] += revBinL_[i];
                mixR_[i] += revBinR_[i];
            }
        }

        // Single master soft-limiter into interleaved stereo Float32.
        float* dst = interleavedOut_.data() + size_t(off) * 2;
        for (int i = 0; i < n; ++i) {
            dst[i * 2 + 0] = mixL_[i];
            dst[i * 2 + 1] = mixR_[i];
        }
        SpatialBusMixer::softLimit(dst, dst, n * 2, 0.55f);
    }

    enqueueStereo(interleavedOut_.data(), frames);
    return true;
}

void BinauralEngine::enqueueStereo(const float* interleaved, int frames) {
    // Producer pacing: wait smoothly when >= kTargetBuffered (60 ms) is queued.
    while (running_.load(std::memory_order_acquire)) {
        const uint32_t w = writePos_.load(std::memory_order_relaxed);
        const uint32_t r = readPos_.load(std::memory_order_acquire);
        const uint32_t used = w - r;
        if (used + uint32_t(frames) <= uint32_t(kTargetBuffered)) break;
        std::this_thread::sleep_for(std::chrono::milliseconds(2));
    }
    if (!running_.load(std::memory_order_acquire)) return;

    uint32_t w = writePos_.load(std::memory_order_relaxed);
    for (int i = 0; i < frames; ++i) {
        const uint32_t slot = (w + uint32_t(i)) & uint32_t(kRingMask);
        ring_[size_t(slot) * 2 + 0] = interleaved[i * 2 + 0];
        ring_[size_t(slot) * 2 + 1] = interleaved[i * 2 + 1];
    }
    writePos_.store(w + uint32_t(frames), std::memory_order_release);
}

// ---------------------------------------------------------------- Oboe callbacks

oboe::DataCallbackResult BinauralEngine::onAudioReady(
    oboe::AudioStream*, void* audioData, int32_t numFrames) {
    auto* out = static_cast<float*>(audioData);
    if (paused_.load(std::memory_order_acquire) || !running_.load(std::memory_order_acquire)) {
        std::memset(out, 0, sizeof(float) * size_t(numFrames) * 2);
        return oboe::DataCallbackResult::Continue;
    }

    const uint32_t r = readPos_.load(std::memory_order_relaxed);
    const uint32_t w = writePos_.load(std::memory_order_acquire);
    const uint32_t avail = w - r;
    const uint32_t take = std::min(uint32_t(numFrames), avail);

    for (uint32_t i = 0; i < take; ++i) {
        const uint32_t slot = (r + i) & uint32_t(kRingMask);
        out[size_t(i) * 2 + 0] = ring_[size_t(slot) * 2 + 0];
        out[size_t(i) * 2 + 1] = ring_[size_t(slot) * 2 + 1];
    }
    if (take < uint32_t(numFrames)) {
        std::memset(out + size_t(take) * 2, 0, sizeof(float) * size_t(uint32_t(numFrames) - take) * 2);
    }
    readPos_.store(r + take, std::memory_order_release);
    return oboe::DataCallbackResult::Continue;
}

void BinauralEngine::onErrorAfterClose(oboe::AudioStream*, oboe::Result error) {
    BLOGE("Oboe stream disconnected (%s); restarting", oboe::convertToText(error));
    if (running_.load(std::memory_order_acquire)) {
        openStream();
    }
}
