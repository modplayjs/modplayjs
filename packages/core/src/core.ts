// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2026 Bitti09 — modplayjs contributors
// Ported from: libxmp player.c (frame loop) + control.c (lifecycle).
// Core player. Ports libxmp's context lifecycle and frame loop:
// - xmp_start_player (player.c:1940-2054)
// - xmp_play_frame (player.c:2064-2176) incl. next_order (:1736-1813),
//   next_row (:1815-1849), read_row (:814-857), check_delay (:744-812),
//   inject_event (:1715-1730), check_end_of_module (:2047-2061),
//   reset_channels (:683-742)
// - set_position (control.c:63-132)
// Scan integration mirrors load.c epilogue → libxmp_scan_sequences.
//
// Timing model (binding): ticksize = (int)(freq × time_factor × rrate /
// bpm / 1000), truncated, min 1<<ANTICLICK_SHIFT = 8 (mixer.h:13).
// time_factor=10 (DEFAULT_TIME_FACTOR), rrate=250 (PAL_RATE) — release-pr smoke test.

import { depackIce, isIcePacked } from './depack/ice.js';
import { depackPp, isPpPacked } from './depack/pp.js';
import { md5Hex } from './depack/md5.js';
import { MODULE_QUIRKS, XmpFlag, XmpMode } from './depack/moduleQuirks.js';
import { CoreState, FlowFlag, FLOW_MODE_GENERIC, PeriodType, Quirk, ReadEventType } from './model/constants.js';
import type { FlowMode, PeriodType as PeriodTy, Quirks, ReadEventType as ReadEventTy } from './model/constants.js';
import { ChannelFlags, EnvelopeFlags, XMP_KEY_OFF } from './model/model.js';

import {
  RowDelay,
  EMPTY_EVENT,
  type ChannelState,
  type Event,
  type ModuleData,
  type PlayState,
  type FlowState,
  type MixerState,
  type VoiceState,
  type SampleData,
  type SampleMeta,
} from './model/model.js';
import * as FX from './model/fx.js';
import type {
  Core as CoreIface,
  CoreConfig,
  FormatPlugin,
  DspPlugin,
  OutputPlugin,
  LoadCtx,
} from './types/index.js';
import type { CoreContext } from './model/model.js';
import {
  ModplayError,
  StateError,
} from './errors.js';
import { Registries } from './registry.js';
import { VirtualLayer, keyInstruments } from './virtual.js';
import { SampleStore } from './samples.js';
import { Scanner, OrdInfo } from './scan.js';
import { resetFlow, processPatternLoop, processPatternJump, processPatternBreak } from './flow.js';
import {
  processTick,
  VolSlideFlag,
  TREMOR_FLAG,
  RETRIG,
  RESET,
} from './effects/index.js';

const MSN = (v: number) => (v >> 4) & 0x0f;
const LSN = (v: number) => v & 0x0f;

const XMP_MARK_END = 0xff;
/** XMP_MARK_SKIP (xmp.h:291) — S3M/IT skip position. */
const XMP_MARK_SKIP = 0xfe;
const ANTICLICK_SHIFT = 3;
/** DEFAULT_TIME_FACTOR common.h:454; PAL_RATE common.h:135. */
const DEFAULT_TIME_FACTOR = 10;
const PAL_RATE = 250;
/** Hard voice-pool ceiling (SMIX_NUMVOC default; XMP_MAX_VOICES equivalent). */
const MAXVOICES_LIMIT = 128;

/** mixer.c:426-446 libxmp_mixer_get_ticksize. */
function getTicksize(freq: number, timeFactor: number, rrate: number, bpm: number): number {
  if (freq <= 0 || bpm <= 0 || timeFactor <= 0 || rrate <= 0) return -1;
  const calc = freq * timeFactor * rrate / bpm / 1000;
  if (!Number.isFinite(calc)) return -1;
  let ticksize = Math.trunc(calc);
  if (ticksize < (1 << ANTICLICK_SHIFT)) ticksize = 1 << ANTICLICK_SHIFT;
  return ticksize;
}

function makeChannelState(): ChannelState {
  return {
    flags: 0, per_flags: 0, note_flags: 0, note: 0, key: 0,
    period: 0, finalPeriod: 0, ins: -1, old_ins: 0, smp: -1,
    mastervol: 0, delay: 0, keyoff: 0, fadeout: 0, ins_fade: 0,
    macro: { val: 0, target: 0, slide: 0, active: 0, finalvol: 0, notepan: 0 },
    noteslide: { slide: 0, fslide: 0, count: 0, speed: 0 },
    volume: 0, gvl: 0, rvv: 0, rpv: 0, split: 0, pair: 0,
    v_idx: 0, p_idx: 0, f_idx: 0, key_porta: 0,
    finetune: 0, per_adj: 0,
    vibrato: { lfo: { type: 0, rate: 0, depth: 0, phase: 0 }, memory: 0 },
    tremolo: { lfo: { type: 0, rate: 0, depth: 0, phase: 0 }, memory: 0 },
    panbrello: { lfo: { type: 0, rate: 0, depth: 0, phase: 0 }, memory: 0 },
    arpeggio: { val: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], size: 0, count: 0, memory: 0 },
    insvib: { lfo: { type: 0, rate: 0, depth: 0, phase: 0 }, sweep: 0 },
    offset: { val: 0, val2: 0, memory: 0 },
    retrig: { val: 0, count: 0, type: 0, limit: 0 },
    tremor: { up: 0, down: 0, count: 0, memory: 0 },
    vol: { slide: 0, fslide: 0, slide2: 0, memory: 0, fslide2: 0, memory2: 0 },
    fine_vol: { up_memory: 0, down_memory: 0 },
    gvol: { slide: 0, fslide: 0, memory: 0 },
    trackvol: { slide: 0, fslide: 0, memory: 0 },
    freq: { slide: 0, fslide: 0, memory: 0, down_memory: 0 },
    porta: { target: 0, dir: 0, slide: 0, memory: 0, note_memory: 0 },
    fine_porta: { up_memory: 0, down_memory: 0, xf_up_memory: 0, xf_down_memory: 0 },
    pan: { val: 0x80, slide: 0, fslide: 0, memory: 0, surround: 0 },
    invloop: { speed: 0, count: 0, pos: 0 },
    tempo_slide: 0,
    filter: { cutoff: 0xff, resonance: 0, envelope: 0, can_disable: 0 },
    delayed_event: { ...EMPTY_EVENT },
    delayed_ins: 0,
    key_memory: 0,
    info_period: 0, info_pitchbend: 0, info_position: 0,
    info_finalvol: 0, info_finalpan: 0x80, info_notepan: 0,
  };
}

export class Core implements CoreIface {
  readonly registries = new Registries();
  readonly samples = new SampleStore();
  readonly virt = new VirtualLayer();

  private _timeFactorRelative = 1.0;
  /** Reserved smix channels (xmp_start_smix) — appended after the song's
   * mod.chn; playNote()/stopNote() inject events into them. */
  private smixChannels = 0;
  private smixNext = 0;
  private activeDspName = 'softmixer';
  private eventScratch: (Event | undefined)[] = [];
  private _state: number = CoreState.UNLOADED;
  private _module: ModuleData | null = null;
  /** Per-order time/speed/bpm info (xxo_info) — used by the demo's seek bar. */
  ordInfo: OrdInfo[] = [];
  /** scan[seq] end ord/row/num per sequence — flattened for sequence 0 use. */
  private scanEnd = { ord: 0, row: 0, num: 0 };
  /** Per-sequence scan endpoints (C's p->scan[seq]) for setPosition. */
  private _scan: { ord: number; row: number; num: number }[] = [];

  private _p!: PlayState;
  private _flow!: FlowState;
  private _xc: ChannelState[] = [];
  private _s = {
    freq: 44100,
    format: 0,
    interp: 1,
    amplify: 1,
    mix: 100,
    numvoc: 128,
    ticksize: 0,
    dtright: 0,
    dtleft: 0,
    bidir_adjust: 0,
  };

  constructor(config?: CoreConfig) {
    this.initPlayerState();
    if (config?.sampleRate) this._s.freq = config.sampleRate;
    if (config?.interp !== undefined) this._s.interp = config.interp;
    if (config?.numVoices) this._s.numvoc = config.numVoices;
  }

  private initPlayerState(): void {
    this._p = {
      ord: 0,
      pos: 0,
      row: 0,
      frame: -1,
      speed: 6,
      bpm: 125,
      st26_speed: 0,
      sequence: 0,
      loop_count: 0,
      sequence_control: [],
      bad_sequence: 0,
      gvol: 64,
      master_vol: 100,
      smix_vol: 100,
      channel_vol: [],
      channel_mute: [],
      inject_event: [],
      flow: {
        pbreak: 0, jump: -1, delay: 0, jumpline: 0, loop_dest: -1,
        loop_param: -1, loop_start: -1, loop_count: 0, loop_active_num: 0,
        loop: [], num_rows: 0, end_point: 0, rowdelay: 0, rowdelay_set: 0,
        force_reposition: 0,
      },
      current_time: 0,
      filter: 0,
      flags: 0,
    };
    this._flow = this._p.flow;
  }

  get mixerState(): MixerState { return this._s as MixerState; }

  // ------------------------------------------------------------------
  // state views
  // ------------------------------------------------------------------

  get state(): CoreState { return this._state as CoreState; }
  get module(): ModuleData | null { return this._module; }
  get channels(): number { return this._module?.chn ?? 0; }
  get quirks(): number { return this._module?.quirks ?? 0; }

  get playState() {
    return {
      ord: this._p.ord,
      row: this._p.row,
      frame: this._p.frame,
      speed: this._p.speed,
      bpm: this._p.bpm,
      timeMs: this._p.current_time,
      loopCount: this._p.loop_count,
    };
  }

  get channelStates(): readonly ChannelState[] { return this._xc; }
  get voiceStates(): readonly VoiceState[] { return this.virt.voices; }
  get sampleRate(): number { return this._s.freq; }
  get ticksize(): number { return this._s.ticksize; }
  /**
   * The context view is read on every effect call and every mixer tick, so it
   * is built once per Core instead of allocating a fresh getter object per
   * access. The getters still read live state; only the wrapper is reused.
   */
  private _ctx?: CoreContext;

  get ctx(): CoreContext {
    if (this._ctx) return this._ctx;
    const self = this;
    return (this._ctx = {
      get p() { return self.internalP; },
      get s() { return self.mixerState; },
      get m() { return self._module!; },
      get channelStates() { return self._xc; },
      get voiceStates(): readonly VoiceState[] { return self.virt.voices; },
      get state() { return self._state as CoreState; },
      get quirks() { return self.quirks; },
    });
  }

  private _modMode: 'auto' | 'protracker' | 'noisetracker' | 'ft2' = 'auto';
  /** Amiga output-filter user setting ('off' = full bypass). The softmixer
   *  mirrors its amigaFilter option here via setAmigaFilter. */
  private _amigaFilter: 'off' | 'a500' | 'a500led' = 'a500';
  private _autoModFields: {
    c4rate: number;
    quirks: Quirks;
    flowMode: FlowMode;
    readEventType: ReadEventTy;
    periodType: PeriodTy;
  } | null = null;

  setModMode(mode: 'auto' | 'protracker' | 'noisetracker' | 'ft2'): void {
    this._modMode = mode;
    this.applyModMode();
  }

  private applyModMode(): void {
    const mod = this._module;
    if (!mod || mod.format !== 'mod') return;
    if (this._modMode === 'auto') {
      const a = this._autoModFields;
      if (a) {
        mod.c4rate = a.c4rate;
        mod.quirks = a.quirks;
        mod.flowMode = a.flowMode;
        mod.readEventType = a.readEventType;
        mod.periodType = a.periodType;
      }
      return;
    }
    switch (this._modMode) {
      case 'protracker':
        mod.c4rate = 8287;
        mod.quirks = Quirk.PROTRACK;
        mod.flowMode = FLOW_MODE_GENERIC;
        mod.readEventType = ReadEventType.MOD;
        mod.periodType = PeriodType.MODRNG;
        break;
      case 'noisetracker':
        mod.c4rate = 8287;
        mod.quirks = Quirk.NOBPM;
        mod.flowMode = FLOW_MODE_GENERIC;
        mod.readEventType = ReadEventType.MOD;
        mod.periodType = PeriodType.MODRNG;
        break;
      case 'ft2':
        mod.c4rate = 8363;
        mod.quirks = Quirk.FT2BUGS | Quirk.FINEFX | Quirk.ENVFADE;
        mod.flowMode = FLOW_MODE_GENERIC;
        mod.readEventType = ReadEventType.FT2;
        mod.periodType = PeriodType.AMIGA;
        break;
    }
  }

  // ------------------------------------------------------------------
  // loading
  // ------------------------------------------------------------------

  /**
   * Load via registered format plugins (load.c:233-332): probe → parse →
   * scan sequences. Parser fills ModuleData + RawSamples through LoadCtx;
   * the core normalizes samples into the store and rewrites mod.samples to
   * stored ids.
   */
  loadModule(bytes: Uint8Array, opts?: { sidecarNt?: Uint8Array; externalInstrument?: (name: string) => Uint8Array | null }): void {
    if (this._state === CoreState.PLAYING) this.stopPlayer();
    // xmp_load_module releases the previous module first (load.c:584-604):
    // its samples are freed. Our store keys samples by a running ID, so
    // without this a second load's voices resolve STALE samples from the
    // previous module (wrong pitch / wrong data — the demo file-switch
    // regression). Reset the ID counter too.
    this.samples.clear();
    // libxmp_decrunch (depacker.c): packed wrappers are unwrapped BEFORE
    // format probing (load.c:364). ICE1's only signature sits at the file
    // tail, so the check must precede every loader's test(). PP20 comes
    // first in C's depacker_list order (depacker.c depacker_list).
    let data = bytes;
    if (isPpPacked(data)) {
      const out = depackPp(data);
      if (out) data = out;
    }
    if (isIcePacked(data)) {
      data = depackIce(data);
    }
    const fmt = this.registries.formatFor(data);
    if (!fmt) {
      // Match unknown-format error semantics of libxmp_load_module.
      throw new ModplayError('unknown module format');
    }

    const loaderCtx: LoadCtx = {
      sampleRate: this._s.freq,
      outputRate: this._s.freq,
      addSample: (raw) => this.samples.add(raw),
      sidecarNt: opts?.sidecarNt,
      externalInstrument: opts?.externalInstrument,
    };

    const mod = fmt.load(data, loaderCtx);
    this.finalizeModule(mod, data);
  }

  /**
   * In-memory module entry point (studio/creator path): same finalize
   * sequence as loadModule — sequence scan, ordInfo, instrument keys —
   * but takes a caller-constructed ModuleData and registers its samples
   * through the store so voices resolve them by id.
   *
   * IMPORTANT: store ids are assigned in registration order, so the
   * caller MUST register samples in the same order as mod.samples
   * (instrument sub.sid values index mod.samples).
   */
  loadModuleData(mod: ModuleData): void {
    if (this._state === CoreState.PLAYING) this.stopPlayer();
    this.samples.clear();
    for (const raw of mod.samples) this.samples.add(raw);
    this.finalizeModule(mod);
  }

  /** Shared loadModule/loadModuleData tail: scan + sequence setup + keys. */
  private finalizeModule(mod: ModuleData, raw?: Uint8Array): void {
    // load.c:298-304 — libxmp_adjust_string over module title, instrument
    // and sample names: non-printables → ' ', then trailing spaces stripped.
    const adjust = (s: string): string => {
      let out = '';
      for (const ch of s) {
        const c = ch.codePointAt(0)!;
        out += c > 127 || (c < 0x20 && c !== 0) || c === 0x7f ? ' ' : ch;
      }
      return out.replace(/ +$/, '');
    };
    mod.title = adjust(mod.title);
    for (const ins of mod.instruments) ins.name = adjust(ins.name);
    // Loaders that bypass ctx.addSample (MED family: the samples array is
    // the hand-off) register through the store here so voices resolve
    // sub.sid by id. Loaders that already called addSample store their
    // array with matching ids in order — registering again would push the
    // id counter past every sid, so skip when the count already matches
    // what was registered (addSample leaves nextId == array length).
    if (this.samples.size === 0 && mod.samples.length > 0) {
      for (const raw of mod.samples) this.samples.add(raw);
    }
    for (const smp of mod.samples) {
      if (smp.name) smp.name = adjust(smp.name);
    }

    // module_quirks (load_helpers.c:407-421): set_md5sum (load.c:308) hashes
    // the DEPACKED file, the table can override p->flags and force a play
    // mode. Mirrors C only in loadModuleData paths where the raw file IS the
    // module (loadModuleData callers pass metadata-only ModuleData without a
    // file — the quirk table cannot apply there, matching C which needs one).
    let md5 = '';
    let quirkFlags = 0;
    let forceMode: number = XmpMode.AUTO;
    if (raw) {
      md5 = md5Hex(raw);
      for (const q of MODULE_QUIRKS) {
        if (q.md5 === md5) {
          quirkFlags |= q.flags;
          if (q.mode !== XmpMode.AUTO) forceMode = q.mode;
        }
      }
      if (md5 === '93f146aeb758c39d8b5fbc98bf237a43') {
        quirkFlags |= XmpFlag.FIXLOOP; // mod.souvenir of china
      }
    }
    // libxmp_set_player_mode (load_helpers.c:486-560) — a forced mode
    // OVERRIDES the loader's quirk/read-event/period/c4rate bundle.
    if (forceMode !== XmpMode.AUTO) {
      const apply = (
        c4rate: number,
        quirk: Quirks,
        flowMode: FlowMode,
        readEventType: ReadEventTy,
        periodType: PeriodTy,
      ): void => {
        mod.c4rate = c4rate;
        mod.quirks = quirk;
        mod.flowMode = flowMode;
        mod.readEventType = readEventType;
        mod.periodType = periodType;
      };
      switch (forceMode) {
        case XmpMode.MOD:
          apply(8287 /* C4_PAL_RATE */, 0, FLOW_MODE_GENERIC, ReadEventType.MOD, PeriodType.AMIGA);
          break;
        case XmpMode.NOISETRACKER:
          apply(8287, Quirk.NOBPM, FLOW_MODE_GENERIC, ReadEventType.MOD, PeriodType.MODRNG);
          break;
        case XmpMode.PROTRACKER:
          apply(8287, Quirk.PROTRACK, FLOW_MODE_GENERIC, ReadEventType.MOD, PeriodType.MODRNG);
          break;
      }
    }
    this._autoModFields = {
      c4rate: mod.c4rate,
      quirks: mod.quirks,
      flowMode: mod.flowMode,
      readEventType: mod.readEventType,
      periodType: mod.periodType,
    };
    if (this._modMode !== 'auto') this.applyModMode();
    // p->flags = p->player_flags (channel control flags) — VBLANK/FIXLOOP
    // bits ride on the player state for FX_SPEED/scan consumption.
    this._p.flags = quirkFlags;
    void md5;

    // libxmp_load_epilogue (load_helpers.c:396-410 + 283-300):
    // check_envelope + clamp_volume_envelope over every instrument.
    {
      const volbase = mod.volbase;
      for (const ins of mod.instruments) {
        for (const env of [ins.aei, ins.fei, ins.pei]) {
          // check_envelope (load_helpers.c:283-300).
          if (env.npt <= 0 || env.npt > 32 /* XMP_MAX_ENV_POINTS */) {
            env.flags &= ~EnvelopeFlags.ON;
          }
          if (env.lps >= env.npt || env.lpe >= env.npt) {
            env.flags &= ~EnvelopeFlags.LOOP;
          }
          if (env.sus >= env.npt || env.sue >= env.npt) {
            env.flags &= ~EnvelopeFlags.SUS;
          }
        }
        // C's xmp_envelope.data is a fixed 32-pair array (calloc-zeroed);
        // loaders memcpy only npt*4 bytes and points beyond npt stay zero.
        // Zero-fill our sparse x/y so dumps and playback see the same.
        for (const env of [ins.aei, ins.fei, ins.pei]) {
          while (env.x.length < 32) env.x.push(0);
          while (env.y.length < 32) env.y.push(0);
        }
        // clamp_volume_envelope (load_helpers.c:302-311): volume values
        // clamped to m->volbase — C int16 data pairs (x, y), y clamped.
        if (ins.aei.flags & EnvelopeFlags.ON) {
          for (let k = 0; k < ins.aei.npt; k++) {
            let y = ins.aei.y[k] ?? 0;
            // CLAMP(int16) — C stores int16: our x/y arrays hold the same.
            if (y !== ((y << 16) >> 16)) y = (y << 16) >> 16;
            if (y < 0) y = 0;
            else if (y > volbase) y = volbase;
            ins.aei.y[k] = y;
          }
        }
      }
    }

    // libxmp_load_epilogue parameter sanity (load_helpers.c:396-410):
    // CLAMPs on len/pat/ins/smp/chn, restart fixup, and the tempo/BPM
    // sanity (spd<=0||>255 → 6; bpm clamped to [XMP_MIN_BPM, 1000]).
    {
      mod.len = Math.max(0, Math.min(mod.len, 1024 /* XMP_MAX_MOD_LENGTH */));
      mod.pat = Math.max(0, Math.min(mod.pat, 257));
      mod.ins = Math.max(0, Math.min(mod.ins, 255));
      mod.chn = Math.max(0, Math.min(mod.chn, 64 /* XMP_MAX_CHANNELS */));
      if (mod.restart >= mod.len) mod.restart = 0;
      if (mod.speed <= 0 || mod.speed > 255) mod.speed = 6;
      mod.bpm = Math.max(20 /* XMP_MIN_BPM */, Math.min(1000, mod.bpm));
    }

    // Scan sequences (libxmp_scan_sequences): scan[chain] carries the
    // end point ord/row/num written by scan_module's end_module block.
    const sc = new Scanner();
    const res = sc.scan(mod);
    this.ordInfo = res.xxo_info;
    this._sequenceControl = res.sequence_control;
    mod.num_sequences = res.num_sequences;
    // Endless engines (SID) declare their real tune length in the loader —
    // the scanner only sees the stub pattern, so keep those durations.
    const endlessDurations = mod.endless ? mod.sequences.map((sq) => sq.duration) : [];
    mod.sequences = [];
    for (let i = 0; i < res.num_sequences; i++) {
      const epOrd = res.entry_points[i] ?? 0;
      mod.sequences.push({
        ord: i,
        entry_point: epOrd,
        duration:
          mod.endless && endlessDurations[i]
            ? endlessDurations[i]!
            : Math.max(0, Math.min(res.scan[i]?.time ?? 0, 2147483647)),
        time: res.scan[i]?.time ?? 0,
        speed: res.xxo_info[epOrd]?.speed ?? 0,
        bpm: res.xxo_info[epOrd]?.bpm ?? 0,
        gvl: res.xxo_info[epOrd]?.gvl ?? -1,
        start_row: res.xxo_info[epOrd]?.start_row ?? 0,
      });
    }
    const s0 = res.scan[0];
    this.scanEnd = { ord: s0?.ord ?? 0, row: s0?.row ?? 0, num: s0?.num ?? 0 };
    // Per-sequence scan endpoints (C's p->scan[seq]) — setPosition needs
    // the target sequence's ord/num to adjust end_point like set_position.
    this._scan = res.scan.map((s) => ({
      ord: s?.ord ?? 0,
      row: s?.row ?? 0,
      num: s?.num ?? 0,
    }));

    // Pin instrument identity keys to index+1 (C mixer_voice.ins).
    keyInstruments(mod.instruments);
    this._module = mod;
    this.applyAmigaFilterState(); // module load: p.filter per the allowlist
    this._state = CoreState.LOADED;
  }

  // ------------------------------------------------------------------
  // lifecycle
  // ------------------------------------------------------------------

  startPlayer(): void {
    if (this._state < CoreState.LOADED) {
      throw new StateError('no module loaded');
    }
    if (this._state > CoreState.LOADED) this.stopPlayer();
    const mod = this.module!;
    const p = this._p;

    this._timeFactorRelative = 1.0;
    p.master_vol = 100;
    p.gvol = this._module!.volbase;
    p.pos = p.ord = 0;
    p.frame = -1;
    p.row = 0;
    p.current_time = 0;
    p.loop_count = 0;
    p.sequence = 0;
    p.bad_sequence = 0;
    for (let i = 0; i < mod.chn + this.smixChannels; i++) {
      p.channel_mute[i] =
        i < mod.chn && (mod.channels[i]?.flg ?? 0) & 0x04 /* MUTE */
          ? true
          : false;
      p.channel_vol[i] = 100;
      p.inject_event[i] = { ...EMPTY_EVENT };
    }
    this.applyAmigaFilterState(); // reset: p.filter per the allowlist
    this.virt.setChannelMute(p.channel_mute);

    // Handle markers/invalid patterns at start (player.c:1996-2016). C no
    // longer zeroes mod->len here: it only flags bad_sequence so playback
    // ends until repositioned, while mod.len keeps the real order count.
    if (this.skipInvalidOrders() < 0) {
      p.ord = 0;
      p.row = 0;
      p.bad_sequence = 1;
      this._flow.end_point = 0;
      this._flow.num_rows = 0;
    } else {
      this._flow.num_rows = mod.patterns[mod.xxo[p.ord]!]?.rows ?? 0;
      this._flow.end_point = this.seqScan().num;
    }

    this.updateFromOrdInfo();

    this.virt.setSampleLookup((id) => this.samples.get(id));
    this.virt.setModuleRef(() => this._module);
    this.virt.setChannelStatesHook((chn, apply) => {
      const xc = this._xc[chn];
      if (xc === undefined) return false;
      apply(xc);
      return true;
    });
    // xmp_start_player: libxmp_virt_on(ctx, mod->chn + smix->chn)
    // (player.c:1997) — the reserved smix channels extend the virtual
    // layer so playNote()/stopNote() can address them. C's virt_on reads
    // the voice budget from s->numvoc (virtual.c:107) — pass it through.
    this.virt.on(
      mod.chn + this.smixChannels,
      (mod.quirks & Quirk.VIRTUAL) !== 0,
      this._s.numvoc,
    );
    // f->loop = calloc(virt_channels) (player.c:2004) — the player's flow
    // state owns per-channel pattern-loop slots; scan uses its own copy.
    this._flow.loop = Array.from({ length: this.virt.virtChannels }, () => ({
      start: 0,
      count: 0,
    }));
    resetFlow(this._flow);
    this.resetChannels();
    this.recomputeTicksize();

    this._state = CoreState.PLAYING;
  }

  stopPlayer(): void {
    if (this._state < CoreState.PLAYING) return;
    this._state = CoreState.LOADED;
    this.virt.off();
  }

  destroy(): void {
    this.stopPlayer();
    this._module = null;
    this._state = CoreState.UNLOADED;
    this.samples.clear();
  }

  // ------------------------------------------------------------------
  // tempo/speed/rate
  // ------------------------------------------------------------------

  setTempo(bpm: number): void {
    this._p.bpm = bpm;
    this.recomputeTicksize();
  }

  setSpeed(speed: number): void {
    this._p.speed = speed;
  }

  setSampleRate(hz: number): void {
    this._s.freq = hz;
    this.recomputeTicksize();
  }

  /** Stereo mixing / pan separation (xmp_set_player XMP_PLAYER_MIX,
   * control.c:446 → s->mix). 100 = full stereo field as panned; 0 =
   * mono downmix; values above 100 push the field wider. Consumed in
   * process_pan (player.c:1402): finalpan = (finalpan - 0x80) × mix / 100. */
  setPanSeparation(v: number): void {
    this._s.mix = Math.max(0, Math.min(v, 200));
  }

  getPanSeparation(): number {
    return this._s.mix;
  }

  /** Interpolation mode (xmp_set_player XMP_PLAYER_INTERP, control.c:452-456
   * → s->interp): 0 nearest, 1 linear, 2 spline. Clamped to the valid range;
   * takes effect on the next rendered frame (the softmixer reads s.interp
   * per renderFrame). */
  setInterpolation(v: number): void {
    this._s.interp = Math.max(0, Math.min(v, 2));
  }

  getInterpolation(): number {
    return this._s.interp;
  }

  /** Set the Amiga output-filter mode: 'off' (full bypass), 'a500' (fixed
   *  filter, LED off) or 'a500led' (LED low-pass on). Re-initializes
   *  p.filter per the strict Amiga allowlist when the value changes. */
  setAmigaFilter(mode: 'off' | 'a500' | 'a500led'): void {
    if (mode === this._amigaFilter) return;
    this._amigaFilter = mode;
    this.applyAmigaFilterState();
  }

  getAmigaFilter(): 'off' | 'a500' | 'a500led' {
    return this._amigaFilter;
  }

  /**
   * Strict Amiga filter wiring (module load/reset/setting change): p.filter
   * (the LED filter state, toggled at runtime by E00/E01) starts per the
   * user setting and is forced off outside the allowlist — non-Amiga
   * modules and 'off' never filter.
   */
  private applyAmigaFilterState(): void {
    const mod = this._module;
    this._p.filter = mod && mod.isAmigaMod === true && this._amigaFilter === 'a500led' ? 1 : 0;
  }

  /**
   * Softmixer voice budget (xmp_set_player XMP_PLAYER_VOICES, control.c:506-508
   * → s->numvoc). Caps the virtual-layer voice pool. C semantics
   * (virtual.c:107-118): the pool holds `numvoc` voices total; the NNA
   * overflow adds `numvoc` virtual channels for QUIRK_VIRTUAL modules.
   * Takes effect on the next startPlayer (virt_on), like C's virt_on.
   */
  setNumVoices(v: number): void {
    this._s.numvoc = Math.max(1, Math.min(v, MAXVOICES_LIMIT));
  }

  getNumVoices(): number {
    return this._s.numvoc;
  }

  setTempoFactor(f: number): void {
    this._timeFactorRelative = f;
    this.recomputeTicksize();
  }

  // ------------------------------------------------------------------
  // plugin accessors
  // ------------------------------------------------------------------

  setDsp(name: string): void {
    if (this._state === CoreState.PLAYING) {
      throw new StateError('cannot switch DSP while playing');
    }
    this.registries.dsp(name); // validate existence
    this.activeDspName = name;
  }

  dsp(name?: string): DspPlugin {
    return this.registries.dsp(name ?? this.activeDspName);
  }

  output(name: string): OutputPlugin { return this.registries.output(name); }
  format(name: string): FormatPlugin { return this.registries.format(name); }

  // ------------------------------------------------------------------
  // samples
  // ------------------------------------------------------------------

  swapSample(id: number, data: Float32Array, meta?: SampleMeta): void {
    this.samples.swap(id, data, meta);
  }

  getSample(id: number): SampleData {
    return this.samples.get(id);
  }

  /**
   * xmp_start_smix (smix.c:197-233): reserve `channels` extra channels
   * (appended after the song's mod.chn) for playNote()/stopNote().
   * Call after loadModule, before startPlayer — C requires state <= LOADED.
   */
  startSmix(channels = 4): void {
    if (channels < 1) throw new StateError('smix channels must be >= 1');
    // Idempotent: re-reserving the same count (the demo calls this on
    // every Play click) is a no-op. Changing the count mid-play would
    // desync the virtual layer, so that stays an error.
    if (this._state >= CoreState.PLAYING) {
      if (this.smixChannels === channels) return;
      throw new StateError('cannot change smix channels while playing');
    }
    this.smixChannels = channels;
  }

  /**
   * xmp_smix_play_instrument (smix.c:241-270): inject note+ins+vol into
   * reserved smix channel `chn` (0-based over the reserved pool). Re-triggering
   * the same channel retakes it. note 0 = middle C (60), C convention.
   */
  playNote(ins: number, note = 60, vol = 64, chn = -1): void {
    const mod = this._module;
    if (this._state !== CoreState.PLAYING || !mod) {
      throw new StateError('player not started');
    }
    if (this.smixChannels === 0 || ins < 0 || ins >= mod.ins) {
      throw new StateError('invalid smix note');
    }
    const c = chn >= 0 ? chn % this.smixChannels : this.smixNext++ % this.smixChannels;
    const e: Event = {
      note: note > 0 && note < 120 ? note + 1 : note,
      ins: ins + 1,
      vol: Math.min(64, Math.max(0, vol)) + 1,
      fxt: 0, fxp: 0, f2t: 0, f2p: 0,
    };
    this._p.inject_event[mod.chn + c] = e;
  }

  /** xmp_smix_stop... inject a key-off on the reserved channel. */
  stopNote(chn: number): void {
    const mod = this._module;
    if (this._state !== CoreState.PLAYING || !mod) {
      throw new StateError('player not started');
    }
    if (chn < 0 || chn >= this.smixChannels) {
      throw new StateError('invalid smix channel');
    }
    this._p.inject_event[mod.chn + chn] = {
      note: XMP_KEY_OFF, ins: 0, vol: 0, fxt: 0, fxp: 0, f2t: 0, f2p: 0,
    };
  }

  /** xmp_channel_mute (control.c:345): -1 query / 0 unmute / 1 mute. */
  setChannelMute(chn: number, mute: boolean): void {
    const p = this._p;
    if (chn < 0 || chn >= p.channel_mute.length) return;
    p.channel_mute[chn] = mute;
    this.virt.setChannelMute(p.channel_mute);
  }

  getChannelMute(chn: number): boolean {
    return this._p.channel_mute[chn] ?? false;
  }

  /** xmp_channel_vol (control.c:369): 0..100 per-channel volume. */
  setChannelVol(chn: number, vol: number): void {
    const p = this._p;
    if (chn < 0 || chn >= p.channel_vol.length) return;
    p.channel_vol[chn] = Math.max(0, Math.min(100, vol));
  }

  getChannelVol(chn: number): number {
    return this._p.channel_vol[chn] ?? 100;
  }


  // ------------------------------------------------------------------
  // rendering
  // ------------------------------------------------------------------

  /** Render exactly one tick into out (play_frame → softmixer). Returns
   * interleaved floats written, or -1 at end-of-module. ticksize is
   * recomputed EVERY tick (mixer.c:525 libxmp_mixer_prepare → :456
   * get_ticksize) so a tempo change on the current row applies to the
   * current tick's mix. */
  frame(out: Float32Array): number {
    if (this._state < CoreState.PLAYING) {
      throw new StateError('player not started');
    }
    const n = this.renderFrameToBuf();
    if (n < 0) return n;
    const copy = Math.min(n, out.length);
    out.set(this._frameBuf.subarray(0, copy), 0);
    return n;
  }

  /** Stage buffer for one rendered frame (see renderFrameToBuf). */
  private _frameBuf = new Float32Array(0);
  /** Consumed samples of the staged frame (xmp_play_buffer buffer_data). */
  private _bufConsumed = 0;
  /** Total samples of the staged frame. */
  private _bufSize = 0;

  /**
   * Render one tick into the staging buffer, returning its sample count
   * (interleaved), or a negative value at end-of-module. The staging
   * buffer is what xmp_play_buffer carries between calls as
   * p->buffer_data (player.c:2244-2250): a frame that does not fit the
   * caller's buffer is split and the remainder is copied on the next
   * call, not dropped.
   */
  private renderFrameToBuf(): number {
    const rc = this.playFrame();
    if (rc < 0) return rc;
    this.recomputeTicksize();
    const need = this.ticksize * 2;
    if (this._frameBuf.length < need) this._frameBuf = new Float32Array(need);
    this.mixTick(this._frameBuf);
    return need;
  }

  /**
   * xmp_play_buffer (player.c:2178-2260): render whole ticks until `size`
   * samples are filled, carrying a partially copied frame into the next
   * call exactly like C's p->buffer_data. `loop` > 0 stops replay once
   * loop_count reaches it; -1 signals end-of-replay with nothing written,
   * and the finishing call pads the tail with silence.
   */
  playBuffer(out: Float32Array, size: number, loop = 1): number {
    let filled = 0;
    while (filled < size) {
      if (this._bufConsumed === this._bufSize) {
        const ret = this.renderFrameToBuf();
        // C checks ret<0 || loop_count>=loop BEFORE copying the frame;
        // the crossing frame is discarded, and the NEXT call (filled==0)
        // returns -1 (player.c:2196-2206).
        if (ret < 0 || (loop > 0 && !this._module?.endless && this._p.loop_count >= loop)) {
          if (filled === 0) {
            this._bufConsumed = 0;
            this._bufSize = 0;
            return -1; // start of buffer → end of replay
          }
          out.fill(0, filled, size); // fill the rest of this buffer
          return 0;
        }
        this._bufConsumed = 0;
        this._bufSize = ret;
      }

      // Copy frame data to the caller's buffer (player.c:2252-2257).
      const copySize = Math.min(size - filled, this._bufSize - this._bufConsumed);
      out.set(
        this._frameBuf.subarray(this._bufConsumed, this._bufConsumed + copySize),
        filled,
      );
      this._bufConsumed += copySize;
      filled += copySize;
    }
    return filled;
  }

  // ------------------------------------------------------------------
  // internals — frame sequencing (all anchors in reference/libxmp/src/player.c)
  // ------------------------------------------------------------------

  /** xmp_play_frame body minus mixer call (player.c:2064-2171). */
  private playFrame(): number {
    const p = this._p;
    const f = this._flow;
    const mod = this._module!;
    if (mod.len <= 0) return -1;

    // check reposition
    if (p.ord !== p.pos || f.force_reposition) {
      const start = this._module!.sequences[p.sequence]?.entry_point ?? 0;
      const sc = this.seqScan();
      f.force_reposition = 0;

      if (p.pos === -2) return -1; /* that's all folks */

      if (p.pos === -1) {
        p.pos = start; /* restart sequence */
      }

      if (p.pos === start) {
        f.end_point = sc.num;
      }
      if (p.pos > sc.ord) {
        f.end_point = 0;
      }
      f.jump = -1;
      p.ord = p.pos - 1;
      if (p.ord < start) p.ord = start - 1;

      // Current sequence contains no valid orders; playback can't continue
      // (player.c:2130-2134).
      if (this.nextOrder(-1) < 0) return -1;
      this.updateFromOrdInfo();
      this.virt.reset();
      this.resetChannels();
    } else {
      // Sequences with no valid orders can't continue playing from here and
      // require manual repositioning to another sequence (player.c:2141-2145).
      if (p.bad_sequence) return -1;

      p.frame++;
      if (p.frame >= p.speed * (1 + f.delay)) {
        // If break during pattern delay, next row is skipped
        // (corruption.mod order 1D pattern 0D last line).
        if ((this.quirks & Quirk.PROTRACK) !== 0 && f.delay && f.pbreak) {
          if (this.nextRow() < 0) return -1;
          this.checkEndOfModule();
        }
        if (this.nextRow() < 0) return -1;
      }
    }

    // player.c clears the KEY_OFF channel flag each tick (player.c clears
    // xc->flags &= ~FLAG_KEY_OFF via the per-tick prologue), not the note
    // marker constant.
    for (let i = 0; i < mod.chn; i++) {
      this._xc[i]!.flags &= ~VolSlideFlag.KEY_OFF;
    }

    if (p.frame === 0) {
      this.checkEndOfModule();
      this.readRow(mod.xxo[p.ord] ?? 0, p.row);

      // ST2.6 speed memory (player.c:2179-2187): alternate rows take the
      // hi/lo byte of st26_speed.
      if (p.st26_speed !== 0) {
        if ((p.st26_speed & 0x10000) !== 0) {
          p.speed = (p.st26_speed & 0xff00) >> 8;
        } else {
          p.speed = p.st26_speed & 0xff;
        }
        p.st26_speed ^= 0x10000;
      }
    }

    this.injectEvent();

    /* play_frame (player.c:2165-2168): per-channel per-tick stage.
     * C runs libxmp_play_extras at the START of play_channel (player.c:1646,
     * before process_volume) — EffectPlugin.onTick gets the same ordering:
     * its volume writes survive into the mixer (processTick ends in
     * virt_setVol). */
    for (let i = 0; i < this.virt.virtChannels; i++) {
      for (const ep of this.registries.effectPlugins()) {
        ep.onTick?.(this, i);
      }
      processTick(this, i);
      for (const ep of this.registries.effectPlugins()) {
        ep.onTickPost?.(this, i);
      }
    }

    /* player.c:2170 — clear after the per-channel loop. */
    f.rowdelay_set &= ~RowDelay.FIRST_FRAME;

    /* player.c:2171 — current_time += libxmp_get_frame_time (player.c:1877):
     * scan_time_factor * rrate / bpm, 0 when bpm == 0. scan_time_factor is
     * m.time_factor after scan (scan.c:788). */
    if (p.bpm !== 0) {
      const mod2 = this._module!;
      p.current_time += (mod2.time_factor * mod2.rrate) / p.bpm;
    }

    return 0;
  }

  /** Current sequence's scan endpoint (C's p->scan[p->sequence]). */
  private seqScan(): { ord: number; row: number; num: number } {
    return this._scan[this._p.sequence] ?? this.scanEnd;
  }

  /**
   * skip_invalid_orders (player.c:1737-1760): advance p->ord past invalid
   * patterns (xxo >= pat) until a playable one, or fail at the order-list
   * end / an end marker.
   */
  private skipInvalidOrders(): number {
    const p = this._p;
    const mod = this._module!;
    if (p.ord < 0) p.ord = 0;
    for (;;) {
      if (
        p.ord >= mod.len ||
        ((this.quirks & Quirk.MARKER) !== 0 && mod.xxo[p.ord] === XMP_MARK_END)
      ) {
        return -1;
      }
      if ((mod.xxo[p.ord] ?? Infinity) < mod.pat) break;
      p.ord++;
    }
    return 0;
  }

  /** next_order (player.c:1762-1837). Returns -1 when the sequence has no
   *  reachable valid order (p->bad_sequence set). */
  private nextOrder(lastOrd: number): number {
    const p = this._p;
    const f = this._flow;
    const mod = this._module!;

    p.ord++;

    if (this.skipInvalidOrders() < 0) {
      /* Restart module */
      const ep = this._module!.sequences[p.sequence]?.entry_point ?? 0;
      if (
        mod.restart > mod.len ||
        (mod.xxo[mod.restart] ?? Infinity) >= mod.pat ||
        p.ord < ep
      ) {
        p.ord = ep;
      } else if (this.getSequence(mod.restart) === p.sequence) {
        p.ord = mod.restart;
      } else {
        p.ord = ep;
      }
      /* Nothing valid, even from the entry point? Fail. */
      if (this.skipInvalidOrders() < 0) {
        p.bad_sequence = 1;
        return -1;
      }
      p.gvol = this.ordInfo[p.ord]?.gvl ?? this._module!.gvol;

      /* Module restart should always reset the play time. */
      lastOrd = -1;
    }
    /* Playback now has a valid position. */
    p.bad_sequence = 0;

    /* Bxx+Dxx within same position, Archimedes line jump, etc. should not
     * reset time tracking. */
    if (lastOrd !== p.ord) p.current_time = this.ordInfo[p.ord]?.time ?? 0;

    const pat = mod.patterns[mod.xxo[p.ord]!];
    f.num_rows = pat?.rows ?? 0;
    if (f.jumpline >= f.num_rows) f.jumpline = 0;
    p.row = f.jumpline;
    f.jumpline = 0;
    p.pos = p.ord;
    p.frame = 0;

    if ((this._module!.flowMode & FlowFlag.LOOP_PATTERN_RESET) !== 0) {
      f.loop_start = -1;
      f.loop_count = 0;
      for (let i = 0; i < mod.chn; i++) {
        f.loop[i]!.start = 0;
        f.loop[i]!.count = 0;
      }
    }

    if ((this.quirks & Quirk.PERPAT) !== 0) {
      for (let chn = 0; chn < mod.chn; chn++) this._xc[chn]!.per_flags = 0;
    }
    return 0;
  }

  /** next_row (player.c:1839-1873). */
  private nextRow(): number {
    const p = this._p;
    const f = this._flow;
    const lastOrd = p.ord;

    p.frame = 0;
    f.delay = 0;
    f.loop_param = -1;

    if (f.pbreak) {
      f.pbreak = 0;
      f.loop_dest = -1;
      if (f.jump !== -1) {
        p.ord = f.jump - 1;
        f.jump = -1;
      }
      return this.nextOrder(lastOrd);
    } else {
      if (f.rowdelay === 0) {
        p.row++;
        f.rowdelay_set = 0;
      } else {
        f.rowdelay--;
      }
      if (f.loop_dest >= 0) {
        p.row = f.loop_dest;
        f.loop_dest = -1;
      }
      /* check end of pattern */
      if (p.row >= f.num_rows) {
        return this.nextOrder(lastOrd);
      }
    }
    return 0;
  }

  /** check_end_of_module (player.c:2047-2061). */
  private checkEndOfModule(): void {
    const p = this._p;
    const f = this._flow;
    const sc = this.seqScan();
    if (p.ord === sc.ord && p.row === sc.row) {
      if (f.end_point === 0) {
        p.loop_count++;
        f.end_point = sc.num;
      }
      f.end_point--;
    }
  }

  /** read_row (player.c:814-857). Dispatches to the format plugin's reader. */
  private readRow(patIdx: number, row: number): void {
    const f = this._flow;
    const mod = this._module!;
    const pat = mod.patterns[patIdx];
    const isFt2 = mod.readEventType === 1;

    for (let chn = 0; chn < mod.chn; chn++) {
      const xc = this._xc[chn]!;
      const track = pat?.tracks[chn];
      // (the inject_event loop in injectEvent() covers reserved smix channels)
      let event: Event;
      if (track && row < track.rows) {
        event = track.event[row] ?? EMPTY_EVENT;
      } else {
        event = EMPTY_EVENT;
      }

      if (isFt2) {
        // Reset Kxx even if delayed (ft2_kxx.xm); reset tremor FLAG likewise
        // (player.c:836-838: RESET(TREMOR) clears the bit in xc->flags that
        // SET(TREMOR) sets in fxTremor — NOT tremor.count; zeroing the count
        // would gate every post-note row's volume to 0 in tremorFt2).
        xc.keyoff = 0;
        RESET(xc, TREMOR_FLAG);
      }

      if (!this.checkDelay(event, chn)) {
        if (
          f.rowdelay_set === 0 ||
          ((f.rowdelay_set & RowDelay.FIRST_FRAME) !== 0 && f.rowdelay > 0)
        ) {
          // Format plugin event reader (read_event_MOD/FT2/ST3/IT).
          this.registries.format(mod.format).readEvent(this, chn, row);
          // Effect AND dsp plugin per-row hook (T8 contract: DspPlugin.onRow).
          // The paula DSP needs onRow to restart its sample accumulator on
          // new notes (its position lives outside the core voice state).
          for (const ep of this.registries.effectPlugins()) {
            ep.onRow?.(this, chn, event);
          }
          for (const dp of this.registries.dspPlugins()) {
            dp.onRow?.(this, chn, event);
          }
        }
      } else if (mod.readEventType === 3 /* IT */) {
        xc.flags = 0;
      }
    }
  }

  /** check_delay (player.c:744-812). Returns 1 when the event was delayed. */
  private checkDelay(e: Event, chn: number): number {
    const p = this._p;
    const xc = this._xc[chn]!;

    // Tempo affects delay and must be computed first.
    if ((e.fxt === FX.FX_SPEED && e.fxp < 0x20) || e.fxt === FX.FX_S3M_SPEED) {
      if (e.fxp) p.speed = e.fxp;
    }
    if ((e.f2t === FX.FX_SPEED && e.f2p < 0x20) || e.f2t === FX.FX_S3M_SPEED) {
      if (e.f2p) p.speed = e.f2p;
    }

    let delayed = false;
    if (e.fxt === FX.FX_EXTENDED && MSN(e.fxp) === FX.EX_DELAY && LSN(e.fxp) !== 0) {
      xc.delay = LSN(e.fxp) + 1;
      delayed = true;
    } else if (e.f2t === FX.FX_EXTENDED && MSN(e.f2p) === FX.EX_DELAY && LSN(e.f2p) !== 0) {
      xc.delay = LSN(e.f2p) + 1;
      delayed = true;
    }
    // MED retrigger (player.c:791-800): reset retrigger so it doesn't
    // continue during the delay; the hi-nibble is the delay count.
    if (!delayed) {
      if (e.fxt === FX.FX_MED_RETRIG && MSN(e.fxp)) {
        RESET(xc, RETRIG);
        xc.delay = MSN(e.fxp) + 1;
        delayed = true;
      } else if (e.f2t === FX.FX_MED_RETRIG && MSN(e.f2p)) {
        RESET(xc, RETRIG);
        xc.delay = MSN(e.f2p) + 1;
        delayed = true;
      }
    }
    if (!delayed) return 0;

    xc.delayed_event = { ...e };
    if (e.ins) xc.delayed_ins = e.ins;
    return 1;
  }

  /** inject_event (player.c:1715-1730). */
  private injectEvent(): void {
    const p = this._p;
    const mod = this._module!;
    // player.c:1720-1730 — the loop covers mod->chn + smix->chn so
    // playNote()/stopNote() injections on reserved channels are applied.
    for (let chn = 0; chn < mod.chn + this.smixChannels; chn++) {
      const e = p.inject_event[chn];
      if (e && (e.note !== 0 || e.ins !== 0 || e.vol !== 0 || e.fxt !== 0 || e.f2t !== 0)) {
        this.readSingleEvent(chn, e);
        p.inject_event[chn] = { ...EMPTY_EVENT };
      }
    }
  }

  /** Single-channel event application shared by inject_event + delayed events. */
  readSingleEvent(chn: number, ev: Event): void {
    // The format plugin owns read_event_*.
    const mod = this._module!;
    this.eventScratch[chn] = ev;
    this.registries.format(mod.format).readEvent(this, chn, 0);
    this.eventScratch[chn] = undefined;
  }

  /**
   * play_channel delay arm (player.c:1619-1623):
   * libxmp_read_event(ctx, &xc->delayed_event, chn) — the STORED delayed
   * event, when the EDx count expires. No FT2 keyoff/tremor reset here; that
   * happens only in read_row (player.c:838-844). The format plugin's
   * readEvent() pulls the event from readEventScratch(chn).
   */
  readEvent(chn: number): void {
    const xc = this._xc[chn]!;
    this.readSingleEvent(chn, xc.delayed_event);
  }

  /** Event source for format readers: the delayed/injected scratch event. */
  readEventScratch(chn: number): Event | undefined {
    return this.eventScratch[chn];
  }

  /** Event source for format readers: pattern track cell (read_row path). */
  readEventAt(patIdx: number, chn: number, row: number): Event {
    const mod = this._module!;
    const pat = mod.patterns[patIdx];
    const track = pat?.tracks[chn];
    if (track && row < track.rows) {
      return track.event[row] ?? EMPTY_EVENT;
    }
    return EMPTY_EVENT;
  }


  /** reset_channels (player.c:683-742). */
  private resetChannels(): void {
    const mod = this._module!;
    const xcAll: ChannelState[] = [];
    for (let i = 0; i < this.virt.virtChannels; i++) {
      xcAll.push(makeChannelState());
      const xc = xcAll[i]!;
      xc.ins = -1;
      xc.old_ins = 0;
      xc.key = -1;
      xc.volume = this._module!.volbase;
      // libxmp_new_channel_extras (extras.c:53-86, player.c:2038-2047) +
      // libxmp_reset_channel_extras (player.c:700-712).
      if (mod.extras?.kind === 'hmn') {
        xc.extras = { datapos: 0, volume: 0 };
      } else if (mod.extras?.kind === 'flt') {
        xc.extras = { volume: 0, sustain: 0, env_stage: 0 };
      } else if (mod.extras?.kind === 'med') {
        // libxmp_med_new_channel_extras (med_extras.c:476-485).
        xc.extras = {
          vp: 0, vv: 0, vs: 0, vc: 0, vw: 0,
          wp: 0, wv: 0, ws: 0, wc: 0, ww: 0,
          period: 0, arp: 0, aidx: 0, vwf: 0,
          vib_depth: 0, vib_speed: 0, vib_idx: 0, vib_wf: 0,
          volume: 0,
          hold_active: 0, hold_sustained: 0,
          hold_count: -1, decay_value: 0,
          env_wav: 0, env_idx: 0, flags: 0,
        };
      }
    }
    this._xc = xcAll;

    for (let i = 0; i < this.virt.numTracks; i++) {
      const xc = this._xc[i]!;
      xc.mastervol = mod.channels[i]?.vol ?? 0x40;
      xc.pan.val = mod.channels[i]?.pan ?? 0x80;
      xc.filter.cutoff = 0xff;

      const flg = mod.channels[i]?.flg ?? 0;
      if (flg & ChannelFlags.SPLIT) {
        xc.split = ((flg & 0x30) >> 4) + 1;
        for (let j = 0; j < i; j++) {
          if ((mod.channels[j]?.flg ?? 0) & ChannelFlags.SPLIT && this._xc[j]!.split === xc.split) {
            this._xc[j]!.pair = i;
            xc.pair = j;
          }
        }
      } else {
        xc.split = 0;
      }
      if (flg & ChannelFlags.SURROUND) xc.pan.surround = 1;
    }
  }

  /** update_from_ord_info (player.c:1886-1900). */
  private updateFromOrdInfo(): void {
    const p = this._p;
    const oi = this.ordInfo[p.ord];
    if (!oi) return;
    if (oi.speed) p.speed = oi.speed;
    p.bpm = oi.bpm;
    p.gvol = oi.gvl;
    p.current_time = oi.time;
  }

  /**
   * set_position (control.c:63-132): jump playback to order `ord`,
   * optionally to `row` within it (xmp_set_position + the flow jumpline
   * mechanism). Works while playing — the next frame() takes the
   * reposition path. Skips marker orders (xxo >= mod.pat) like C's
   * marker walk, resets flow state so no stale pattern jump fires, and
   * adjusts end_point for the new scan position.
   */
  setPosition(ord: number, row = 0, dir = 0): void {
    if (this._state < CoreState.PLAYING) return;
    const mod = this._module!;
    const p = this._p;
    const f = this._flow;
    if (ord < 0 || ord >= mod.len) return;

    const seq = dir === 0 ? this.getSequence(ord) : p.sequence;
    if (seq < 0 || seq >= mod.num_sequences) return;
    p.sequence = seq;

    const hasMarker = (mod.quirks & Quirk.MARKER) !== 0;
    let pos = ord;
    // Skip S3M/IT skip markers (control.c:79-86) in the walk direction.
    while (hasMarker && pos > 0 && pos < mod.len - 1 && mod.xxo[pos] === XMP_MARK_SKIP) {
      pos += dir < 0 ? -1 : 1;
    }
    if (pos >= mod.len) return;
    const pat = mod.xxo[pos]!;
    // End marker is not a valid target (control.c:90-92).
    if (hasMarker && pat === XMP_MARK_END) return;
    if (pat < mod.pat) {
      if (pos > this._scan[seq]!.ord) {
        f.end_point = 0;
      } else {
        f.num_rows = mod.patterns[pat]?.rows ?? 0;
        f.end_point = this._scan[seq]!.num;
        f.jumpline = 0;
      }
    }

    p.pos = pos === 0 ? -1 : pos;
    resetFlow(f);
    f.jumpline = Math.max(0, Math.min(row, (mod.patterns[mod.xxo[pos]!]?.rows ?? 1) - 1));
    f.force_reposition = 1;
    // Predict current_time now: the reposition lands on the next frame(),
    // but the UI reads timeMs every rAF — without this the seek bar snaps
    // back to the pre-seek position for a frame or two.
    p.current_time = this.ordInfo[pos]?.time ?? p.current_time;
    // Recompute ticksize: the target row may carry a different tempo.
    this.recomputeTicksize();
  }

  /** Master volume percent (xmp_set_player XMP_PLAYER_VOLUME):
   * 0 = silence, 100 = full. Consumed in process_volume (tick.ts:908). */
  setVolume(percent: number): void {
    this._p.master_vol = Math.max(0, Math.min(100, Math.round(percent)));
  }

  /**
   * seek_time (control.c:242-341): jump as close as possible to `ms`
   * milliseconds into the current sequence. First the coarse step — the
   * last order whose scan time ≤ target (skipping invalid patterns and
   * other sequences) is set as position with dir=1, which keeps the
   * sequence; jumpline comes from the order's scan start_row. Then the
   * fine step — play frames until current_time crosses the target
   * (bounded at 8192 frames), since only the scan knows per-row timing.
   * The played frames are discarded, exactly like C's xmp_seek_time_frame.
   */
  seekTime(ms: number): number {
    if (this._state < CoreState.PLAYING) return -1;
    const mod = this._module!;
    const p = this._p;

    // coarse: control.c:252-270
    let i = mod.len - 1;
    for (; i >= 0; i--) {
      const pat = mod.xxo[i]!;
      if (pat >= mod.pat) continue;
      if (this.getSequence(i) !== p.sequence) continue;
      const t = Math.max(0, Math.min(this.ordInfo[i]?.time ?? 0, 0x7fffffff));
      if (ms >= t) {
        // set_position(ctx, i, 1) — dir=1 keeps the sequence
        this.setPosition(i, 0, 1);
        break;
      }
    }
    if (i < 0) this.setPosition(0, 0); // xmp_set_position(opaque, 0)

    // fine: control.c:279-303 — recompute properties, then play through
    const pos = p.pos >= 0 ? p.pos : mod.sequences[p.sequence]?.entry_point ?? 0;
    const oinfo = this.ordInfo[pos];
    if (oinfo) {
      this._flow.jumpline = oinfo.start_row;
      this._flow.force_reposition = 1;
      p.current_time = oinfo.time;
      p.bpm = oinfo.bpm;
    }
    const maxTime = (mod.sequences[p.sequence]?.duration ?? 0) - 0.1;
    const t = Math.min(ms, maxTime);
    const scratch = new Float32Array(65536);
    for (let n = 0; n < 1 << 13; n++) {
      const prev = p.current_time;
      const frameTime = p.bpm !== 0 ? (mod.time_factor * mod.rrate) / p.bpm : 0;
      if (p.current_time + frameTime > t) break;
      if (this.frame(scratch) < 0 || p.current_time < prev) break;
    }
    return p.pos < 0 ? 0 : p.pos;
  }

  getVolume(): number {
    return this._p.master_vol;
  }

  /** get_sequence parity via stored control array. */
  getSequence(ord: number): number {
    const ctrl = this._sequenceControl;
    if (ctrl.length === 0) return 255;
    return ctrl[ord] ?? 255;
  }

  private _sequenceControl: number[] = [];

  /** Recompute ticksize per binding formula with relative factor. */
  private recomputeTicksize(): void {
    const m = this._module;
    const tf = (m?.time_factor ?? DEFAULT_TIME_FACTOR) * this._timeFactorRelative;
    const ts = getTicksize(this._s.freq, tf, m?.rrate ?? PAL_RATE, this._p.bpm);
    this._s.ticksize = ts > 0 ? ts : 1 << ANTICLICK_SHIFT;
  }

  /** Render one tick worth of audio via the active DSP (fixed ticksize return). */
  private mixTick(out: Float32Array): number {
    this.dsp().renderFrame(this as unknown as CoreIface, out, 1);
    // C xmp_play_buffer advances by fi.buffer_size = ticksize × chn × sample_size —
    // the FIXED per-tick byte count, not the caller's buffer length. Returning
    // out.length here made playBuffer believe one tick filled the whole buffer
    // (5× stretched output with an uninitialized tail).
    return this.ticksize * 2;
  }

  // Internal accessors used by DSP/effect plumbing.
  get internalP(): PlayState { return this._p; }
  get internalFlow(): FlowState { return this._flow; }

  /** Expose flow handlers for effects (T13 will dispatch Bxx/Dxx/E6x here). */
  applyPatternLoop(chn: number, row: number, fxp: number): void {
    processPatternLoop(this._module!, this._flow, chn, row, fxp);
  }
  applyPatternJump(fxp: number): void { processPatternJump(this._module!, this._flow, fxp); }
  applyPatternBreak(fxp: number): void { processPatternBreak(this._module!, this._flow, fxp); }
}
