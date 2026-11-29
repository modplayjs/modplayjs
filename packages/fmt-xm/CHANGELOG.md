# @modplayjs/fmt-xm

## 0.3.0

### Minor Changes

- [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa) - - Standard MIDI File plugin — pristine 1:1 TinySoundFont port (direct push)

### Patch Changes

- [`fd1cf6a`](https://github.com/modplayjs/modplayjs/commit/fd1cf6aa3b8ebd953a1fbbc36d057c908378eeea) - - fix loader spec bugs in sid, mid, 669, and mo3 (direct push)
  - fix spec compliance in mod, xm, s3m, and it writers (direct push)

- [`ec81c2b`](https://github.com/modplayjs/modplayjs/commit/ec81c2bd538b73884527d03b4934907e921c3e66) - - fix second-pass spec bugs in loaders and writers (direct push)
  - Merge branch 'main' of https://github.com/modplayjs/modplayjs (direct push)
  - optimize spatial DSP, NEON, lock-free room updates, and JNI safety (direct push)
  - optimize ECS input/MRUK, manifest hand-tracking, and live label billboarding (direct push)
  - fix playhead race, fitRadius allocs, library counts, and canvas visualizer (direct push)
- Updated dependencies [[`f59898f`](https://github.com/modplayjs/modplayjs/commit/f59898fa3aa1249e14d9ad33ce83548ffcf3db12), [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa), [`fd1cf6a`](https://github.com/modplayjs/modplayjs/commit/fd1cf6aa3b8ebd953a1fbbc36d057c908378eeea), [`ec81c2b`](https://github.com/modplayjs/modplayjs/commit/ec81c2bd538b73884527d03b4934907e921c3e66), [`1ca49a9`](https://github.com/modplayjs/modplayjs/commit/1ca49a98e9679b0e4180d88af856e2396c4fc1af), [`88537b9`](https://github.com/modplayjs/modplayjs/commit/88537b90117addb526b1a3b1911f72f59e73dfc6)]:
  - @modplayjs/core@0.3.0
  - @modplayjs/fmt-it@0.3.0
  - @modplayjs/stb-vorbis@0.3.0

## 0.2.2

### Patch Changes

- [`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea) - - Merge pull request [#27](https://github.com/modplayjs/modplayjs/issues/27) from modplayjs/changeset-release/main (direct push)

- [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032) - - libxmp 4.7.4 + bit-exact render pipeline (direct push)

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
- Updated dependencies [[`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea), [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032), [`d0d9988`](https://github.com/modplayjs/modplayjs/commit/d0d99882616c574cf0d0c822e7862aa17f748401), [`e6a1f03`](https://github.com/modplayjs/modplayjs/commit/e6a1f03006e5f38a66275c223f43013c5845022a), [`bec6175`](https://github.com/modplayjs/modplayjs/commit/bec6175ff939601e871a1898980776908c0332b7), [`14d86ba`](https://github.com/modplayjs/modplayjs/commit/14d86ba1e2457cc193700379d0881a695d4c1e47)]:
  - @modplayjs/core@0.2.2
  - @modplayjs/fmt-it@0.2.2
  - @modplayjs/stb-vorbis@0.2.2

## 0.1.1

### Patch Changes

- [`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d) - - keygen-pack parity fixes (XM/IT/MOD), coverage-scan harness (direct push)
  - fmt-st: Ultimate Soundtracker loader (libxmp st_load.c port); S3M EOF-seek clamp (direct push)
  - fmt-mo3: MO3 container loader (OpenMPT Load_mo3.cpp port) + minimp3 L3 port (direct push)
  - fmt-fc: Future Composer 1.0-1.4 loader (OpenMPT Load_fc.cpp + InstrumentSynth port) (direct push)
  - stream-audio: WAV IMA ADPCM + module-magic sniffing (direct push)
  - fmt-fc: synth state reconstruct on first tick only (chn.triggerNote parity); coverage report: known-gaps section (direct push)
  - cover all commits since the last changeset run (direct push)
  - dispatch rerun re-covers the last push window (direct push)

- [`c63a020`](https://github.com/modplayjs/modplayjs/commit/c63a02084c9d52e0ed4207d63df04f1487a51540) - - deep-parity fixes across the 4 base formats (full-pack sweep) (direct push)

- [`675129c`](https://github.com/modplayjs/modplayjs/commit/675129c48a5c5e31f42d03377dd0ec0fcfd2c247) - - fmt-xm: ogg path via the @modplayjs/stb-vorbis port + C-exact EOF truncation (direct push)

- [`f68aff9`](https://github.com/modplayjs/modplayjs/commit/f68aff960fb0d5f1ea203093197aa36ea3e0992a) - - update the toolchain to the latest (ts7, vite 8, turbo 2.11) (direct push)
- Updated dependencies [[`5448276`](https://github.com/modplayjs/modplayjs/commit/5448276055a8871b065370df8f9bc8dc5f3039af), [`c27226e`](https://github.com/modplayjs/modplayjs/commit/c27226e97c50323ac9e7a2c4a30f6b67d654fd14), [`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d), [`6ca165d`](https://github.com/modplayjs/modplayjs/commit/6ca165d46bf1e46ca8c907728844da40c65a0198), [`52bd665`](https://github.com/modplayjs/modplayjs/commit/52bd665ce637dba824af782b71b835f8e8e539c0), [`c63a020`](https://github.com/modplayjs/modplayjs/commit/c63a02084c9d52e0ed4207d63df04f1487a51540), [`e1c17b8`](https://github.com/modplayjs/modplayjs/commit/e1c17b8a8df1e6ed4f8e6717bf8a6a1b0b031830), [`9bf0bd2`](https://github.com/modplayjs/modplayjs/commit/9bf0bd22a83d119c0b34190bf6819184c142ab18), [`b3742a1`](https://github.com/modplayjs/modplayjs/commit/b3742a11e8255cf8b70aea0dad84226c98c4a9f1), [`4793c7e`](https://github.com/modplayjs/modplayjs/commit/4793c7e7eb46ef6201dd993874bb32fbe2236d23), [`b56f125`](https://github.com/modplayjs/modplayjs/commit/b56f1255bdfa2865e611f95e55c0cd80b513e78e), [`d095157`](https://github.com/modplayjs/modplayjs/commit/d095157010e6a7eb8b217f9079d00d3dabfdc13a), [`d6399d2`](https://github.com/modplayjs/modplayjs/commit/d6399d2511108f10ab8d97f8cf99386f275bd10e), [`62f1b15`](https://github.com/modplayjs/modplayjs/commit/62f1b15755e137eb110a598f8dfad1a0156389f8), [`f68aff9`](https://github.com/modplayjs/modplayjs/commit/f68aff960fb0d5f1ea203093197aa36ea3e0992a), [`ff0c4c7`](https://github.com/modplayjs/modplayjs/commit/ff0c4c74607974f23272cedc490de0eac7097713)]:
  - @modplayjs/core@0.2.0
  - @modplayjs/fmt-it@0.1.1
  - @modplayjs/stb-vorbis@0.1.1

## 0.1.0

### Minor Changes

- [#23](https://github.com/modplayjs/modplayjs/pull/23) [`d72eb75`](https://github.com/modplayjs/modplayjs/commit/d72eb75b50d59cd771d062d34235c4a4feb49c44) Thanks [@Bitti09](https://github.com/Bitti09)! - switch entirely to GitHub Packages (drop npmjs.com) (PR [#23](https://github.com/modplayjs/modplayjs/issues/23), by @Bitti09)

### Patch Changes

- Updated dependencies [[`d72eb75`](https://github.com/modplayjs/modplayjs/commit/d72eb75b50d59cd771d062d34235c4a4feb49c44)]:
  - @modplayjs/core@0.2.0
  - @modplayjs/fmt-it@0.1.0

## 0.0.4

### Patch Changes

- Updated dependencies [[`aa07c7a`](https://github.com/modplayjs/modplayjs/commit/aa07c7ac534e9309f2861a0d9d54962ff5f7fc1d), [`8d015f2`](https://github.com/modplayjs/modplayjs/commit/8d015f272b5fbaeb5679a448535095c58c3eee0a)]:
  - @modplayjs/core@0.1.0
  - @modplayjs/fmt-it@0.0.4

## 0.0.1

### Patch Changes

- Initial release. FastTracker II Extended Module plugin: XM loader with sample compression, Instrument-swap and FT2 quirk support.
