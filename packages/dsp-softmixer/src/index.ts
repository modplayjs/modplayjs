// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2026 Bitti09 — modplayjs contributors
// dsp-softmixer — libxmp-parity software mixer.
//
// Ported 1:1 from the C sources in reference/libxmp/src:
//   - mixer.c       libxmp_mixer_softmixer: per-voice loop, gain/pan
//     splitting, chunk loop, anticlick, queued swaps, loop reposition,
//     wraparound patching, integer downmix (downmix_int_16bit).
//   - mix_all.c     the eight interpolation mixers (+ IT filter variants):
//     NEAREST_8BIT/16BIT, LINEAR_8BIT/16BIT, SPLINE_* with the verbatim
//     integer macro math (VAR_NORM 16.16 chunk-local pos/frac, UPDATE_POS,
//     MIX_STEREO_AC ramps at old_vl >> 8 + delta_l, FILTER_LEFT/RIGHT).
//   - precomp_lut.h verbatim cubic spline tables (lut.ts).
//   - paula.h + mix_paula.c + precomp_blep.h the LIBXMP_PAULA_SIMULATOR
//     path: A500 BLEP band-limited-step output (paula.ts + blep-tables.ts),
//     selected behind SoftMixerOptions.mode = 'paula' with the
//     XMP_FLAGS_A500 semantics (Amiga 4-channel MOD only).
//
// Everything mixes in the exact C integer domain: the per-tick buffer is
// int32, samples are materialized to native int16/int8 (with the C guard
// bytes), gains are those C integers (vol_l >> 8), and the downmix is
// >> (DOWNMIX_SHIFT - amplify) with int16 clamping. Only the final output
// handed to the OutputPlugin is converted to float (smp / 32768).

import type { Core as CoreIface, DspPlugin } from '@modplayjs/core';
import {
  SampleFlags,
  VoiceFlag,
  Quirk,
  NoteFlag,
  type VoiceState,
  type SampleData,
  type ChannelState,
} from '@modplayjs/core';
import { PaulaState, BLEP_TABLE, MINIMUM_INTERVAL } from './paula.js';
import {
  cubic_spline_lut0,
  cubic_spline_lut1,
  cubic_spline_lut2,
  cubic_spline_lut3,
} from './lut.js';

/** mixer.h:9-10 — fixed-point fractional shift/mask (16.16). */
const SMIX_SHIFT = 16;
const SMIX_MASK = 0xffff;
/** mixer.h:6. */
const C4_PERIOD = 428.0;
/** mixer.c:36 — the C downmix shift. */
const DOWNMIX_SHIFT = 12;
/** mixer.c:148 ANTICLICK_FPSHIFT. */
const ANTICLICK_FPSHIFT = 24;
/**
 * C `(int64)(uint32_sq) * (int64)sample >> 32` — the arithmetic shift of a
 * 64-bit product. `sq` is a uint32 (do_anticlick's stepmul_sq) and
 * `sample` an int32; the product reaches 2^63 and a double only holds 53
 * bits, so the unsigned factor is split into 2^16 halves:
 *   sq = hi*2^16 + lo        (both exact, hi <= 2^16)
 *   product = hi*sample*2^16 + lo*sample
 * Every term stays below 2^48, so each is exact, and the >> 32 shift is
 * applied to the two parts separately with the low part floored (the C
 * shift floors toward -infinity).
 */
function mulShift32(sq: number, sample: number): number {
  const hi = Math.floor(sq / 65536);
  const lo = sq - hi * 65536;
  const hiPart = hi * sample;      // <= 2^16 * 2^31 = 2^47
  const loPart = lo * sample;      // <= 2^16 * 2^31 = 2^47
  // value = hiPart*2^16 + loPart, and
  // floor(value / 2^32) = floor(hiPart / 2^16) + floor(((hiPart mod 2^16)*2^16 + loPart)/2^32)
  const q = Math.floor(hiPart / 65536);
  const rem = hiPart - q * 65536;  // 0 <= rem < 2^16
  return q + Math.floor((rem * 65536 + loPart) / 0x100000000);
}

/** mix_all.c:63 PREAMP_BITS. */
const PREAMP_BITS = 15;
/** mixer.h:12 FILTER_SHIFT. */
const FILTER_SHIFT = 22;
/** LIM16_* (mixer.c:33-35). */
const LIM16_HI = 32767;
const LIM16_LO = -32768;
/** FILTER_MIN/MAX (mix_all.c:66-67). */
const FILTER_MIN = -65536 * (1 << PREAMP_BITS);
const FILTER_MAX = 65535 * (1 << PREAMP_BITS);
/** SPLINE constants (mix_all.c:59-64). */
const SPLINE_SHIFT = 14;
const SPLINE_FRACBITS = 10;
const SPLINE_FRACSHIFT = SMIX_SHIFT - SPLINE_FRACBITS - 2;
const SPLINE_FRACMASK = (((1 << (SMIX_SHIFT - SPLINE_FRACSHIFT)) - 1) & ~3);

/** libxmp DEFAULT_AMPLIFY (common.h:143). */
const DEFAULT_AMPLIFY = 1;

const SHRT_MAX = 0x7fff;

/**
 * Mixer behaviour configuration. Everything off = libxmp defaults.
 */
export interface SoftMixerOptions {
  /**
   * Rendering engine for resampling:
   *  - `'libxmp'` (default): exact libxmp mix_all.c interpolation mixers
   *    (nearest/linear/spline per the core's interp setting).
   *  - `'paula'`: the LIBXMP_PAULA_SIMULATOR A500 path (BLEP synthesis on
   *    the Paula clock, nearest-stepped source at PAULA_HZ granularity).
   *    Intended for 4-channel Amiga MOD; the A500 mixers only support
   *    mono 8-bit sources — other voices are skipped, exactly like the C
   *    NULL entries in libxmp_a500_mixers[].
   */
  mode?: 'libxmp' | 'paula' | 'openmpt';
  /**
   * Output channel layout:
   *  - `'panned'` (default): module pans (libxmp semantics).
   *  - `'lrlr'`: hard left/right alternate — ch0 L, ch1 R, ch2 L, ch3 R
   *    (chn < 4 only; channels 4+ keep their module pan).
   *  - `'lrrl'`: OpenMPT/PaulaLib Amiga default — ch0 L, ch1 R, ch2 R,
   *    ch3 L.
   *
   * The XR host also sends `front180`, `full360` and `spatial3d`; the mixer
   * leaves those alone (the host owns the spatial layout) and only the two
   * Amiga layouts change the stereo downmix.
   */
  layout?: 'panned' | 'lrlr' | 'lrrl' | 'front180' | 'full360' | 'spatial3d';
  /**
   * Amiga output-filter mode (Paula mode): `'off'` (full bypass — no
   * Paula/Amiga low-pass at all), `'a500'` (fixed A500 output filter, LED
   * off by default) or `'a500led'` (LED 3.3 kHz low-pass on from the
   * start). E00/E01 toggle the LED table live in `'a500'`/`'a500led'`.
   * Engages only for genuine 4-channel Amiga MODs (strict allowlist);
   * everything else full-bypasses. Only meaningful with mode = 'paula'.
   */
  amigaFilter?: 'off' | 'a500' | 'a500led';
  /** Volume ramping mode: 'off' (raw retro), 'normal' (libxmp default), 'sensitive' (no fade-in on fresh attacks). */
  ramping?: 'off' | 'normal' | 'sensitive';
  /**
   * libxmp XMP_PLAYER_AMPLIFY (s.amplify, DEFAULT_AMPLIFY = 1). Scales
   * the integer downmix. 0 = default.
   */
  amplify?: number;
}

/** A materialized native sample: the C xxs->data layout —
 *  [guard slots = 4 zero bytes][frames][tail ≥ 4 slots]. */
interface NativeSample {
  /** int16 or int8 view incl. pre-guard; data starts at slot `pre`. */
  data: Int16Array | Int8Array;
  pre: number;
}

const nativeCache = new WeakMap<SampleData, NativeSample>();

const TAIL_SLOTS = 8;

/**
 * Materialize xxs->data in the C layout. Stored floats are exactly
 * int/32768 (16-bit) or int/128 (8-bit), so the native ints are recovered
 * losslessly with rounding — only values already out of int range clamp.
 */
function nativeOf(xxs: SampleData): NativeSample {
  let nat = nativeCache.get(xxs);
  if (nat) return nat;
  const bits16 = (xxs.flags & SampleFlags.BITS16) !== 0;
  const stereo = (xxs.flags & SampleFlags.STEREO) !== 0;
  const chn = stereo ? 2 : 1;
  const len = xxs.length * chn;
  const scale = bits16 ? 32768 : 128;
  if (bits16) {
    const pre = 4 * chn;
    const buf = new Int16Array(pre + len + TAIL_SLOTS * chn);
    for (let i = 0; i < len; i++) {
      let v = Math.round((xxs.data[i] ?? 0) * scale);
      if (v > 32767) v = 32767;
      else if (v < -32768) v = -32768;
      buf[pre + i] = v;
    }
    nat = { data: buf, pre };
  } else {
    const pre = 4 * chn;
    const buf = new Int8Array(pre + len + TAIL_SLOTS * chn);
    for (let i = 0; i < len; i++) {
      let v = Math.round((xxs.data[i] ?? 0) * scale);
      if (v > 127) v = 127;
      else if (v < -128) v = -128;
      buf[pre + i] = v;
    }
    nat = { data: buf, pre };
  }
  // sample.c:408-417 — the extra samples are NOT zero:
  //   for (i = 0; i < extralen; i++)
  //       xxs->data[bytelen + i] = xxs->data[bytelen - framelen + i];
  //   for (i = -1; i >= -4; i--)
  //       xxs->data[i] = xxs->data[framelen + i];
  // extralen is 4 (8-bit mono), 8 (16-bit mono / 8-bit stereo) or 16
  // (16-bit stereo) BYTES, i.e. 4 frames of chn slots: the last frame is
  // repeated at the end, the first frame at the start. Linear/spline
  // interpolators read these slots (sptr[pos + chn], spline taps).
  const nat2 = nat;
  const sptr = nat2.data;
  const pre = nat2.pre;
  const tailSlots = 4 * chn;
  for (let i = 0; i < tailSlots; i++) {
    sptr[pre + len + i] = sptr[pre + len - chn + (i % chn)]!;
  }
  for (let i = 1; i <= pre; i++) {
    sptr[pre - i] = sptr[pre + ((pre - i) % chn)]!;
  }
  nativeCache.set(xxs, nat);
  return nat;
}

/**
 * init_sample_wraparound storage (mixer.c:52-62 struct loop_data +
 * :224-283 init_sample_wraparound). Slots are typed-array ELEMENTS
 * (int16/int8): C's prologue_num/epilogue_num are in samples, ×2 for
 * stereo (mixer.c:242-243) and ×2 for 16-bit byte multiplicities
 * (:246-248, :252-253) — the byte counts divide back to the same slot
 * counts, so one slot-based implementation covers both resolutions.
 */
const LOOP_PROLOGUE = 1;
const LOOP_EPILOGUE = 2;

interface LoopData {
  active: boolean;
  nat: NativeSample;
  /** slot index of loop start (start * chn + pre). */
  start: number;
  /** slot index of loop end (end * chn + pre). */
  end: number;
  firstLoop: boolean;
  bidir: boolean;
  prologueNum: number;
  epilogueNum: number;
  prologue: Int32Array;
  epilogue: Int32Array;
}

function newLoopData(): LoopData {
  return {
    active: false,
    nat: { data: new Int16Array(0), pre: 0 },
    start: 0,
    end: 0,
    firstLoop: false,
    bidir: false,
    prologueNum: 0,
    epilogueNum: 0,
    prologue: new Int32Array(8),
    epilogue: new Int32Array(8),
  };
}

/** Host interp mirror (synced each frame from core.ctx.s.interp). */
let coreInterp = 1;

/** init_sample_wraparound (mixer.c:224-283), extended to 3/4 frames for 8-tap sinc. */
function initSampleWraparound(
  ld: LoopData,
  xxs: SampleData,
  vi: VoiceState,
  interp: number,
  sinc8 = false,
): void {
  ld.active = false;
  if ((!sinc8 && interp === 0 /* XMP_INTERP_NEAREST */) ||
    (xxs.flags & SampleFlags.LOOP) === 0) {
    return;
  }
  const nat = nativeOf(xxs);
  ld.nat = nat;
  const stereo = (xxs.flags & SampleFlags.STEREO) !== 0;
  const chn = stereo ? 2 : 1;
  ld.start = nat.pre + vi.start * chn;
  ld.end = nat.pre + vi.end * chn;
  const loopSlots = ld.end - ld.start;
  if (loopSlots <= 0) return;
  ld.firstLoop = (vi.flags & VoiceFlag.SAMPLE_LOOP) === 0;
  ld.active = true;

  const pFrames = sinc8 ? 3 : LOOP_PROLOGUE;
  const eFrames = sinc8 ? 4 : LOOP_EPILOGUE;
  ld.prologueNum = pFrames * chn;
  ld.epilogueNum = eFrames * chn;
  ld.bidir = (vi.flags & VoiceFlag.VOICE_BIDIR) !== 0;

  const sptr = nat.data;
  const { start, end, prologueNum, epilogueNum } = ld;

  for (let i = 0; i < prologueNum; i++) {
    ld.prologue[i] = sptr[start - prologueNum + i]!;
  }
  for (let i = 0; i < epilogueNum; i++) {
    ld.epilogue[i] = sptr[end + i]!;
  }

  if (!ld.firstLoop) {
    for (let i = 0; i < prologueNum; i++) {
      if (ld.bidir) {
        // Mirror around loop start (safe even for short loops).
        const frameOff = Math.floor((prologueNum - 1 - i) / chn);
        const c = i % chn;
        const srcFrame = frameOff % (loopSlots / chn);
        sptr[start - prologueNum + i] = sptr[start + srcFrame * chn + c]!;
      } else {
        const off = ((end - prologueNum + i - start) % loopSlots + loopSlots) % loopSlots;
        sptr[start - prologueNum + i] = sptr[start + off]!;
      }
    }
  }
  for (let i = 0; i < epilogueNum; i++) {
    if (ld.bidir) {
      const frameOff = Math.floor(i / chn);
      const c = i % chn;
      const loopFrames = loopSlots / chn;
      const srcFrame = Math.max(0, loopFrames - 1 - (frameOff % loopFrames));
      sptr[end + i] = sptr[start + srcFrame * chn + c]!;
    } else {
      sptr[end + i] = sptr[start + (i % loopSlots)]!;
    }
  }
}

/** reset_sample_wraparound (mixer.c:289-310). */
function resetSampleWraparound(ld: LoopData): void {
  if (!ld.active) return;
  const sptr = ld.nat.data;
  for (let i = 0; i < ld.prologueNum; i++) {
    sptr[ld.start - ld.prologueNum + i] = ld.prologue[i]!;
  }
  for (let i = 0; i < ld.epilogueNum; i++) {
    sptr[ld.end + i] = ld.epilogue[i]!;
  }
}

export class SoftMixer implements DspPlugin {
  readonly name = 'softmixer';
  readonly channels = 64;

  /**
   * Interpolation setting mirror: 0 nearest, 1 linear, 2 spline
   * (XMP_INTERP_*). Synced from `core.ctx.s.interp` at the top of every
   * renderFrame; set it via CoreConfig.interp or setInterpolation().
   */
  interp = 1;
  /** Master volume ratio m.mvol/m.mvolbase parity (default = no change). */
  mvol = 0;
  mvolbase = 0;
  /** libxmp XMP_PLAYER_AMPLIFY (s.amplify, DEFAULT_AMPLIFY = 1). */
  amplify = DEFAULT_AMPLIFY;
  /** Runtime-safe mode/layout mirrors (set via configure()). */
  mode: 'libxmp' | 'paula' | 'openmpt' = 'libxmp';
  layout: 'panned' | 'lrlr' | 'lrrl' | 'front180' | 'full360' | 'spatial3d' = 'panned';
  amigaFilter: 'off' | 'a500' | 'a500led' = 'a500';
  ramping: 'off' | 'normal' | 'sensitive' = 'normal';

  private bidirAdjust = 0;

  /** ticksize >> ANTICLICK_SHIFT — do_anticlick's tail length (:150). */
  private dischargeFrames = 0;
  /** ticksize × 2 int accumulators (s->buf32). */
  private buf32 = new Int32Array(0);
  /** Reused loop wraparound state (avoids per-voice per-tick allocation). */
  private readonly loopData: LoopData = newLoopData();

  /**
   * Spatial mode: every module channel is mixed into its own mono bus instead
   * of the stereo pair, so the host can feed one audio object per channel.
   * The pan/layout information is not applied here — it becomes the object's
   * azimuth in the host. Off by default; the stereo path is untouched.
   */
  spatial = false;
  /** Mono stems of the last rendered tick, normalised to [-1, 1]. */
  readonly stemOut: Float32Array[] = [];
  private stemBuf: Int32Array[] = [];
  /** Per-voice Paula state (vi->paula; one per voice slot). */
  private paula: PaulaState[] = [];
  private paulaVoicesInited = -1;
  private paulaFreqInited = -1;

  private opts: Required<SoftMixerOptions> = {
    mode: 'libxmp',
    layout: 'panned',
    amigaFilter: 'a500',
    ramping: 'normal',
    amplify: DEFAULT_AMPLIFY,
  };

  constructor(options?: SoftMixerOptions) {
    this.applyOpts(options);
  }

  private applyOpts(options?: SoftMixerOptions): void {
    if (options?.mode !== undefined) this.opts.mode = options.mode;
    if (options?.layout !== undefined) this.opts.layout = options.layout;
    if (options?.amigaFilter !== undefined) this.opts.amigaFilter = options.amigaFilter;
    if (options?.ramping !== undefined) this.opts.ramping = options.ramping;
    if (options?.amplify !== undefined && options.amplify > 0) this.opts.amplify = options.amplify;
    this.mode = this.opts.mode;
    this.layout = this.opts.layout;
    this.amigaFilter = this.opts.amigaFilter;
    this.ramping = this.opts.ramping;
    this.amplify = this.opts.amplify;
  }

  /** Runtime re-configuration (safe while stopped; applies next frame). */
  configure(options: SoftMixerOptions): void {
    this.applyOpts(options);
  }

  reset(): void {
    // Paula states re-init with the sample rate at the next frame
    // (libxmp_paula_init runs from mixer_reset).
    this.paulaVoicesInited = -1;
    this.paulaFreqInited = -1;
  }

  /** Per-voice paula init (libxmp_paula_init; one paula_state per voice). */
  private initPaula(core: CoreIface): void {
    const voices = core.voiceStates.length;
    const freq = core.sampleRate;
    if (this.paulaVoicesInited === voices && this.paulaFreqInited === freq) return;
    if (this.paulaVoicesInited !== voices) {
      this.paula = Array.from({ length: voices }, () => new PaulaState());
      this.paulaVoicesInited = voices;
    }
    this.paulaFreqInited = freq;
    for (const p of this.paula) p!.init(freq);
  }

  renderFrame(core: CoreIface, out: Float32Array, ticks: number): void {
    const mod = core.module!;
    const s = core.ctx.s;

    // Keep the core's Amiga filter mirror fresh (the user setting lives on
    // the mixer); the core re-inits p.filter when the value changes.
    core.setAmigaFilter(this.amigaFilter);

    coreInterp = s.interp;
    this.interp = s.interp;

    // mixer_prepare (mixer.c): mvol/mvolbase from the module (IT
    // it_load.c:1528-1530; S3M s3m_load.c:714-715). 0 = no scaling.
    this.mvol = mod.mvol ?? 0;
    this.mvolbase = mod.mvolbase ?? 0;

    // IT bidir shorten (mixer.c:520-523): IS_PLAYER_MODE_IT.
    this.bidirAdjust = mod.readEventType === 3 /* IT */ ? 1 : 0;

    const ticksize = s.ticksize;
    this.dischargeFrames = ticksize >> 3 /* ANTICLICK_SHIFT */;

    if (this.mode === 'paula') this.initPaula(core);

    if (this.buf32.length < ticksize * 2) this.buf32 = new Int32Array(ticksize * 2);
    const buf32 = this.buf32;

    for (let t = 0; t < ticks; t++) {
      this.renderTick(core, buf32, ticksize);

      // downmix_int_16bit (mixer.c:106-131): shift = DOWNMIX_SHIFT - amp.
      // OpenMPT mode keeps full float32 precision from buf32 and applies
      // channel-count headroom scaling BEFORE soft limiting, preventing
      // premature 16-bit hard clipping on dense multi-channel modules.
      const shift = DOWNMIX_SHIFT - this.amplify;
      if (this.mode === 'openmpt') {
        const headroom = 1 / Math.sqrt(Math.max(4, mod.chn) / 4);
        const scale = headroom / (32768 * (1 << shift));
        const base = t * ticksize * 2;
        const limit = Math.min(ticksize * 2, out.length - base);
        for (let i = 0; i < limit; i++) {
          const x = buf32[i]! * scale;
          const a = x < 0 ? -x : x;
          if (a <= 0.92) {
            out[base + i] = x;
          } else {
            const ex = a - 0.92;
            const y = 0.92 + (0.08 * ex) / (0.08 + ex);
            out[base + i] = x < 0 ? -y : y;
          }
        }
      } else {
        const gain = 1 / 32768;
        for (let i = 0; i < ticksize * 2; i++) {
          let smp = buf32[i]! >> shift;
          if (smp > LIM16_HI) smp = LIM16_HI;
          else if (smp < LIM16_LO) smp = LIM16_LO;
          const fi = t * ticksize * 2 + i;
          if (fi < out.length) out[fi] = smp * gain;
        }
      }
    }
  }

  /** libxmp_mixer_softmixer core: one tick of mixing into buf32. */
  private renderTick(core: CoreIface, buf32: Int32Array, ticksize: number): void {
    const mod = core.module!;
    const voices = core.voiceStates;
    const xcArr = core.channelStates;

    // libxmp_mixer_prepare (mixer.c:449-469): clear the tick buffer.
    buf32.fill(0, 0, ticksize * 2);
    if (this.spatial) this.prepareStems(core, ticksize);

    for (let voc = 0; voc < voices.length; voc++) {
      const vi = voices[voc]!;

      // Spatial: this voice writes into its channel's mono bus. Everything
      // else (positions, ramps, anticlick) keeps operating on one buffer.
      const stem =
        this.spatial && vi.chn >= 0 && vi.chn < this.stemBuf.length
          ? this.stemBuf[vi.chn]!
          : null;
      const mixBuf = stem ?? buf32;

      // do_anticlick discharge of a cut voice (mixer.c:535-541): only
      // when interp > NEAREST (mixer.c:537-539). C discharges into the
      // NEXT tick's buffer (s->buf32 is cleared at prepare) — here the
      // buffer is cleared per tick, and the discharge lands at its start.
      if ((vi.flags & VoiceFlag.ANTICLICK) !== 0) {
        if (coreInterp > 0) {
          this.doAnticlick(mixBuf, 0, vi, this.dischargeFrames);
        }
        vi.flags &= ~VoiceFlag.ANTICLICK;
      }

      // mixer.c:543-545: C checks vi->chn < 0 (unbound slot).
      if (vi.chn < 0) continue;

      if (vi.period < 1) {
        // :546-550 — invalid period kills the voice.
        core.virt?.resetVoice(voc, true);
        continue;
      }

      // Negative positions clamp (mixer.c:552-555).
      if (vi.pos < 0.0) vi.pos = 0.0;
      vi.pos0 = vi.pos;

      let vol = vi.vol;

      // Mix volume (S3M and IT) (mixer.c:556-560). C: int division.
      if (this.mvolbase > 0 && this.mvol !== this.mvolbase) {
        vol = Math.trunc((vol * this.mvol) / this.mvolbase);
      }

      // Pan → vol split (mixer.c:562-569). Pan domain: signed -0x80..0x7f
      // (player.c:1413 finalpan = finalpan - 0x80). PAN_SURROUND 0x8000.
      let pan = vi.pan;
      // Layout overrides (Amiga hard panning). Only meaningful in the
      // Paula mode: the Amiga wiring exists to route the channels to the
      // correct A500 speaker. With the libxmp mixers the module pans are
      // the reference, and forcing hard L/R here would double the
      // per-speaker amplitude and clip the output.
      if (this.mode === 'paula' && (this.layout === 'lrlr' || this.layout === 'lrrl') && pan !== 0x8000 && vi.chn < 4) {
        const hardLeft = this.layout === 'lrlr'
          ? vi.chn % 2 === 0
          : vi.chn === 0 || vi.chn === 3;
        pan = hardLeft ? -0x80 : 0x7f;
      }
      let volL: number, volR: number;
      if (stem !== null) {
        // Mono bus: the azimuth is applied by the host, so both channels
        // carry the same amplitude and the pan is not baked in here.
        // 0x80 is the centre-pan gain of the stereo split above; matching it
        // keeps the summed stems at the same level as a centred mix.
        volL = vol * 0x80;
        volR = vol * 0x80;
      } else if (pan === 0x8000) {
        volL = vol * 0x80;
        volR = -vol * 0x80;
      } else {
        volL = vol * (0x80 - pan);
        volR = vol * (0x80 + pan);
      }

      // The unbound/released voices (smp = -1 after virt_resetvoice):
      // the C's = the slot freed (chn = FREE = -1) and skipped by the
      // chn < 0 check; ours keeps the slot bound with the stale sample
      // id — skip before getSample (which throws on the negative ids).
      if (vi.smp < 0) continue;

      let xxs: SampleData;
      // Sample is paused — skip channel unless queued (mixer.c:571-583).
      if ((vi.flags & VoiceFlag.SAMPLE_PAUSED) !== 0) {
        if ((vi.flags & VoiceFlag.SAMPLE_QUEUED) === 0 || vi.queued.smp < 0) {
          vi.flags &= ~VoiceFlag.SAMPLE_QUEUED;
          continue;
        }
        this.hotswapSample(vi, vi.queued.smp, core);
        xxs = core.getSample(vi.smp);
        this.adjustVoiceEnd(vi, xxs);
        vi.pos = vi.start;
      } else {
        xxs = core.getSample(vi.smp);
      }

      // get_current_sample tail (mixer.c:406-422): adjust_voice_end runs
      // EVERY frame — when the voice releases, the loop bounds switch
      // from the sustain loop to the sample's regular loop (IT sustain
      // → ping-pong release, e.g. pattern_loop_it100).
      this.adjustVoiceEnd(vi, xxs);

      // step (mixer.c:584) + sanity (:586-588). C keeps the double step
      // for the chunk-boundary pos commit and converts to fixed point for
      // the mix_fn call.
      const c5spd = xxs.c5spd ?? mod.c4rate;
      const stepDouble = (C4_PERIOD * c5spd) / core.sampleRate / vi.period;
      if (!Number.isFinite(stepDouble) || stepDouble < 0.001 || stepDouble > SHRT_MAX) {
        continue;
      }

      // init_sample_wraparound (mixer.c:593).
      const useSinc8 = this.mode === 'openmpt';
      const ld = this.loopData;
      initSampleWraparound(ld, xxs, vi, coreInterp, useSinc8);

      // Ramp size + deltas (mixer.c:595-597). C: int division. The
      // ramp budget carries across chunks (mixer.c:672-680).
      let rampBudget =
        this.ramping === 'off'
          ? 0
          : this.ramping === 'sensitive' && vi.old_vl === 0 && vi.old_vr === 0
            ? 0
            : ticksize >> 3 /* ANTICLICK_SHIFT */;
      const rampsize = rampBudget;
      const deltaL = rampsize > 0 ? Math.trunc((volL - vi.old_vl) / rampsize) : 0;
      const deltaR = rampsize > 0 ? Math.trunc((volR - vi.old_vr) / rampsize) : 0;

      let size = ticksize;
      let usmp = ticksize;

      // Strict Amiga allowlist: the A500 BLEP tables (the fixed Paula
      // output low-pass + the LED 3.3 kHz stage) only engage for genuine
      // 4-channel Amiga MODs with the filter setting on — everything else
      // full-bypasses to the plain mixer (libxmp mixer.c:506-514).
      const paulaOn = mod.isAmigaMod === true && this.amigaFilter !== 'off';
      const paula = this.mode === 'paula' && paulaOn ? this.paula[voc] ?? null : null;
      // LED table live state: p.filter is toggled by E0x (E00/E01) and
      // initialized from the 'a500'/'a500led' setting on load/reset.
      const tabnum = core.ctx.p.filter !== 0 ? BLEP_TABLE.A500_LED : BLEP_TABLE.A500;

      while (size > 0) {
        // split_noloop (mixer.c:598-600): channel split forces loop split.
        const splitNoloop =
          vi.chn >= 0 && vi.chn < xcArr.length && xcArr[vi.chn]!.split !== 0;

        // How many samples until loop break / sample end (mixer.c:603-629).
        let samples: number;
        let stepDir: number;
        const reverse = (vi.flags & VoiceFlag.VOICE_REVERSE) !== 0;
        if (!reverse) {
          if (vi.pos >= vi.end) {
            samples = 0;
            if (--usmp <= 0) break;
          } else {
            let c = Math.ceil((vi.end - vi.pos) / stepDouble);
            if (c > size) c = size;
            samples = c;
          }
          stepDir = stepDouble;
        } else {
          if (vi.pos <= vi.start) {
            samples = 0;
            if (--usmp <= 0) break;
          } else {
            let c = Math.ceil((vi.pos - vi.start) / stepDouble);
            if (c > size) c = size;
            samples = c;
          }
          stepDir = -stepDouble;
        }

        let bufPos = (ticksize - size) * 2;
        // C advances buf_pos by mix_size right after mixing (mixer.c:704)
        // and then uses the ADVANCED pointer for do_anticlick in both the
        // one-shot and queued-swap paths. Keep a separate cursor so the
        // discharge lands after the frames that were actually mixed.
        let bufPosAfter = bufPos;

        if (vi.vol !== 0) {
          // mixer.c:631-761 — the C exact mixer body.
          if (samples > 0) {
            // VAR_NORM (mix_all.c:179-184): chunk-local int pos + frac.
            // C's vi->pos is in SAMPLE units (one channel); the chunk pos
            // multiplies by chn once (mix_all.c:180).
            const chn = (xxs.flags & SampleFlags.STEREO) !== 0 ? 2 : 1;
            const posInt = Math.trunc(vi.pos) * chn + nativeOf(xxs).pre;
            const frac = Math.trunc((1 << SMIX_SHIFT) * (vi.pos - Math.trunc(vi.pos)));
            const bits16 = (xxs.flags & SampleFlags.BITS16) !== 0;
            const stereo = (xxs.flags & SampleFlags.STEREO) !== 0;
            // mix_fn step: step_dir * (1 << SMIX_SHIFT) (mixer.c:704).
            const stepFixed = Math.trunc(stepDir * (1 << SMIX_SHIFT));

            // rsize = frames WITHOUT ramping (mixer.c:656-671). The
            // rampsize budget carries across chunks of the same tick.
            let rsize = 0;
            if (rampBudget > samples) {
              rampBudget -= samples;
            } else {
              rsize = samples - rampBudget;
              rampBudget = 0;
            }
            if (deltaL === 0 && deltaR === 0) rsize = samples;

            // Hipolito capture pre-values (mixer.c:645-653): the LAST
            // frame of this chunk, before this voice's mix.
            const lastNeg = bufPos + (samples - 1) * 2;
            const prevL = mixBuf[lastNeg] ?? 0;
            const prevR = mixBuf[lastNeg + 1] ?? 0;

            if (paula !== null && !bits16 && !stereo) {
              // The C's libxmp_a500_mixers[] only has mono 8-bit entries;
              // other voices hit NULL mix_fn and are skipped silently
              // (mixer.c:685 `if (mix_fn != NULL)`).
              this.mixPaula(
                mixBuf, bufPos, nativeOf(xxs), posInt, frac,
                vlOf(volL), vrOf(volR), stepFixed, samples, tabnum, paula,
              );
            } else if (paula === null) {
              this.mixSample(
                mixBuf, bufPos, xxs, posInt, frac, vi,
                volL, volR, deltaL, deltaR,
                stepFixed, samples, rsize,
              );
            }

            // Hipolito post-capture (mixer.c:716-718): the voice's own
            // last-frame contribution = post − pre of the LAST frame.
            vi.sleft = (mixBuf[lastNeg] ?? 0) - prevL;
            vi.sright = (mixBuf[lastNeg + 1] ?? 0) - prevR;
            bufPosAfter = bufPos + samples * 2;

            // old_vl bookkeeping (mixer.c:710-711).
            vi.old_vl += samples * deltaL;
            vi.old_vr += samples * deltaR;

            // pos commit (mixer.c:703): the double pos advances by the
            // chunk step × samples (the int/frac pair is discarded).
            vi.pos += stepDir * samples;
          } else {
            // mixer.c:577-582 + :604-610: samples == 0 with a live voice —
            // the --usmp guard; nothing mixed, pos unchanged.
          }
          size -= samples;
        } else {
          // Inaudible voice: pos advances without buffer writes (the C
          // skip happens via vi->vol check before the mix call).
          vi.pos += stepDir * samples;
          size -= samples;
        }

        // has_active_loop (mixer.c:326-335).
        const hasLoop =
          (xxs.flags & SampleFlags.LOOP) !== 0 ||
          ((xxs.flags & SampleFlags.SUSTAIN) !== 0 && (~vi.flags & VoiceFlag.RELEASE) !== 0);

        // One-shot samples do not loop (mixer.c:716-730).
        if (
          (!hasLoop || splitNoloop) &&
          (vi.flags & VoiceFlag.SAMPLE_QUEUED) === 0
        ) {
          if (size > 0) {
            // do_anticlick + set_sample_end(1) (mixer.c:720-726).
            this.doAnticlick(mixBuf, bufPosAfter, vi, size);
            this.setSampleEnd(core, vi, 1);
          }
          size = 0;
          continue;
        }

        // Loop reposition / queued swap (mixer.c:730-762).
        const reverse2 = (vi.flags & VoiceFlag.VOICE_REVERSE) !== 0;
        if (
          size > 0 ||
          (!reverse2 && vi.pos >= vi.end) ||
          (reverse2 && vi.pos <= vi.start)
        ) {
          if ((vi.flags & VoiceFlag.SAMPLE_QUEUED) !== 0) {
            // Protracker sample swap (mixer.c:733-755).
            if (size > 0) {
              this.doAnticlick(mixBuf, bufPosAfter, vi, size);
            }
            // The C short-circuits the <0 check before touching the
            // sample table (mixer.c:728) — this MOD hits it: voices
            // queued with smp -1 while a one-shot ends.
            const queuedSmp = vi.queued.smp;
            if (queuedSmp < 0) {
              vi.flags &= ~VoiceFlag.SAMPLE_QUEUED;
              vi.flags |= VoiceFlag.SAMPLE_PAUSED;
              this.setSampleEnd(core, vi, 1);
              size = 0;
              continue;
            }
            const queued = core.getSample(queuedSmp);
            if (!hasLoop && queued && (queued.flags & SampleFlags.LOOP) === 0) {
              vi.flags &= ~VoiceFlag.SAMPLE_QUEUED;
              vi.flags |= VoiceFlag.SAMPLE_PAUSED;
              this.setSampleEnd(core, vi, 1);
              size = 0;
              continue;
            }
            resetSampleWraparound(ld);
            this.hotswapSample(vi, vi.queued.smp, core);
            const newXxs = core.getSample(vi.smp);
            this.adjustVoiceEnd(vi, newXxs);
            initSampleWraparound(ld, newXxs, vi, coreInterp, useSinc8);
            vi.pos = vi.start;
            xxs = newXxs;
            continue;
          }
          if (this.loopReposition(vi, xxs)) {
            resetSampleWraparound(ld);
            initSampleWraparound(ld, xxs, vi, coreInterp, useSinc8);
          }
        }
      } // while size

      // reset_sample_wraparound + old_vl/vr commit (mixer.c:765-767).
      resetSampleWraparound(ld);
      let panEnd = vi.pan;
      let volEnd = vi.vol;
      if (this.mvolbase > 0 && this.mvol !== this.mvolbase) {
        volEnd = Math.trunc((volEnd * this.mvol) / this.mvolbase);
      }
      let volL2: number, volR2: number;
      if (stem !== null) {
        volL2 = volEnd * 0x80;
        volR2 = volEnd * 0x80;
      } else if (panEnd === 0x8000) {
        volL2 = volEnd * 0x80;
        volR2 = -volEnd * 0x80;
      } else {
        volL2 = volEnd * (0x80 - panEnd);
        volR2 = volEnd * (0x80 + panEnd);
      }
      vi.old_vl = volL2;
      vi.old_vr = volR2;
    } // voices

    if (this.spatial) this.downmixStems(buf32, ticksize);
  }

  /** Allocate/clear one mono accumulator per module channel for this tick. */
  private prepareStems(core: CoreIface, ticksize: number): void {
    const n = core.channelStates.length;
    while (this.stemBuf.length < n) this.stemBuf.push(new Int32Array(0));
    while (this.stemOut.length < n) this.stemOut.push(new Float32Array(0));
    for (let ch = 0; ch < n; ch++) {
      let b = this.stemBuf[ch]!;
      if (b.length < ticksize * 2) {
        b = new Int32Array(ticksize * 2);
        this.stemBuf[ch] = b;
      }
      b.fill(0, 0, ticksize * 2);
      let o = this.stemOut[ch]!;
      if (o.length < ticksize) {
        o = new Float32Array(ticksize);
        this.stemOut[ch] = o;
      }
    }
  }

  /**
   * Publish the mono stems and keep the stereo buffer populated, so a spatial
   * render still yields a usable stereo fallback (and the existing parity
   * tests keep seeing the same buffer shape).
   */
  private downmixStems(buf32: Int32Array, ticksize: number): void {
    const shift = DOWNMIX_SHIFT - this.amplify;
    // Preserve full float32 dynamic range into the native spatial bus mixer
    // (no premature 16-bit quantization/clipping) and sum stereo samples
    // (L + R) * 0.5 instead of dropping the right channel.
    const invScale = 1 / (32768 * (1 << shift));
    for (let ch = 0; ch < this.stemBuf.length; ch++) {
      const src = this.stemBuf[ch]!;
      const dst = this.stemOut[ch]!;
      for (let i = 0; i < ticksize; i++) {
        const vL = src[i * 2]!;
        const vR = src[i * 2 + 1]!;
        buf32[i * 2] = (buf32[i * 2] ?? 0) + vL;
        buf32[i * 2 + 1] = (buf32[i * 2 + 1] ?? 0) + vR;
        dst[i] = ((vL + vR) * 0.5) * invScale;
      }
    }
  }

  /**
   * adjust_voice_end (mixer.c:333-355; the xtra/sustain part mirrors
   * get_current_sample :406-422 semantics with our SampleData flags).
   */
  private adjustVoiceEnd(vi: VoiceState, xxs: SampleData): void {
    vi.flags &= ~VoiceFlag.VOICE_BIDIR;

    const sustainActive =
      (xxs.flags & SampleFlags.SUSTAIN) !== 0 &&
      (~vi.flags & VoiceFlag.RELEASE) !== 0;
    if (sustainActive) {
      vi.start = xxs.sustainStart;
      vi.end = xxs.sustainEnd;
      if ((xxs.flags & SampleFlags.SUSTAIN_BIDIR) !== 0) {
        vi.flags |= VoiceFlag.VOICE_BIDIR;
      }
    } else if ((xxs.flags & SampleFlags.LOOP) !== 0) {
      vi.start = xxs.loopStart;
      if (
        (xxs.flags & SampleFlags.LOOP_FULL) !== 0 &&
        (~vi.flags & VoiceFlag.SAMPLE_LOOP) !== 0
      ) {
        vi.end = xxs.length;
      } else {
        vi.end = xxs.loopEnd;
        if ((xxs.flags & SampleFlags.BIDIR) !== 0) {
          vi.flags |= VoiceFlag.VOICE_BIDIR;
        }
      }
    } else {
      vi.start = 0;
      vi.end = xxs.length;
    }
  }

  /** hotswap_sample (mixer.c:395-404) + libxmp_mixer_setpatch(:855-888). */
  private hotswapSample(vi: VoiceState, smp: number, core: CoreIface): void {
    const vol = vi.vol;
    const pan = vi.pan;
    // libxmp_mixer_setpatch(ctx, voc, smp, 0):
    vi.smp = smp;
    vi.vol = 0;
    vi.pan = 0;
    vi.flags &= ~(
      VoiceFlag.SAMPLE_LOOP |
      VoiceFlag.SAMPLE_QUEUED |
      VoiceFlag.SAMPLE_PAUSED |
      VoiceFlag.VOICE_REVERSE |
      VoiceFlag.VOICE_BIDIR
    );
    vi.fidx = 0;
    this.setSampleEnd(core, vi, 0);
    // mixer_voicepos(ctx, voc, 0, 0):
    vi.pos = 0;
    // hotswap_sample continues:
    vi.flags |= VoiceFlag.SAMPLE_LOOP;
    vi.vol = vol;
    vi.pan = pan;
    const xxs = core.getSample(vi.smp);
    this.adjustVoiceEnd(vi, xxs);
  }

  /**
   * loop_reposition (mixer.c:357-393): wrap or flip the position;
   * returns whether the loop state changed (C's return value gates the
   * caller's wraparound re-init).
   */
  private loopReposition(vi: VoiceState, xxs: SampleData): boolean {
    const loopChanged = (vi.flags & VoiceFlag.SAMPLE_LOOP) === 0;
    vi.flags |= VoiceFlag.SAMPLE_LOOP;
    if (loopChanged) this.adjustVoiceEnd(vi, xxs);

    if ((vi.flags & VoiceFlag.VOICE_BIDIR) === 0) {
      // Reposition for next loop.
      if ((vi.flags & VoiceFlag.VOICE_REVERSE) === 0) {
        vi.pos -= vi.end - vi.start;
      } else {
        vi.pos += vi.end - vi.start;
      }
    } else {
      // Bidirectional loop: switch directions.
      vi.flags ^= VoiceFlag.VOICE_REVERSE;
      if ((vi.flags & VoiceFlag.VOICE_REVERSE) !== 0) {
        // OpenMPT Bidi-Loops.it: IT ping-pong loops are one sample shorter.
        vi.pos = vi.end * 2 - this.bidirAdjust - vi.pos;
      } else {
        vi.pos = vi.start * 2 - vi.pos;
      }
    }
    // Safety check (mixer.c:387-391).
    if (vi.pos > xxs.length + 1) {
      vi.pos = xxs.length + 1;
    }
    return loopChanged;
  }

  /**
   * set_sample_end (mixer.c:197-217).
   */
  private setSampleEnd(core: CoreIface, vi: VoiceState, end: 0 | 1): void {
    const xcArr = core.channelStates;
    if (xcArr === undefined || vi.chn < 0 || vi.chn >= xcArr.length) return;
    const xc: ChannelState = xcArr[vi.chn]!;
    if (end) {
      xc.note_flags |= NoteFlag.SAMPLE_END;
      if ((core.module?.quirks ?? 0) & Quirk.RSTCHN) {
        core.virt?.resetVoice(core.voiceStates.indexOf(vi), false);
      }
    } else {
      xc.note_flags &= ~NoteFlag.SAMPLE_END;
    }
  }

  /**
   * do_anticlick (mixer.c:148-195). `atPos` is the slot offset; the
   * mixer.c:166-168 buf == NULL variant (discharge into the next tick's
   * buffer) lands at position 0 of the freshly cleared buffer here.
   */
  private doAnticlick(
    buf32: Int32Array,
    atPos: number,
    vi: VoiceState,
    count: number,
  ): void {
    const sl = vi.sleft;
    const sr = vi.sright;
    vi.sleft = 0;
    vi.sright = 0;
    if (sl === 0 && sr === 0) return;
    if (count > this.dischargeFrames) count = this.dischargeFrames;
    if (count <= 0) return;
    // C: stepval = (1 << ANTICLICK_FPSHIFT) / count; stepmul = stepval ×
    // count; per frame: stepmul -= stepval; level =
    // ((stepmul >> (FPSHIFT - 16))² × smp) >> 32 with smp the last mixed
    // output in the fixed domain. sleft/sright are int32-domain captures;
    // the float model note in the old port does not apply here.
    const stepval = Math.trunc((1 << ANTICLICK_FPSHIFT) / count);
    let stepmul = stepval * count;
    // C: while ((stepmul -= stepval) > 0) — the decrement happens FIRST,
    // so the first written frame carries (1 − 1/count)², not the full
    // level (the last mixed frame already contains it).
    let n = 0;
    while ((stepmul -= stepval) > 0 && n < count) {
      const stepmulShifted = stepmul >> (ANTICLICK_FPSHIFT - 16);
      // C: uint32 stepmul_sq = stepmul >> 8; stepmul_sq *= stepmul_sq —
      // the square is a 32-BIT UNSIGNED multiply and wraps mod 2^32. At
      // the max (stepmul>>8 = 65536) the square = 2^32 → 0: the C's
      // first discharge frame is silent where the naive exact square
      // would put the full level. Math.imul reproduces the wrap (the
      // signed bit pattern = the unsigned mod 2^32).
      const sm2 = Math.imul(stepmulShifted, stepmulShifted) >>> 0;
      const idx = atPos + n * 2;
      // C: *buf += (stepmul_sq * (int64)smp) >> 32 — a 64-bit signed
      // product with an ARITHMETIC shift. stepmul_sq reaches 2^32-1 and
      // smp 2^31, so the product exceeds 2^53 and a double cannot hold it
      // exactly. mulShift32() splits the unsigned factor into 2^16 halves
      // to keep every intermediate exact.
      buf32[idx] = (buf32[idx] ?? 0) + mulShift32(sm2, sl);
      buf32[idx + 1] = (buf32[idx + 1] ?? 0) + mulShift32(sm2, sr);
      n++;
    }
  }

  /**
   * FILTER_LEFT / FILTER_RIGHT accumulator (mix_all.c:112,119):
   *   sl64 = (a0*ASL(smp,PREAMP_BITS) + b0*fl1 + b1*fl2) >> FILTER_SHIFT
   * evaluated in int64 in the C. A double sum is not exact: each product
   * reaches 2^23 * 2^31 = 2^54 and the total 2^56. The split below keeps
   * every intermediate exact:
   *   c = cHi*2^11 + cLo         (0 <= cLo < 2^11, |cHi| <= 2^12)
   *   P = sum cHi*s  (|P| <= 2^46, exact in a double)
   *   Q = sum cLo*s  (|Q| <= 2^45, exact)
   *   sum = P*2^11 + Q  =>  floor(sum / 2^22)
   *       = floor(P/2^11) + floor(((P mod 2^11)*2^11 + Q) / 2^22)
   * with `P mod 2^11` non-negative, which is what the arithmetic shift
   * does (floor toward -infinity).
   */
  private filterSum64(
    a0: number, s0: number,
    b0: number, s1: number,
    b1: number, s2: number,
  ): number {
    const SPLIT = 2048; // 1 << 11
    const aHi = Math.floor(a0 / SPLIT);
    const aLo = a0 - aHi * SPLIT;
    const b0Hi = Math.floor(b0 / SPLIT);
    const b0Lo = b0 - b0Hi * SPLIT;
    const b1Hi = Math.floor(b1 / SPLIT);
    const b1Lo = b1 - b1Hi * SPLIT;
    const P = aHi * s0 + b0Hi * s1 + b1Hi * s2;
    const Q = aLo * s0 + b0Lo * s1 + b1Lo * s2;
    const q = Math.floor(P / SPLIT);
    const rem = P - q * SPLIT; // 0 <= rem < SPLIT
    const t = rem * SPLIT + Q;
    return q + Math.floor(t / (1 << FILTER_SHIFT));
  }

  /**
   * The eight libxmp interpolation mixers (mix_all.c), dispatched inline
   * by width/source. All math is the C integer domain: chunk-local
   * pos/frac 16.16, integer gains (vol_l >> 8), MIX_STEREO(_AC) ramps.
   */
  private mixSample(
    buf32: Int32Array,
    bufPos0: number,
    xxs: SampleData,
    posInt: number,
    frac: number,
    vi: VoiceState,
    volL: number,
    volR: number,
    deltaL: number,
    deltaR: number,
    stepFixed: number,
    samples: number,
    rsize: number,
  ): void {
    const nat = nativeOf(xxs);
    const sptr = nat.data;
    const bits16 = (xxs.flags & SampleFlags.BITS16) !== 0;
    const stereo = (xxs.flags & SampleFlags.STEREO) !== 0;
    const chn = stereo ? 2 : 1;

    // Filter selection (mixer.c:641-645 + mix_all.c LIST(linear_filter)):
    // QUIRK_FILTER && XMP_DSP_LOWPASS set FLAG_FILTER at setpatch; the
    // mixer applies the biquad when coefficients exist. See
    // env-flt-max.it: cutoff >= 0xfe with resonance 0 bypasses.
    const useFilter =
      (vi.filter.a0 !== 0 || vi.filter.b0 !== 0 || vi.filter.b1 !== 0) &&
      !(vi.filter.cutoff >= 0xfe && vi.filter.resonance === 0) &&
      coreInterp > 0;
    const family =
      this.mode === 'openmpt' ? 3 : coreInterp === 0 ? 0 : coreInterp === 2 ? 2 : 1;
    const filterActive = useFilter && family !== 0;

    const a0 = vi.filter.a0, b0 = vi.filter.b0, b1 = vi.filter.b1;
    let fl1 = vi.filter.l1, fl2 = vi.filter.l2;
    let fr1 = vi.filter.r1, fr2 = vi.filter.r2;

    // mix_fn receives vl = vol_l >> 8 (mixer.c:708). The AC deltas are
    // passed at full scale: MIX_*_AC adds delta_l to the running old_vl,
    // whose >> 8 forms the level (mix_all.c:150-158).
    const vl = Math.trunc(volL / 256);
    const vr = Math.trunc(volR / 256);
    const dvl = deltaL;
    const dvr = deltaR;

    let oldVlRun = vi.old_vl;
    let oldVrRun = vi.old_vr;

    let p = posInt;
    let f = frac;
    const rampFrames = samples - rsize;
    const c2 = chn << 1;
    const c3 = c2 + chn;
    const c4 = chn << 2;
    const absStep = stepFixed < 0 ? -stepFixed : stepFixed;
    const sincLut =
      family === 3
        ? absStep <= 68813 /* ~1.05 << 16 */
          ? SINC8_BANDS[0]!
          : absStep <= 95027 /* ~1.45 << 16 */
            ? SINC8_BANDS[1]!
            : absStep <= 137626 /* ~2.10 << 16 */
              ? SINC8_BANDS[2]!
              : SINC8_BANDS[3]!
        : SINC8_BANDS[0]!;
    const sincSh = bits16 ? 14 : 6;
    const splineSh = bits16 ? SPLINE_SHIFT : SPLINE_SHIFT - 8;

    let bufPos = bufPos0;
    for (let n = 0; n < samples; n++) {
      let smpL: number;
      let smpR: number;
      if (family === 0) {
        // NEAREST_8BIT/16BIT (mix_all.c:40-46).
        if (bits16) {
          smpL = sptr[p]!;
          smpR = stereo ? sptr[p + 1]! : smpL;
        } else {
          smpL = sptr[p]! << 8;
          smpR = stereo ? (sptr[p + 1]! << 8) : smpL;
        }
      } else if (family === 1) {
        // LINEAR_8BIT/16BIT (mix_all.c:48-58).
        const l1 = bits16 ? sptr[p]! : sptr[p]! << 8;
        const l2 = bits16 ? sptr[p + chn]! : sptr[p + chn]! << 8;
        smpL = l1 + (((f >> 1) * (l2 - l1)) >> (SMIX_SHIFT - 1));
        if (stereo) {
          const r1 = bits16 ? sptr[p + 1]! : sptr[p + 1]! << 8;
          const r2 = bits16 ? sptr[p + 1 + chn]! : sptr[p + 1 + chn]! << 8;
          smpR = r1 + (((f >> 1) * (r2 - r1)) >> (SMIX_SHIFT - 1));
        } else {
          smpR = smpL;
        }
      } else if (family === 3) {
        // OpenMPT-style 8-tap Kaiser-windowed sinc (256 phases, cutoff-adapted, 14-bit fixed).
        const phase = (f >> (SMIX_SHIFT - 8)) & 255;
        const base = phase << 3;
        const k0 = sincLut[base]!;
        const k1 = sincLut[base + 1]!;
        const k2 = sincLut[base + 2]!;
        const k3 = sincLut[base + 3]!;
        const k4 = sincLut[base + 4]!;
        const k5 = sincLut[base + 5]!;
        const k6 = sincLut[base + 6]!;
        const k7 = sincLut[base + 7]!;
        smpL =
          (k0 * (sptr[p - c3] ?? 0) +
            k1 * (sptr[p - c2] ?? 0) +
            k2 * (sptr[p - chn] ?? 0) +
            k3 * (sptr[p] ?? 0) +
            k4 * (sptr[p + chn] ?? 0) +
            k5 * (sptr[p + c2] ?? 0) +
            k6 * (sptr[p + c3] ?? 0) +
            k7 * (sptr[p + c4] ?? 0)) >>
          sincSh;
        if (stereo) {
          const pr = p + 1;
          smpR =
            (k0 * (sptr[pr - c3] ?? 0) +
              k1 * (sptr[pr - c2] ?? 0) +
              k2 * (sptr[pr - chn] ?? 0) +
              k3 * (sptr[pr] ?? 0) +
              k4 * (sptr[pr + chn] ?? 0) +
              k5 * (sptr[pr + c2] ?? 0) +
              k6 * (sptr[pr + c3] ?? 0) +
              k7 * (sptr[pr + c4] ?? 0)) >>
            sincSh;
        } else {
          smpR = smpL;
        }
      } else {
        // SPLINE_8BIT/16BIT (mix_all.c:73-88).
        const fIdx = f >> SPLINE_FRACSHIFT;
        const f2 = (fIdx & SPLINE_FRACMASK) >> 2;
        const L0 = cubic_spline_lut0[f2]!;
        const L1 = cubic_spline_lut1[f2]!;
        const L2 = cubic_spline_lut2[f2]!;
        const L3 = cubic_spline_lut3[f2]!;
        smpL =
          (L0 * (sptr[p - chn] ?? 0) +
            L1 * (sptr[p] ?? 0) +
            L3 * (sptr[p + c2] ?? 0) +
            L2 * (sptr[p + chn] ?? 0)) >>
          splineSh;
        if (stereo) {
          const pr = p + 1;
          smpR =
            (L0 * (sptr[pr - chn] ?? 0) +
              L1 * (sptr[pr] ?? 0) +
              L3 * (sptr[pr + c2] ?? 0) +
              L2 * (sptr[pr + chn] ?? 0)) >>
            splineSh;
        } else {
          smpR = smpL;
        }
      }

      if (filterActive) {
        // FILTER_LEFT / FILTER_RIGHT (mix_all.c:111-125). C evaluates
        //   sl64 = (a0 * XMP_ASL(smp, PREAMP_BITS) + b0*fl1 + b1*fl2) >> 22
        // in int64: b0*fl1 alone reaches 2^54 (b0 <= 2^23, fl1 clamped to
        // ±65536*2^15 = 2^31), so a double sum is NOT exact and loses the
        // low bits that decide the arithmetic shift. filterSum64 splits
        // each product into a 2^16 high part and a [0,65535] low part, both
        // exact in doubles, and reassembles the shifted value.
        let sl = this.filterSum64(a0, smpL << PREAMP_BITS, b0, fl1, b1, fl2);
        if (sl < FILTER_MIN) sl = FILTER_MIN;
        else if (sl > FILTER_MAX) sl = FILTER_MAX;
        fl2 = fl1; fl1 = sl;
        smpL = sl >> PREAMP_BITS;
        if (stereo) {
          // FILTER_RIGHT (mix_all.c:119-125).
          let sr = this.filterSum64(a0, smpR << PREAMP_BITS, b0, fr1, b1, fr2);
          if (sr < FILTER_MIN) sr = FILTER_MIN;
          else if (sr > FILTER_MAX) sr = FILTER_MAX;
          fr2 = fr1; fr1 = sr;
          smpR = sr >> PREAMP_BITS;
        } else {
          // FILTER_MONO (mix_all.c:127-131) filters only the left value,
          // and the caller then mixes it to both channels:
          // MIX_STEREO(smpl, smpl). Our copy of the pre-filter sample in
          // smpR must move after the filter, otherwise the right channel
          // plays the unfiltered signal (Pavel Kocourek IT, ch9-11).
          smpR = smpL;
        }
      }

      // MIX_STEREO(_AC) (mix_all.c:146-159) — stereo out always.
      if (n < rampFrames) {
        // MIX_*_AC: level = old >> 8, stepped per frame.
        buf32[bufPos] = (buf32[bufPos] ?? 0) + smpL * (oldVlRun >> 8);
        buf32[bufPos + 1] = (buf32[bufPos + 1] ?? 0) + smpR * (oldVrRun >> 8);
        oldVlRun += dvl;
        oldVrRun += dvr;
      } else {
        buf32[bufPos] = (buf32[bufPos] ?? 0) + smpL * vl;
        buf32[bufPos + 1] = (buf32[bufPos + 1] ?? 0) + smpR * vr;
      }
      bufPos += 2;

      // UPDATE_POS (mix_all.c:94-98).
      f += stepFixed;
      p += f >> SMIX_SHIFT;
      f &= SMIX_MASK;
    }

    // SAVE_FILTER_* (mix_all.c:229-245).
    if (filterActive) {
      vi.filter.l1 = fl1;
      vi.filter.l2 = fl2;
      if (stereo) {
        vi.filter.r1 = fr1;
        vi.filter.r2 = fr2;
      } else {
        vi.filter.r1 = fl1;
        vi.filter.r2 = fl2;
      }
    }
  }

  /**
   * libxmp_paula mixers (mix_paula.c:132-170): PAULA_SIMULATION per
   * frame + MIX mono/stereo, int8 mono sources. The paula VAR re-shifts
   * the gains <<8 (mix_paula.c:118-128) — vl/vr arrive as vol_l>>8.
   * No AC ramp variants exist for the A500 mixers (mix_paula.c:172-180).
   */
  private mixPaula(
    buf32: Int32Array,
    bufPos0: number,
    nat: NativeSample,
    posInt: number,
    frac: number,
    vl: number,
    vr: number,
    stepFixed: number,
    samples: number,
    tabnum: number,
    paula: PaulaState,
  ): void {
    const vlFull = vl << 8;
    const vrFull = vr << 8;
    const sptr = nat.data;

    let pos = posInt;
    let f = frac;
    let count = samples;
    let bufPos = bufPos0;

    for (; count; count--) {
      // PAULA_SIMULATION (mix_paula.c:107-133); step = fixed int step.
      const step = stepFixed;
      const numIn = Math.trunc(paula.remainder / MINIMUM_INTERVAL);
      const ministep = numIn > 0 ? Math.trunc(step / numIn) : 0;

      // input is always sampled at a higher rate than output
      for (let i = 0; i < numIn - 1; i++) {
        paula.inputSample(sptr[pos]!);
        paula.doClock(MINIMUM_INTERVAL);
        // UPDATE_POS(ministep) (mix_paula.c:99-105) — mono, no chn.
        f += ministep;
        pos += f >> SMIX_SHIFT;
        f &= SMIX_MASK;
      }
      paula.inputSample(sptr[pos]!);
      paula.remainder -= numIn * MINIMUM_INTERVAL;

      paula.doClock(Math.trunc(paula.remainder));
      const smpIn = paula.outputSample(tabnum);
      paula.doClock(MINIMUM_INTERVAL - Math.trunc(paula.remainder));
      f += step - (numIn - 1) * ministep;
      pos += f >> SMIX_SHIFT;
      f &= SMIX_MASK;

      paula.remainder += paula.fdiv;

      // MIX_STEREO (mix_paula.c:135-140).
      buf32[bufPos] = (buf32[bufPos] ?? 0) + smpIn * vlFull;
      buf32[bufPos + 1] = (buf32[bufPos + 1] ?? 0) + smpIn * vrFull;
      bufPos += 2;
    }
  }
}

/** mix_fn gain arguments (mixer.c:708): vl = vol_l >> 8. */
function vlOf(volL: number): number {
  return Math.trunc(volL / 256);
}
function vrOf(volR: number): number {
  return Math.trunc(volR / 256);
}

export function createSoftMixerPlugin(options?: SoftMixerOptions): DspPlugin {
  return new SoftMixer(options);
}

/** Raw Paula state introspection for players/tools. */
/** Modified Bessel function I0(x) for Kaiser windowing. */
function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const half = x * 0.5;
  for (let k = 1; k <= 20; k++) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/**
 * Build an 8-tap Kaiser-windowed sinc table (beta = 9.6377, OpenMPT stopband
 * ~-96 dB, 256 fractional phases, 14-bit fixed point, DC-normalized per phase)
 * at a given normalized low-pass cutoff (0 < cutoff <= 1).
 */
function buildKaiserSinc8(cutoff: number): Int16Array {
  const phases = 256;
  const taps = 8;
  const half = 4;
  const beta = 9.6377;
  const invI0 = 1.0 / besselI0(beta);
  const lut = new Int16Array(phases * taps);
  const raw = new Float64Array(taps);
  for (let p = 0; p < phases; p++) {
    const frac = p / phases;
    let sum = 0;
    for (let t = 0; t < taps; t++) {
      const x = (t - 3) - frac; // tap 3 = pos 0, tap 4 = pos +1
      const ax = x * cutoff;
      const sinc = Math.abs(ax) < 1e-9 ? cutoff : Math.sin(Math.PI * ax) / (Math.PI * x);
      const u = x / half; // [-1, 1]
      const win =
        Math.abs(u) >= 1.0
          ? 0
          : besselI0(beta * Math.sqrt(1.0 - u * u)) * invI0;
      const v = sinc * win;
      raw[t] = v;
      sum += v;
    }
    const scale = sum !== 0 ? 16384 / sum : 16384;
    const base = p * taps;
    for (let t = 0; t < taps; t++) {
      lut[base + t] = Math.round(raw[t]! * scale);
    }
  }
  return lut;
}

/**
 * Multi-band 8-tap Kaiser-windowed sinc tables for `mode = 'openmpt'`:
 * band 0 = upsampling / unity (cutoff 1.0), bands 1..3 = progressively lower
 * cutoff for upward pitch-shifting (downsampling) to suppress foldback aliasing.
 */
const SINC8_BANDS: readonly Int16Array[] = [
  buildKaiserSinc8(1.0),
  buildKaiserSinc8(0.75),
  buildKaiserSinc8(0.5),
  buildKaiserSinc8(0.3),
];

export { PaulaState, PAULA_HZ, MINIMUM_INTERVAL, BLEP_SIZE } from './paula.js';
