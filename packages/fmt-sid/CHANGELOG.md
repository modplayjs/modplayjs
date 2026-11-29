# @modplayjs/fmt-sid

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
- Updated dependencies [[`d451516`](https://github.com/modplayjs/modplayjs/commit/d45151611ed82f9a4e5558fdddab9e842c2fb52f)]:
  - @modplayjs/core@0.2.3

## 0.2.2

### Patch Changes

- [`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea) - - Merge pull request [#27](https://github.com/modplayjs/modplayjs/issues/27) from modplayjs/changeset-release/main (direct push)
- Updated dependencies [[`55f9461`](https://github.com/modplayjs/modplayjs/commit/55f946152b9dfcdcfa956e01a479a70d5451eeea), [`6dad01c`](https://github.com/modplayjs/modplayjs/commit/6dad01cc49d2481860459ee92dfe4a75582c9032), [`d0d9988`](https://github.com/modplayjs/modplayjs/commit/d0d99882616c574cf0d0c822e7862aa17f748401), [`e6a1f03`](https://github.com/modplayjs/modplayjs/commit/e6a1f03006e5f38a66275c223f43013c5845022a), [`bec6175`](https://github.com/modplayjs/modplayjs/commit/bec6175ff939601e871a1898980776908c0332b7), [`14d86ba`](https://github.com/modplayjs/modplayjs/commit/14d86ba1e2457cc193700379d0881a695d4c1e47)]:
  - @modplayjs/core@0.2.2

## 0.1.1

### Patch Changes

- [`e1c17b8`](https://github.com/modplayjs/modplayjs/commit/e1c17b8a8df1e6ed4f8e6717bf8a6a1b0b031830) - - fmt-sid: C64 SID (PSID/RSID) via pristine cRSID 1.58 port — sample-exact vs oracle (direct push)

- [`9bf0bd2`](https://github.com/modplayjs/modplayjs/commit/9bf0bd22a83d119c0b34190bf6819184c142ab18) - - package READMEs for all 15 undocumented packages + demo sidDsp fix (direct push)

- [`e13e774`](https://github.com/modplayjs/modplayjs/commit/e13e77464e074ec13d534f8b6d1def16845c13d6) - - fmt-sid: settings surface + demo SID settings panel (direct push)

- [`b3742a1`](https://github.com/modplayjs/modplayjs/commit/b3742a11e8255cf8b70aea0dad84226c98c4a9f1) - - core/fmt-sid: endless modules — SID playback no longer stops after one stub pass (direct push)

- [`4793c7e`](https://github.com/modplayjs/modplayjs/commit/4793c7e7eb46ef6201dd993874bb32fbe2236d23) - - fmt-sid: HVSC Songlengths.md5 runtime lookup — real tune duration (direct push)

- [`0d34b2f`](https://github.com/modplayjs/modplayjs/commit/0d34b2f93ce9041766992673f505e4a1bbc4ae9d) - - fmt-sid/demo: disable channel-mode select for single-SID tunes (direct push)

- [`db9b838`](https://github.com/modplayjs/modplayjs/commit/db9b83846c906f70bc3823b39c1353642cd8cf0c) - - fmt-sid/demo: engine seek — smooth seek bar for SID tunes (direct push)
- Updated dependencies [[`5448276`](https://github.com/modplayjs/modplayjs/commit/5448276055a8871b065370df8f9bc8dc5f3039af), [`c27226e`](https://github.com/modplayjs/modplayjs/commit/c27226e97c50323ac9e7a2c4a30f6b67d654fd14), [`74fa0f6`](https://github.com/modplayjs/modplayjs/commit/74fa0f6611cd2a4f9f484abbe013bc6636d1263d), [`6ca165d`](https://github.com/modplayjs/modplayjs/commit/6ca165d46bf1e46ca8c907728844da40c65a0198), [`c63a020`](https://github.com/modplayjs/modplayjs/commit/c63a02084c9d52e0ed4207d63df04f1487a51540), [`e1c17b8`](https://github.com/modplayjs/modplayjs/commit/e1c17b8a8df1e6ed4f8e6717bf8a6a1b0b031830), [`b3742a1`](https://github.com/modplayjs/modplayjs/commit/b3742a11e8255cf8b70aea0dad84226c98c4a9f1), [`4793c7e`](https://github.com/modplayjs/modplayjs/commit/4793c7e7eb46ef6201dd993874bb32fbe2236d23), [`b56f125`](https://github.com/modplayjs/modplayjs/commit/b56f1255bdfa2865e611f95e55c0cd80b513e78e), [`d095157`](https://github.com/modplayjs/modplayjs/commit/d095157010e6a7eb8b217f9079d00d3dabfdc13a), [`d6399d2`](https://github.com/modplayjs/modplayjs/commit/d6399d2511108f10ab8d97f8cf99386f275bd10e), [`62f1b15`](https://github.com/modplayjs/modplayjs/commit/62f1b15755e137eb110a598f8dfad1a0156389f8), [`ff0c4c7`](https://github.com/modplayjs/modplayjs/commit/ff0c4c74607974f23272cedc490de0eac7097713)]:
  - @modplayjs/core@0.2.0
