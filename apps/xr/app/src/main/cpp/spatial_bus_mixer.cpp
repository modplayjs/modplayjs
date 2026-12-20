// SPDX-License-Identifier: BSD-3-Clause
#include "spatial_bus_mixer.h"

#if defined(__ARM_NEON)
#include <arm_neon.h>
#endif

namespace {

constexpr float kCrossoverHz = 90.f;
constexpr float kMaxDistanceMetres = 40.f;
constexpr float kGainSmooth = 0.08f;   // per 2.7 ms sub-block, tau ~ 33 ms
// 3D dome window: 24 deg, about one bus spacing on the dome. The source width
// opens it further; outside it a bus gets no gain.
constexpr float kDomeWindowRad = 0.42f;

// A tiny DC offset keeps the feedback paths out of the denormal range without
// writing the FPCR flush-to-zero bit, which would also affect V8 in the same
// thread.
constexpr float kDenormalGuard = 1e-20f;

} // namespace

// ---------------------------------------------------------------- biquads

// RBJ cookbook with Butterworth Q, used for the 90 Hz bass split.
void SpatialBusMixer::lowPassCoef(Biquad& q, float sampleRate, float hz) {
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

void SpatialBusMixer::highPassCoef(Biquad& q, float sampleRate, float hz) {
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

// ---------------------------------------------------------------- helper

void SpatialBusMixer::mixOne(const float* src, float* dst, int n, float gain) {
    int i = 0;
#if defined(__ARM_NEON)
    const float32x4_t g = vdupq_n_f32(gain);
    for (; i + 8 <= n; i += 8) {
        const float32x4_t s0 = vld1q_f32(src + i);
        const float32x4_t s1 = vld1q_f32(src + i + 4);
        vst1q_f32(dst + i, vfmaq_f32(vld1q_f32(dst + i), s0, g));
        vst1q_f32(dst + i + 4, vfmaq_f32(vld1q_f32(dst + i + 4), s1, g));
    }
#endif
    for (; i < n; ++i) dst[i] += src[i] * gain;
}

namespace {
// Transparent soft-knee limiter: 1:1 linear for |x| <= 0.85, C1-smooth
// rational knee above 0.85 asymptotically bounded to (-1, 1); NaN -> 0.
inline float softClip(float x) {
    if (!(x == x)) return 0.f; // NaN guard
    const float a = std::fabs(x);
    if (a <= 0.85f) return x;
    if (!std::isfinite(a)) return x < 0.f ? -1.f : 1.f;
    const float ex = a - 0.85f;
    const float y = 0.85f + (0.15f * ex) / (0.15f + ex);
    return x < 0.f ? -y : y;
}
} // namespace

void SpatialBusMixer::softLimit(const float* src, float* dst, int n, float headroom) {
    if (!dst) return;
    int i = 0;
#if defined(__ARM_NEON)
    const float32x4_t vHead = vdupq_n_f32(headroom);
    const float32x4_t vKnee = vdupq_n_f32(0.85f);
    const float32x4_t vSpan = vdupq_n_f32(0.15f);
    const float32x4_t vZero = vdupq_n_f32(0.f);
    const float32x4_t vMaxIn = vdupq_n_f32(1e6f);
    const uint32x4_t vSignMask = vdupq_n_u32(0x80000000u);
    for (; i + 4 <= n; i += 4) {
        float32x4_t x = vmulq_f32(vld1q_f32(src + i), vHead);
        // Replace NaN with 0 (x == x is false for NaN).
        x = vbslq_f32(vceqq_f32(x, x), x, vZero);
        const float32x4_t a = vminq_f32(vabsq_f32(x), vMaxIn);
        const uint32x4_t over = vcgtq_f32(a, vKnee);
        const float32x4_t ex = vmaxq_f32(vsubq_f32(a, vKnee), vZero);
        const float32x4_t denom = vaddq_f32(vSpan, ex);
        // One Newton-Raphson step on vrecpeq_f32 for accurate reciprocal.
        float32x4_t inv = vrecpeq_f32(denom);
        inv = vmulq_f32(inv, vrecpsq_f32(denom, inv));
        const float32x4_t mag = vmlaq_f32(vKnee, vmulq_f32(vSpan, ex), inv);
        const float32x4_t limited = vreinterpretq_f32_u32(
            vorrq_u32(vandq_u32(vreinterpretq_u32_f32(x), vSignMask),
                      vreinterpretq_u32_f32(mag)));
        vst1q_f32(dst + i, vbslq_f32(over, limited, x));
    }
#endif
    for (; i < n; ++i) {
        dst[i] = softClip(src[i] * headroom);
    }
}

void SpatialBusMixer::toPcm16(const float* src, int16_t* dst, int n, float headroom) {
    if (!dst) return;
    int i = 0;
#if defined(__ARM_NEON)
    const float32x4_t vHead = vdupq_n_f32(headroom);
    const float32x4_t vLo = vdupq_n_f32(-1.2f);
    const float32x4_t vHi = vdupq_n_f32(1.2f);
    const float32x4_t vThird = vdupq_n_f32(1.f / 3.f);
    const float32x4_t vScale = vdupq_n_f32(32767.f);
    for (; i + 4 <= n; i += 4) {
        float32x4_t x = vmulq_f32(vld1q_f32(src + i), vHead);
        x = vminq_f32(vmaxq_f32(x, vLo), vHi);
        const float32x4_t x2 = vmulq_f32(x, x);
        const float32x4_t x3 = vmulq_f32(x2, x);
        const float32x4_t v = vmlsq_f32(x, x3, vThird);
        const int32x4_t q = vcvtnq_s32_f32(vmulq_f32(v, vScale));
        vst1_s16(dst + i, vqmovn_s32(q));
    }
#endif
    for (; i < n; ++i) {
        const float v = softClip(src[i] * headroom);
        const long q = std::lrintf(v * 32767.f);
        dst[i] = int16_t(q < -32768 ? -32768 : (q > 32767 ? 32767 : q));
    }
}

// ---------------------------------------------------------------- reverb

void SpatialBusMixer::ReverbChannel::configure(int sampleRate, float rt60, int offset, bool allocBuffers) {
    // Full 8-comb + 4-allpass Freeverb prime delay lengths, rescaled to the running sample rate.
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
        // Sabine: g = 10^(-3 * delaySeconds / rt60).
        const float delaySec = float(len) / float(sampleRate);
        combs[i].g = std::pow(10.f, -3.f * delaySec / std::max(rt60, 0.05f));
        combs[i].damp = 0.30f;   // the high band decays faster than the low one
    }
    if (allocBuffers) {
        for (int i = 0; i < 4; ++i) {
            const int len = std::max(int(float(kAllpass[i]) * scale) + offset, 8);
            allpasses[i].buf.assign(size_t(len), 0.f);
            allpasses[i].idx = 0;
        }
    }
}

float SpatialBusMixer::ReverbChannel::process(float x) {
    float sum = 0.f;
    for (auto& c : combs) sum += c.process(x + kDenormalGuard);
    sum *= 0.275f;
    for (auto& a : allpasses) sum = a.process(sum);
    return sum;
}

// ---------------------------------------------------------------- setup

void SpatialBusMixer::configure(int sampleRate, int frames, int buses) {
    sampleRate_ = std::max(sampleRate, 8000);
    frames_ = std::max(frames, 64);
    buses_ = std::clamp(buses, 1, kMaxBuses);

    lowSum_.assign(kSubBlock, 0.f);
    scratchLow_.assign(kSubBlock, 0.f);
    scratchHigh_.assign(kSubBlock, 0.f);

    for (int s = 0; s < kMaxSources; ++s) {
        SourceRuntime& rt = src_[s];
        rt.curN = rt.tgtN = 0;
        rt.rcurN = rt.rtgtN = 0;
        rt.airState = 0.f;
        rt.airCoef = 1.f;
        rt.reflLpfState = 0.f;
        rt.lowPass1.reset();
        rt.lowPass2.reset();
        rt.highPass1.reset();
        rt.highPass2.reset();
        lowPassCoef(rt.lowPass1, float(sampleRate_), kCrossoverHz);
        lowPassCoef(rt.lowPass2, float(sampleRate_), kCrossoverHz);
        highPassCoef(rt.highPass1, float(sampleRate_), kCrossoverHz);
        highPassCoef(rt.highPass2, float(sampleRate_), kCrossoverHz);
        rt.tgtHigh = rt.tgtLow = rt.highGain = rt.lowGain = 0.f;
        // 200 ms of stem history: the longest reflected path is ~68 m.
        rt.delayBuf.assign(size_t(sampleRate_ / 5) + 4, 0.f);
        rt.delayIdx = 0;
    }
    sourceCount_ = 0;

    for (int b = 0; b < buses_; ++b) {
        const float az = -180.f + 360.f * float(b) / float(buses_);
        const float rad = az * kPi / 180.f;
        busDirX_[b] = std::sin(rad);
        busDirY_[b] = 0.f;
        busDirZ_[b] = std::cos(rad);
    }
    dome_ = false;
    updateReverbDirections();

    rebuildReverb(true);
}

void SpatialBusMixer::setRoom(float width, float depth, float height, float absorption) {
    roomWidth_ = std::max(width, 0.5f);
    roomDepth_ = std::max(depth, 0.5f);
    roomHeight_ = std::max(height, 0.5f);
    absorption_ = clampf(absorption, 0.05f, 0.9f);
    rebuildReverb(false);
}

void SpatialBusMixer::setWet(int percent) {
    wet_ = clampf(float(percent) / 100.f, 0.f, 1.f);
}

void SpatialBusMixer::setOcclusionMode(int mode) {
    occlusionMode_ = std::clamp(mode, 0, 1);
}

void SpatialBusMixer::updateReverbDirections() {
    for (int b = 0; b < buses_; ++b) {
        busCos_[b] = busDirZ_[b];    // AmbiX X: front
        busSin_[b] = -busDirX_[b];   // AmbiX Y: left is positive
    }
}

void SpatialBusMixer::setBuses(const float* xyz, int count) {
    if (!xyz || count <= 0) return;
    const int n = std::min(count, buses_);
    bool dome = false;
    for (int b = 0; b < n; ++b) {
        busDirX_[b] = xyz[size_t(b) * 3 + 0];
        busDirY_[b] = xyz[size_t(b) * 3 + 1];
        busDirZ_[b] = xyz[size_t(b) * 3 + 2];
        if (std::fabs(busDirY_[b]) > 0.05f) dome = true;
    }
    dome_ = dome;
    updateReverbDirections();
}

void SpatialBusMixer::rebuildReverb(bool allocBuffers) {
    const float v = roomWidth_ * roomDepth_ * roomHeight_;
    const float s = 2.f * (roomWidth_ * roomDepth_ + roomWidth_ * roomHeight_ +
                           roomDepth_ * roomHeight_);
    const float rt60 = clampf(0.161f * v / (s * absorption_), 0.15f, 2.5f);

    // One mean free path of pre-delay keeps the direct sound and the tail apart.
    const float mfp = 4.f * v / std::max(s, 0.1f);
    const int maxPreDelay = sampleRate_ / 10;
    preDelaySamples_ = std::clamp(int(mfp / 343.f * float(sampleRate_)), 0, maxPreDelay);

    for (int c = 0; c < 4; ++c) {
        if (allocBuffers) {
            preDelay_[c].assign(size_t(maxPreDelay + 1), 0.f);
            reverbIn_[c].assign(size_t(frames_), 0.f);
        }
        // Different offsets decorrelate the four ambisonic channels.
        reverb_[c].configure(sampleRate_, rt60, c * 37, allocBuffers);
    }
    if (allocBuffers) preDelayIdx_ = 0;
}

// ---------------------------------------------------------------- sources

void SpatialBusMixer::rebuildPans(int source, float azimuthDeg, float elevationDeg, float spreadDeg) {
    if (dome_) {
        rebuildPans3D(source, azimuthDeg, elevationDeg, spreadDeg);
    } else {
        rebuildPans2D(source, azimuthDeg, spreadDeg);
    }
}

void SpatialBusMixer::rebuildPans2D(int source, float azimuthDeg, float spreadDeg) {
    SourceRuntime& rt = src_[source];
    const float spacing = 360.f / float(buses_);

    // Bus position of the azimuth, wrapped into [0, buses).
    float pos = (azimuthDeg + 180.f) / 360.f * float(buses_);
    pos -= std::floor(pos / float(buses_)) * float(buses_);

    if (spreadDeg < spacing * 0.5f) {
        // Point source: VBAP between the two surrounding buses, constant power.
        const int i0 = int(pos) % buses_;
        const int i1 = (i0 + 1) % buses_;
        const float f = pos - std::floor(pos);
        rt.tgtN = 2;
        rt.tgt[0].bus = i0;
        rt.tgt[0].gain = std::cos(f * kHalfPi);
        rt.tgt[1].bus = i1;
        rt.tgt[1].gain = std::sin(f * kHalfPi);
        return;
    }

    // Wide source: raised-cosine window over every bus inside +-spread/2.
    const float half = spreadDeg * 0.5f;
    float gains[kMaxBuses] = {};
    float power = 0.f;
    int n = 0;
    for (int b = 0; b < buses_; ++b) {
        float d = (float(b) - pos) * spacing;
        // Wrap to the shorter way around the ring.
        if (d > 180.f) d -= 360.f;
        if (d < -180.f) d += 360.f;
        if (std::fabs(d) > half) continue;
        const float g = 0.5f * (1.f + std::cos(kPi * d / half));
        gains[b] = g;
        power += g * g;
        ++n;
    }
    if (n == 0 || power <= 0.f) {
        rt.tgtN = 0;
        return;
    }
    const float norm = 1.f / std::sqrt(power);
    n = 0;
    for (int b = 0; b < buses_ && n < kMaxTaps; ++b) {
        if (gains[b] <= 0.f) continue;
        rt.tgt[n].bus = b;
        rt.tgt[n].gain = gains[b] * norm;
        ++n;
    }
    rt.tgtN = n;
}

void SpatialBusMixer::rebuildPans3D(int source, float azimuthDeg, float elevationDeg, float spreadDeg) {
    SourceRuntime& rt = src_[source];
    const float az = azimuthDeg * kPi / 180.f;
    const float el = clampf(elevationDeg, -80.f, 80.f) * kPi / 180.f;
    const float ce = std::cos(el);
    const float sx = std::sin(az) * ce;
    const float sy = std::sin(el);
    const float sz = std::cos(az) * ce;

    // Triangular kernel in cos space. The source width opens the window; a
    // point source keeps roughly one to three buses, a wide one fans out.
    const float window =
        clampf(kDomeWindowRad + spreadDeg * 0.5f * kPi / 180.f, 0.15f, 1.4f);
    const float cosWindow = std::cos(window);

    Tap cand[kMaxBuses];
    int n = 0;
    for (int b = 0; b < buses_; ++b) {
        const float c = sx * busDirX_[b] + sy * busDirY_[b] + sz * busDirZ_[b];
        if (c <= cosWindow) continue;
        cand[n].bus = b;
        cand[n].gain = (c - cosWindow) / (1.f - cosWindow);
        ++n;
    }

    if (n == 0) {
        // Never leave a source silent because it fell into a hole between the
        // dome buses: use the nearest one.
        float best = -2.f;
        int bi = 0;
        for (int b = 0; b < buses_; ++b) {
            const float c = sx * busDirX_[b] + sy * busDirY_[b] + sz * busDirZ_[b];
            if (c > best) {
                best = c;
                bi = b;
            }
        }
        rt.tgt[0].bus = bi;
        rt.tgt[0].gain = 1.f;
        rt.tgtN = 1;
        return;
    }

    std::sort(cand, cand + n, [](const Tap& a, const Tap& b) { return a.gain > b.gain; });
    if (n > kMaxTaps) n = kMaxTaps;

    float power = 0.f;
    for (int t = 0; t < n; ++t) power += cand[t].gain * cand[t].gain;
    if (power <= 0.f) {
        rt.tgtN = 0;
        return;
    }
    const float norm = 1.f / std::sqrt(power);
    for (int t = 0; t < n; ++t) {
        rt.tgt[t].bus = cand[t].bus;
        rt.tgt[t].gain = cand[t].gain * norm;
    }
    rt.tgtN = n;
}

void SpatialBusMixer::setSources(const float* params, int count) {
    sourceCount_ = std::clamp(count, 0, kMaxSources);
    for (int s = 0; s < sourceCount_; ++s) {
        const float* p = params + size_t(s) * 6;
        const float az = p[0];
        const float el = p[1];
        const float dist = clampf(p[2], 0.f, kMaxDistanceMetres);
        const float gain = std::max(p[3], 0.f);
        const float spread = std::max(p[4], 0.f);
        const float occ = clampf(p[5], 0.f, 1.f);

        // Inverse distance with a 1 m reference and a floor for far sources.
        const float distanceGain = clampf(1.f / std::max(dist, 1.f), 0.05f, 1.f);
        const float g = gain * distanceGain;

        SourceRuntime& rt = src_[s];
        const bool bypassAir = (occ <= 0.001f && dist <= 2.0f);
        if (occlusionMode_ == 1) {
            // Heavy / Bunker Mode: total high/mid mute (-100%), -18 dB bass drop (-90%), 400 Hz cutoff
            rt.tgtHigh = g * (1.f - 1.00f * occ);
            rt.tgtLow = g * (1.f - 0.90f * occ);
            if (bypassAir) {
                rt.airCoef = 1.f;
            } else {
                const float fcAir = 1500.f + 20500.f * std::exp(-std::max(dist - 2.f, 0.f) / 12.f);
                const float fcOcc = 22000.f * (1.f - occ) + 400.f * occ;
                const float fc = clampf(std::min(fcAir, fcOcc), 300.f, 22000.f);
                rt.airCoef = clampf(1.f - std::exp(-2.f * kPi * fc / float(sampleRate_)), 0.f, 1.f);
            }
        } else {
            // Realistic Mode: acoustic wood/baffle absorber (-12 dB high, -3 dB low, 1800 Hz cutoff)
            rt.tgtHigh = g * (1.f - 0.75f * occ);
            rt.tgtLow = g * (1.f - 0.30f * occ);
            if (bypassAir) {
                rt.airCoef = 1.f;
            } else {
                const float fcAir = 1500.f + 20500.f * std::exp(-std::max(dist - 2.f, 0.f) / 12.f);
                const float fcOcc = 22000.f * (1.f - occ) + 1800.f * occ;
                const float fc = clampf(std::min(fcAir, fcOcc), 400.f, 22000.f);
                rt.airCoef = clampf(1.f - std::exp(-2.f * kPi * fc / float(sampleRate_)), 0.f, 1.f);
            }
        }

        rebuildPans(s, az, el, spread);
    }
}

void SpatialBusMixer::setReflections(const float* data, int count) {
    if (!data) return;
    count = std::clamp(count, 0, kMaxSources);
    const int stride = 1 + 3 * kMaxReflTaps;
    for (int s = 0; s < count; ++s) {
        SourceRuntime& rt = src_[s];
        const float* p = data + size_t(s) * stride;
        const int n = std::clamp(int(p[0]), 0, kMaxReflTaps);
        rt.rtgtN = n;
        for (int t = 0; t < n; ++t) {
            RTap& tap = rt.rtgt[t];
            tap.delay = clampf(p[1 + t * 3 + 0], 0.001f, 0.19f);
            tap.gain = clampf(p[1 + t * 3 + 1], 0.f, 1.f);
            tap.bus = std::clamp(int(p[1 + t * 3 + 2]), 0, buses_ - 1);
        }
    }
}

// ------------------------------------------------------------------- mix

/**
 * One early reflection: read the stem `delaySamples` behind the write index
 * (linear interpolation) and add it to the tap's bus at output frame `frame`.
 */
static inline void addReflTap(
    float* busOut, int frames, int frame,
    const float* buf, int len, int widx,
    int bus, float gain, float delaySamples)
{
    const int di = int(delaySamples);
    const float f = delaySamples - float(di);
    int r0 = widx - di;
    if (r0 < 0) r0 += len;
    int r1 = r0 - 1;
    if (r1 < 0) r1 += len;
    const float y = buf[size_t(r0)] * (1.f - f) + buf[size_t(r1)] * f;
    busOut[size_t(bus) * size_t(frames) + size_t(frame)] += y * gain;
}

void SpatialBusMixer::mix(const float* stems, int sources, int frames, float* busOut) {
    if (!busOut || sources <= 0 || frames <= 0) return;
    sources = std::min(sources, kMaxSources);
    std::memset(busOut, 0, sizeof(float) * size_t(buses_) * size_t(frames));

    for (int off = 0; off < frames; off += kSubBlock) {
        const int n = std::min(kSubBlock, frames - off);
        const float u = float(off + n) / float(frames);
        std::fill(lowSum_.begin(), lowSum_.begin() + n, 0.f);

        for (int s = 0; s < sources; ++s) {
            SourceRuntime& rt = src_[s];
            const float* src = stems + size_t(s) * size_t(frames) + off;
            float* low = scratchLow_.data();
            float* high = scratchHigh_.data();

            const float prevHigh = rt.highGain;
            const float prevLow = rt.lowGain;
            rt.highGain += (rt.tgtHigh - rt.highGain) * kGainSmooth;
            rt.lowGain += (rt.tgtLow - rt.lowGain) * kGainSmooth;
            const float invN = 1.f / float(n);
            const float dHigh = (rt.highGain - prevHigh) * invN;
            const float dLow = (rt.lowGain - prevLow) * invN;
            float gHigh = prevHigh;
            float gLow = prevLow;

            const float airCoef = rt.airCoef;
            for (int i = 0; i < n; ++i) {
                gHigh += dHigh;
                gLow += dLow;
                const float x = src[i];
                // 4th-order Linkwitz-Riley (LR4) crossover: sums flat (0 dB) in-phase at 90 Hz.
                const float lo = rt.lowPass2.process(rt.lowPass1.process(x)) * gLow;
                const float hi = rt.highPass2.process(rt.highPass1.process(x));
                if (airCoef >= 0.999f) {
                    rt.airState = hi;
                } else {
                    rt.airState += airCoef * (hi - rt.airState);
                }
                low[i] = lo;
                high[i] = rt.airState * gHigh;
                lowSum_[size_t(i)] += lo;
            }

            bool changed = rt.curN != rt.tgtN;
            if (!changed) {
                for (int t = 0; t < rt.tgtN; ++t) {
                    if (rt.cur[t].bus != rt.tgt[t].bus ||
                        std::fabs(rt.cur[t].gain - rt.tgt[t].gain) > 1e-4f) {
                        changed = true;
                        break;
                    }
                }
            }

            if (changed) {
                // One block of crossfade: the old pair fades out, the new one in.
                for (int t = 0; t < rt.curN; ++t) {
                    mixOne(high, busOut + size_t(rt.cur[t].bus) * frames + off, n,
                           rt.cur[t].gain * (1.f - u));
                }
                for (int t = 0; t < rt.tgtN; ++t) {
                    mixOne(high, busOut + size_t(rt.tgt[t].bus) * frames + off, n,
                           rt.tgt[t].gain * u);
                }
            } else {
                for (int t = 0; t < rt.tgtN; ++t) {
                    mixOne(high, busOut + size_t(rt.tgt[t].bus) * frames + off, n,
                           rt.tgt[t].gain);
                }
            }

            // Early reflections: the raw stem goes into the source delay line
            // and each tap reads it back at its own delay onto the tap's bus.
            // Tap changes crossfade across the call like the pan taps above.
            {
                bool rchanged = rt.rcurN != rt.rtgtN;
                if (!rchanged) {
                    for (int t = 0; t < rt.rtgtN; ++t) {
                        const RTap& a = rt.rcur[t];
                        const RTap& b = rt.rtgt[t];
                        if (a.bus != b.bus || std::fabs(a.gain - b.gain) > 1e-4f ||
                            std::fabs(a.delay - b.delay) > 1e-7f) {
                            rchanged = true;
                            break;
                        }
                    }
                }
                float* dBuf = rt.delayBuf.data();
                const int dLen = int(rt.delayBuf.size());
                const int baseIdx = rt.delayIdx;
                // Wall absorption low-pass (~5 kHz at 48 kHz) so early reflections do not sound harshly bright.
                const float reflAlpha = 0.45f;
                float rState = rt.reflLpfState;
                for (int i = 0; i < n; ++i) {
                    int w = baseIdx + i;
                    if (w >= dLen) w -= dLen;
                    rState += reflAlpha * (src[i] - rState);
                    dBuf[size_t(w)] = rState;
                }
                rt.reflLpfState = rState;
                rt.delayIdx = baseIdx + n;
                if (rt.delayIdx >= dLen) rt.delayIdx -= dLen;

                const float sr = float(sampleRate_);
                auto runTap = [&](const RTap& tap, float tapGain) {
                    const float delaySamples = tap.delay * sr;
                    const int di = int(delaySamples);
                    const float f = delaySamples - float(di);
                    const float f0 = 1.f - f;
                    float* dst = busOut + size_t(tap.bus) * size_t(frames) + off;
                    int r0 = baseIdx - di;
                    if (r0 < 0) r0 += dLen;
                    int r1 = r0 - 1;
                    if (r1 < 0) r1 += dLen;
                    for (int i = 0; i < n; ++i) {
                        dst[i] += (dBuf[size_t(r0)] * f0 + dBuf[size_t(r1)] * f) * tapGain;
                        if (++r0 >= dLen) r0 = 0;
                        if (++r1 >= dLen) r1 = 0;
                    }
                };
                if (rchanged) {
                    for (int t = 0; t < rt.rcurN; ++t) runTap(rt.rcur[t], rt.rcur[t].gain * (1.f - u));
                    for (int t = 0; t < rt.rtgtN; ++t) runTap(rt.rtgt[t], rt.rtgt[t].gain * u);
                } else {
                    for (int t = 0; t < rt.rtgtN; ++t) runTap(rt.rtgt[t], rt.rtgt[t].gain);
                }
            }
        }

        // The low path is direction-free: one sum, added to every bus with
        // 1/N so the coherent sum keeps its level.
        const float lowGain = 1.f / float(buses_);
        for (int b = 0; b < buses_; ++b) {
            mixOne(lowSum_.data(), busOut + size_t(b) * frames + off, n, lowGain);
        }
    }

    for (int s = 0; s < sources; ++s) {
        SourceRuntime& rt = src_[s];
        std::copy(rt.tgt, rt.tgt + rt.tgtN, rt.cur);
        rt.curN = rt.tgtN;
        std::copy(rt.rtgt, rt.rtgt + rt.rtgtN, rt.rcur);
        rt.rcurN = rt.rtgtN;
    }
}

void SpatialBusMixer::renderReverb(const float* busOut, int frames, float* out) {
    if (!out || frames <= 0) return;
    if (wet_ <= 0.f || preDelay_[0].empty() || int(reverbIn_[0].size()) < frames) {
        std::memset(out, 0, sizeof(float) * size_t(frames) * 4);
        return;
    }

    // Contiguous bus-outer / sample-inner AmbiX gather into reverbIn_[W,Y,Z,X].
    for (int c = 0; c < 4; ++c) {
        std::memset(reverbIn_[c].data(), 0, sizeof(float) * size_t(frames));
    }
    float* rW = reverbIn_[0].data();
    float* rY = reverbIn_[1].data();
    float* rZ = reverbIn_[2].data();
    float* rX = reverbIn_[3].data();

    for (int b = 0; b < buses_; ++b) {
        const float* bus = busOut + size_t(b) * size_t(frames);
        const float gw = send_ * 0.70710678f;
        const float gy = send_ * busSin_[b];
        const float gz = send_ * (dome_ ? busDirY_[b] : 0.70710678f * 0.25f);
        const float gx = send_ * busCos_[b];
        mixOne(bus, rW, frames, gw);
        mixOne(bus, rY, frames, gy);
        mixOne(bus, rZ, frames, gz);
        mixOne(bus, rX, frames, gx);
    }

    const bool predelay = preDelaySamples_ > 0;
    const int pdLen = int(preDelay_[0].size());
    for (int i = 0; i < frames; ++i) {
        const float in[4] = {rW[i], rY[i], rZ[i], rX[i]};
        float delayed[4];
        for (int c = 0; c < 4; ++c) {
            auto& buf = preDelay_[c];
            buf[size_t(preDelayIdx_)] = in[c];
            if (!predelay) {
                delayed[c] = in[c];
            } else {
                int r = preDelayIdx_ - preDelaySamples_;
                if (r < 0) r += pdLen;
                delayed[c] = buf[size_t(r)];
            }
        }
        if (++preDelayIdx_ >= pdLen) preDelayIdx_ = 0;

        out[size_t(i) * 4 + 0] = reverb_[0].process(delayed[0]) * wet_;
        out[size_t(i) * 4 + 1] = reverb_[1].process(delayed[1]) * wet_;
        out[size_t(i) * 4 + 2] = reverb_[2].process(delayed[2]) * wet_;
        out[size_t(i) * 4 + 3] = reverb_[3].process(delayed[3]) * wet_;
    }
}
