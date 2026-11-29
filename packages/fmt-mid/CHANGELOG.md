# @modplayjs/fmt-mid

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
- Updated dependencies [[`f59898f`](https://github.com/modplayjs/modplayjs/commit/f59898fa3aa1249e14d9ad33ce83548ffcf3db12), [`c0bb636`](https://github.com/modplayjs/modplayjs/commit/c0bb636f9c03a7bc56fb6ffab8d7ae05df88d3fa), [`1ca49a9`](https://github.com/modplayjs/modplayjs/commit/1ca49a98e9679b0e4180d88af856e2396c4fc1af), [`88537b9`](https://github.com/modplayjs/modplayjs/commit/88537b90117addb526b1a3b1911f72f59e73dfc6)]:
  - @modplayjs/core@0.3.0

## 0.2.3

### Patch Changes

- Initial release: Standard MIDI File (.mid) support as a pristine 1:1
  TypeScript port of TinySoundFont v0.9 (`tml.h` SMF parser + `tsf.h`
  SoundFont2 synthesizer), wired as a FormatPlugin stub + `mid` DspPlugin
  with the reference `example3.c` playback semantics. Audio is
  sample-exact against the C oracle (`tools/midref.c`), including a
  shared deterministic double-double math layer (`tools/refmath.h` /
  `src/refmath.ts`) that pins the transcendental rounding both sides use.
