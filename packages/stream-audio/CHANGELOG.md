# @modplayjs/stream-audio

## 0.3.0

### Minor Changes

- [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa) - - Standard MIDI File plugin — pristine 1:1 TinySoundFont port (direct push)

### Patch Changes

- [`1ed7086`](https://github.com/modplayjs/modplayjs/commit/1ed70868050181facc1d54e135547715bb58fc18) - - billboard channel labels, correct streamed seeks, throttle library scan (direct push)

- [`cf084d4`](https://github.com/modplayjs/modplayjs/commit/cf084d4b33606a6e755787e783ba5dd0eff6e4b4) - - resample while pulling, and cap what one decode may hold (direct push)
- Updated dependencies [[`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa), [`fd1cf6a`](https://github.com/modplayjs/modplayjs/commit/fd1cf6aa3b8ebd953a1fbbc36d057c908378eeea), [`ec81c2b`](https://github.com/modplayjs/modplayjs/commit/ec81c2bd538b73884527d03b4934907e921c3e66)]:
  - @modplayjs/fmt-mo3@0.3.0
  - @modplayjs/stb-vorbis@0.3.0

## 0.2.2

### Patch Changes

- [`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea) - - Merge pull request [#27](https://github.com/modplayjs/modplayjs/issues/27) from modplayjs/changeset-release/main (direct push)

- [`14d92f6`](https://github.com/modplayjs/modplayjs/commit/14d92f62d065ec21eac693e6b7f78c4840c78f48) - - report real lengths for WAV/MP3/OGG/SID so the seekbar has a scale (direct push)
- Updated dependencies [[`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea), [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032), [`bec6175`](https://github.com/modplayjs/modplayjs/commit/bec6175ff939601e871a1898980776908c0332b7)]:
  - @modplayjs/fmt-mo3@0.2.2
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

- [`9d03cb7`](https://github.com/modplayjs/modplayjs/commit/9d03cb7aad98b3a23d62a9584bab670897a2dcf3) - - build without prebuilt package dists (direct push)

- [`9bf0bd2`](https://github.com/modplayjs/modplayjs/commit/9bf0bd22a83d119c0b34190bf6819184c142ab18) - - package READMEs for all 15 undocumented packages + demo sidDsp fix (direct push)

- [`97fca01`](https://github.com/modplayjs/modplayjs/commit/97fca01d8dc12c6b5a02350265763e3f995e9c2a) - - seek support for streamed audio (WAV/MP3/OGG) (direct push)
- Updated dependencies [[`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d), [`9d03cb7`](https://github.com/modplayjs/modplayjs/commit/9d03cb7aad98b3a23d62a9584bab670897a2dcf3), [`52bd665`](https://github.com/modplayjs/modplayjs/commit/52bd665ce637dba824af782b71b835f8e8e539c0), [`b0ee8ec`](https://github.com/modplayjs/modplayjs/commit/b0ee8eccb21e85a2c19315fd312d8afa5684ed4e), [`9bf0bd2`](https://github.com/modplayjs/modplayjs/commit/9bf0bd22a83d119c0b34190bf6819184c142ab18), [`9a1a4b3`](https://github.com/modplayjs/modplayjs/commit/9a1a4b3e43acc610d5edf5f5c7f8eaf75772d553)]:
  - @modplayjs/fmt-mo3@0.1.1
  - @modplayjs/stb-vorbis@0.1.1
