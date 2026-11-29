# @modplayjs/core

## 0.3.0

### Minor Changes

- [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa) - - Standard MIDI File plugin — pristine 1:1 TinySoundFont port (direct push)

- [`1ca49a9`](https://github.com/modplayjs/modplayjs/commit/1ca49a98e9679b0e4180d88af856e2396c4fc1af) - - distinct high-contrast pattern cell colors, fix empty effect dimming, cache SpanStyles (direct push)
  - remove OTA updater & INTERNET permission, add Meta Platform SDK entitlement check (direct push)
  - log raw Request onError payload directly in XrActivity (direct push)
  - boost reverb send/gain so Room Reverb is audible and respect manual ring radius in Follow modes (direct push)
  - add Volume Ramping (off/normal/sensitive) and MOD Playback Mode (auto/pt1/nt/ft2) (direct push)
  - add 0/30/60/Manual preset switch for Source Width with granular stepper (direct push)
  - add helper hint text for Source Width presets (direct push)
  - fix PatternPanel pattern/order double-indirection, column-tinted dots, stripDots isolation, bump to 0.5.1 (direct push)
  - index mod.patterns directly in patternObject to fix IT/MOD pattern sync (direct push)
  - show order:pattern (XX:YY) in PatternPanel header (direct push)
  - fixed center playhead bar with scrolling pattern and always-resizable PatternPanel (direct push)
  - add missing fillMaxSize import in PatternPanel (direct push)
  - run Platform SDK entitlement check in onSceneReady and skip finish() in debug builds (direct push)
  - handle locale config change in-place to avoid HSR restart crash (direct push)
  - count only recents present in current library tracks (direct push)
  - preserve recent order and snapshot playlist when playing from Recent (direct push)
  - add mute/solo hint left of channel strip in Now Playing (direct push)
  - keep channel labels bound to grabbed markers and reset markers on layout reset (direct push)

- [`88537b9`](https://github.com/modplayjs/modplayjs/commit/88537b90117addb526b1a3b1911f72f59e73dfc6) - - strict Amiga allowlist for LED/Paula low-pass filtering (direct push)

### Patch Changes

- [`f59898f`](https://github.com/modplayjs/modplayjs/commit/f59898fa3aa1249e14d9ad33ce83548ffcf3db12) - - cache the context view; shrink the release APK; lazy SID lengths (direct push)

## 0.2.3

### Patch Changes

- [`d451516`](https://github.com/modplayjs/modplayjs/commit/d45151611ed82f9a4e5558fdddab9e842c2fb52f) - XR shell rewrite and audio fixes.
  
  - Panels are created and destroyed with their visibility (at most five live),
    and their Compose views are disposed with them. Hidden panels used to keep a
    virtual display and a compositor layer each.
  - Channel labels are `Text3D` meshes instead of 32 Compose panels. Marker mode
    no longer opens 40 compositor layers, which was the slideshow.
  - One layout table (`SpatialLayout`): 360 starts channel 1 at front-left, the
    Amiga layouts use the ±45/±135 quad, and the engine reports raw pans only.
  - Panels live in a head-captured stage frame. Walking, turning, a track change
    or a room load no longer moves them; a mode switch, recenter, reset or a
    sustained body-posture change rebases the whole arrangement rigidly. Free
    poses are stored relative to the stage, so they come along instead of being
    wiped.
  - Ring follow is a three-way mode: world, the experimental live "sticky"
    position follow (world yaw kept), and the old head-locked follow.
  - New `spatial3d` layout: a 32-point bus dome (10/35/60 deg tiers) with a 3D
    kernel panner in the native mixer, and channels spiralling from 8 to 68 deg
    elevation on a golden angle, with the module pan offsetting the azimuth. The
    engine bus directions are sent to the panner, so markers and sound share one
    point.
  - Snapshot parsing and settings persistence moved off the V8/audio thread.
  - SID chip model and video standard now reach the tune init (they only
    restarted the tune before). Voices is capped at 64, which is what the engine
    accepts. Stereo Paula layouts only hard-pan for LRLR/LRRL.

## 0.2.2

### Patch Changes

- [`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea) - - Merge pull request [#27](https://github.com/modplayjs/modplayjs/issues/27) from modplayjs/changeset-release/main (direct push)

- [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032) - - libxmp 4.7.4 + bit-exact render pipeline (direct push)

- [`d0d9988`](https://github.com/modplayjs/modplayjs/commit/d0d99882616c574cf0d0c822e7862aa17f748401) - - bit-exact 48 kHz render against libxmp for the full test corpus (direct push)

- [`e6a1f03`](https://github.com/modplayjs/modplayjs/commit/e6a1f03006e5f38a66275c223f43013c5845022a) - - rebuild spatial placement once audio has ticked, and on a timer (direct push)

- [`bec6175`](https://github.com/modplayjs/modplayjs/commit/bec6175ff939601e871a1898980776908c0332b7) - Sync player and loader behaviour with libxmp 4.7.4 and make the render
  pipeline bit-exact against the C reference.
  
  Loader/player:
  - `bad_sequence` sequencing (skip_invalid_orders, next_order/next_row return
    status, per-sequence scan endpoints, no `mod.len` zeroing, warn-only empty
    first sequence) — libxmp 4.7.3.
  - MOD order table keeps all 128 order bytes like `mod->xxo`.
  - IT accepts instruments without samples (`mod->smp = 0`).
  - Invert-loop guards for bad loop parameters.
  - Protracker sample-change bounds check in `queuePatch`.
  - Startrekker AM sample stream offset uses the header length.
  - MED: signed offset reads, expdata sanity, MAX_SAMPLES rejection, no
    placeholder sample for missing external instruments.
  
  Mixer/output:
  - Sample guard bytes replicate `libxmp_load_sample` (last frame repeated at
    the end, first frame at the start) instead of zeros.
  - Anticlick discharge starts at the advanced buffer position.
  - `resonance_table` copied from filter.c; `filter_setup` follows C's
    float/double evaluation; filter accumulator and anticlick product use
    exact 64-bit decomposition.
  - WAV encoder writes `round(sample * 32768)`.
  
  Verified: `SnD - Ashampoo Antispyware 1.61 crk.mod` renders byte-identically
  to libxmp for the full 250 s, also per channel; the mixer-state golden suite
  (110) and IT/XM loader parity (146) stay green.

- [`14d86ba`](https://github.com/modplayjs/modplayjs/commit/14d86ba1e2457cc193700379d0881a695d4c1e47) - Six player fixes that make the 48 kHz render bit-identical to libxmp for the
  whole `testfiles/` + `testfiles2/KEYGENMUSiC MusicPack/BetaMaster` corpus:
  
  - **Anticlick arming** (`core/src/virtual.ts`). `mixer_setvol` arms the
    anticlick on every `vol == 0` write (mixer.c:946-950) — there is no
    previous-volume guard — and `libxmp_virt_resetvoice` calls it before wiping
    the voice (virtual.c:88-90), so a note cut still discharges its last mixed
    level. Ours skipped both paths.
  - **`voicePos` anticlick** (`core/src/virtual.ts`). `libxmp_mixer_voicepos`
    ends with `if (ac) anticlick(vi)` (mixer.c:834-836); `libxmp_virt_voicepos`
    always passes `ac = 1` (virtual.c:599). The port only zeroed the ramp
    accumulator.
  - **Linear pitch-bend truncation** (`core/src/effects/helpers.ts`).
    `libxmp_period_to_bend` returns `int` (period.c:223) and its LINEAR branch
    has no `libxmp_round` — the conversion truncates toward zero.
  - **Default MIDI macro** (`core/src/effects/tick.ts`). `update_midi_macro` is
    called for every channel regardless of `module->midi`; without a MIDI config
    it still applies the default macro (fixed → resonance, parameterized 0 →
    cutoff, player.c:532-541).
  - **Mono-sample filter** (`dsp-softmixer`). `FILTER_MONO` filters only the
    left value and `MIX_STEREO` then duplicates it; the port duplicated the
    *pre-filter* sample into the right channel.
  - **`playBuffer` frame carry** (`core/src/core.ts`). `xmp_play_buffer` keeps
    a partially copied frame in `p->buffer_data` and resumes it on the next
    call (player.c:2244-2257); the port dropped the remainder, so every buffer
    boundary shifted the stream.
  
  The parity harness builds the C oracle with `-ffp-contract=off`
  (`tools/build-ref-libxmp.sh`) so the reference is not fused into FMAs on
  targets that have them.

## 0.2.0

### Minor Changes

- [`ff0c4c7`](https://github.com/modplayjs/modplayjs/commit/ff0c4c74607974f23272cedc490de0eac7097713) - Add MED/OctaMED (.med) format family: MMD0/MMD1/MMDC (MED 2.10 / OctaMED),
  MMD2/MMD3 (OctaMED Soundstudio), and MED2/MED3/MED4 song formats, ported
  from libxmp mmd_common.c, mmd1_load.c, mmd3_load.c, med2/3/4_load.c.
  
  Core gains MED runtime support: READ_EVENT_MED event reader (read_event_med),
  MED synth wavetable instruments + hold/decay (med_extras.c), FX_VIBRATO2 /
  FX_MED_RETRIG / FX_MED_HOLD effects, MED retrigger-delay handling in
  check_delay, and the MED row_limit (3200) in the scanner. LoadCtx gains an
  externalInstrument resolver for song formats that reference sample files
  (med_load_external_instrument).

### Patch Changes

- [`5448276`](https://github.com/modplayjs/modplayjs/commit/5448276055a8871b065370df8f9bc8dc5f3039af) - dead config knobs wired, IT volcol slide memory, scan uint8 wrap; docs refreshed (direct push)

- [`c27226e`](https://github.com/modplayjs/modplayjs/commit/c27226e97c50323ac9e7a2c4a30f6b67d654fd14) - Add MED/OctaMED format family (fmt-med) + MED runtime in core (direct push)

- [`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d) - - keygen-pack parity fixes (XM/IT/MOD), coverage-scan harness (direct push)
  - fmt-st: Ultimate Soundtracker loader (libxmp st_load.c port); S3M EOF-seek clamp (direct push)
  - fmt-mo3: MO3 container loader (OpenMPT Load_mo3.cpp port) + minimp3 L3 port (direct push)
  - fmt-fc: Future Composer 1.0-1.4 loader (OpenMPT Load_fc.cpp + InstrumentSynth port) (direct push)
  - stream-audio: WAV IMA ADPCM + module-magic sniffing (direct push)
  - fmt-fc: synth state reconstruct on first tick only (chn.triggerNote parity); coverage report: known-gaps section (direct push)
  - cover all commits since the last changeset run (direct push)
  - dispatch rerun re-covers the last push window (direct push)

- [`6ca165d`](https://github.com/modplayjs/modplayjs/commit/6ca165d46bf1e46ca8c907728844da40c65a0198) - - fmt-fc: exact FC pitch block, raw-note playback, queued sample swap (direct push)

- [`c63a020`](https://github.com/modplayjs/modplayjs/commit/c63a02084c9d52e0ed4207d63df04f1487a51540) - - deep-parity fixes across the 4 base formats (full-pack sweep) (direct push)

- [`e1c17b8`](https://github.com/modplayjs/modplayjs/commit/e1c17b8a8df1e6ed4f8e6717bf8a6a1b0b031830) - - fmt-sid: C64 SID (PSID/RSID) via pristine cRSID 1.58 port — sample-exact vs oracle (direct push)

- [`b3742a1`](https://github.com/modplayjs/modplayjs/commit/b3742a11e8255cf8b70aea0dad84226c98c4a9f1) - - core/fmt-sid: endless modules — SID playback no longer stops after one stub pass (direct push)

- [`4793c7e`](https://github.com/modplayjs/modplayjs/commit/4793c7e7eb46ef6201dd993874bb32fbe2236d23) - - fmt-sid: HVSC Songlengths.md5 runtime lookup — real tune duration (direct push)

- [`b56f125`](https://github.com/modplayjs/modplayjs/commit/b56f1255bdfa2865e611f95e55c0cd80b513e78e) - - core/demo: seekTime — xmp_seek_time port; fixes tracker seeks landing at the wrong song position (direct push)

- [`d095157`](https://github.com/modplayjs/modplayjs/commit/d095157010e6a7eb8b217f9079d00d3dabfdc13a) - - dsp-softmixer: exact libxmp integer mixing domain + A500 Paula BLEP mode, L/R layouts; deprecate dsp-paula (direct push)

- [`d6399d2`](https://github.com/modplayjs/modplayjs/commit/d6399d2511108f10ab8d97f8cf99386f275bd10e) - - restore setVol vol→0 anticlick arm (C mixer_setvol parity) (direct push)

- [`62f1b15`](https://github.com/modplayjs/modplayjs/commit/62f1b15755e137eb110a598f8dfad1a0156389f8) - - setLfoNotzero sets depth/rate independently; add genmixervol C dump tool (direct push)

## 0.2.0

### Minor Changes

- [#23](https://github.com/modplayjs/modplayjs/pull/23) [`d72eb75`](https://github.com/modplayjs/modplayjs/commit/d72eb75b50d59cd771d062d34235c4a4feb49c44) Thanks [@Bitti09](https://github.com/Bitti09)! - switch entirely to GitHub Packages (drop npmjs.com) (PR [#23](https://github.com/modplayjs/modplayjs/issues/23), by @Bitti09)

## 0.1.0

### Minor Changes

- [#14](https://github.com/modplayjs/modplayjs/pull/14) [`aa07c7a`](https://github.com/modplayjs/modplayjs/commit/aa07c7ac534e9309f2861a0d9d54962ff5f7fc1d) Thanks [@Bitti09](https://github.com/Bitti09)! - depacked-MOD parse core (pw_load port) + format roadmap (PR [#14](https://github.com/modplayjs/modplayjs/issues/14), by @Bitti09)

- [#15](https://github.com/modplayjs/modplayjs/pull/15) [`8d015f2`](https://github.com/modplayjs/modplayjs/commit/8d015f272b5fbaeb5679a448535095c58c3eee0a) Thanks [@Bitti09](https://github.com/Bitti09)! - Wave 1 — seven MOD-family format plugins (MTM/STM/669/SFX/DIGI/Asylum/Ice) (PR [#15](https://github.com/modplayjs/modplayjs/issues/15), by @Bitti09)

## 0.0.1

### Patch Changes

- Initial release. Core player engine: module loading (MOD/S3M/XM/IT), sequencer with libxmp-parity scan and flow control, virtual channel management, sample store, and the effect-processing core ported from libxmp.
