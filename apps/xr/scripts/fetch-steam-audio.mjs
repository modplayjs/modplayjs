#!/usr/bin/env node
// SPDX-License-Identifier: BSD-3-Clause
// Downloads Valve Steam Audio C SDK (Apache-2.0) for Android arm64-v8a into
// <repoRoot>/build/steam-audio/{include,lib/arm64-v8a}.

import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '4.8.1';
const URL = `https://github.com/ValveSoftware/steam-audio/releases/download/v${VERSION}/steamaudio_${VERSION}.zip`;

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const outDir = join(repoRoot, 'build', 'steam-audio');
const libOut = join(outDir, 'lib', 'arm64-v8a', 'libphonon.so');
const hdrOut = join(outDir, 'include', 'phonon.h');

if (existsSync(libOut) && existsSync(hdrOut)) {
  console.log(`Steam Audio ${VERSION} already present at ${outDir}`);
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const zipPath = join(outDir, `steamaudio_${VERSION}.zip`);
const tmpDir = join(outDir, '_extract');

console.log(`Downloading Steam Audio ${VERSION} from ${URL}...`);
const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
execFileSync(curlBin, ['-fL', '--progress-bar', URL, '-o', zipPath], { stdio: 'inherit' });
rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(tmpDir, { recursive: true });
if (process.platform === 'win32') {
  execFileSync('tar.exe', ['-xf', zipPath, '-C', tmpDir], { stdio: 'inherit' });
} else {
  execFileSync('unzip', ['-q', zipPath, '-d', tmpDir], { stdio: 'inherit' });
}

const srcRoot = join(tmpDir, 'steamaudio');
mkdirSync(join(outDir, 'include'), { recursive: true });
mkdirSync(join(outDir, 'lib', 'arm64-v8a'), { recursive: true });

const copy = (from, to) => {
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', [
      '-NoProfile',
      '-Command',
      `Copy-Item -Force '${from}' '${to}'`,
    ], { stdio: 'inherit' });
  } else {
    execFileSync('cp', ['-f', from, to], { stdio: 'inherit' });
  }
};

copy(join(srcRoot, 'include', 'phonon.h'), hdrOut);
copy(join(srcRoot, 'include', 'phonon_version.h'), join(outDir, 'include', 'phonon_version.h'));
copy(join(srcRoot, 'lib', 'android-armv8', 'libphonon.so'), libOut);

rmSync(tmpDir, { recursive: true, force: true });
rmSync(zipPath, { force: true });
console.log(`Steam Audio ${VERSION} ready at ${outDir}`);
