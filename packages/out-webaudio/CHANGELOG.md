# @modplayjs/out-webaudio

## 0.4.0

### Minor Changes

- [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa) - - Standard MIDI File plugin — pristine 1:1 TinySoundFont port (direct push)

### Patch Changes

- Updated dependencies [[`f59898f`](https://github.com/modplayjs/modplayjs/commit/f59898fa3aa1249e14d9ad33ce83548ffcf3db12), [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa), [`1ca49a9`](https://github.com/modplayjs/modplayjs/commit/1ca49a98e9679b0e4180d88af856e2396c4fc1af), [`88537b9`](https://github.com/modplayjs/modplayjs/commit/88537b90117addb526b1a3b1911f72f59e73dfc6)]:
  - @modplayjs/core@0.3.0

## 0.3.0

### Minor Changes

- [`e88c086`](https://github.com/modplayjs/modplayjs/commit/e88c08671c34db61a76b611e1b5c2f49cb5e24dd) - Add `@modplayjs/playhead`, a playback clock for UIs, and fix the pattern
  view running ahead of the audio.
  
  The renderer pulls `playBuffer` ahead of the speaker — `out-webaudio` keeps
  its SAB ring at a ~0.7 s high-water mark — so a view that reads
  `core.playState` showed a row that had not been heard yet (about four rows
  early on a 10-speed MOD). `Playhead` records (rendered frames, position)
  marks on every pull and answers a lookup at the frame the sink has actually
  consumed, resolving rows inside a multi-row pull from the core's tick model.
  `out-webaudio` now exposes `consumedFrames` / `deviceLatencyFrames` /
  `audibleFrames` and an `onRender` tap, and freezes the copy-mode estimate
  across pause.
  
  Verified with `tools/playhead-sync.mjs` (renders a module twice: exact
  per-tick ground truth vs. the playhead at 0–680 ms of pipeline depth —
  100% row-exact at every depth, where the previous reading was 4 rows early).

### Patch Changes

- [`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea) - - Merge pull request [#27](https://github.com/modplayjs/modplayjs/issues/27) from modplayjs/changeset-release/main (direct push)

- [`1406b8d`](https://github.com/modplayjs/modplayjs/commit/1406b8ddc72178045274570b40a7aa86d2e905c3) - - sync the pattern view to the audible row, not the render head (direct push)
- Updated dependencies [[`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea), [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032), [`d0d9988`](https://github.com/modplayjs/modplayjs/commit/d0d99882616c574cf0d0c822e7862aa17f748401), [`e6a1f03`](https://github.com/modplayjs/modplayjs/commit/e6a1f03006e5f38a66275c223f43013c5845022a), [`bec6175`](https://github.com/modplayjs/modplayjs/commit/bec6175ff939601e871a1898980776908c0332b7), [`14d86ba`](https://github.com/modplayjs/modplayjs/commit/14d86ba1e2457cc193700379d0881a695d4c1e47)]:
  - @modplayjs/core@0.2.2

## 0.1.1

### Patch Changes

- [`0372d18`](https://github.com/modplayjs/modplayjs/commit/0372d182b5c4d69b5c90c78cf7d01981c5fc502d) - version packages (PR [#25](https://github.com/modplayjs/modplayjs/issues/25))

- [`4681ddb`](https://github.com/modplayjs/modplayjs/commit/4681ddb2927e609ba591e9489490955963486acb) - playlist select-first + play-aware track switching (direct push, by @Bitti09)

- [`61a3887`](https://github.com/modplayjs/modplayjs/commit/61a3887a124682654930b023344ae9297f209154) - drain the real ring tail at end-of-module (direct push)

- [`b093852`](https://github.com/modplayjs/modplayjs/commit/b093852c1db993550201b595ec3082cf2b573b96) - playlist click while playing switches instantly; fix pan slider scale (direct push)

- [`7a54dc9`](https://github.com/modplayjs/modplayjs/commit/7a54dc9c4d3f19705747038471e7832d2da0ab70) - - out-webaudio/demo: flush the output ring on seek; pause the render loop during the tracker seek (direct push)

- [`f68aff9`](https://github.com/modplayjs/modplayjs/commit/f68aff960fb0d5f1ea203093197aa36ea3e0992a) - - update the toolchain to the latest (ts7, vite 8, turbo 2.11) (direct push)
- Updated dependencies [[`5448276`](https://github.com/modplayjs/modplayjs/commit/5448276055a8871b065370df8f9bc8dc5f3039af), [`c27226e`](https://github.com/modplayjs/modplayjs/commit/c27226e97c50323ac9e7a2c4a30f6b67d654fd14), [`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d), [`6ca165d`](https://github.com/modplayjs/modplayjs/commit/6ca165d46bf1e46ca8c907728844da40c65a0198), [`c63a020`](https://github.com/modplayjs/modplayjs/commit/c63a02084c9d52e0ed4207d63df04f1487a51540), [`e1c17b8`](https://github.com/modplayjs/modplayjs/commit/e1c17b8a8df1e6ed4f8e6717bf8a6a1b0b031830), [`b3742a1`](https://github.com/modplayjs/modplayjs/commit/b3742a11e8255cf8b70aea0dad84226c98c4a9f1), [`4793c7e`](https://github.com/modplayjs/modplayjs/commit/4793c7e7eb46ef6201dd993874bb32fbe2236d23), [`b56f125`](https://github.com/modplayjs/modplayjs/commit/b56f1255bdfa2865e611f95e55c0cd80b513e78e), [`d095157`](https://github.com/modplayjs/modplayjs/commit/d095157010e6a7eb8b217f9079d00d3dabfdc13a), [`d6399d2`](https://github.com/modplayjs/modplayjs/commit/d6399d2511108f10ab8d97f8cf99386f275bd10e), [`62f1b15`](https://github.com/modplayjs/modplayjs/commit/62f1b15755e137eb110a598f8dfad1a0156389f8), [`ff0c4c7`](https://github.com/modplayjs/modplayjs/commit/ff0c4c74607974f23272cedc490de0eac7097713)]:
  - @modplayjs/core@0.2.0

## 0.1.0

### Minor Changes

- [#23](https://github.com/modplayjs/modplayjs/pull/23) [`d72eb75`](https://github.com/modplayjs/modplayjs/commit/d72eb75b50d59cd771d062d34235c4a4feb49c44) Thanks [@Bitti09](https://github.com/Bitti09)! - switch entirely to GitHub Packages (drop npmjs.com) (PR [#23](https://github.com/modplayjs/modplayjs/issues/23), by @Bitti09)

### Patch Changes

- Updated dependencies [[`d72eb75`](https://github.com/modplayjs/modplayjs/commit/d72eb75b50d59cd771d062d34235c4a4feb49c44)]:
  - @modplayjs/core@0.2.0

## 0.0.4

### Patch Changes

- Updated dependencies [[`aa07c7a`](https://github.com/modplayjs/modplayjs/commit/aa07c7ac534e9309f2861a0d9d54962ff5f7fc1d), [`8d015f2`](https://github.com/modplayjs/modplayjs/commit/8d015f272b5fbaeb5679a448535095c58c3eee0a)]:
  - @modplayjs/core@0.1.0

## 0.0.1

### Patch Changes

- Initial release. WebAudio output: AudioWorklet-based streaming playback for browsers.
