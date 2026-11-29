#!/usr/bin/env node
// Single cross-platform helper, same shape as apps/android/scripts/fetch-v8.mjs:
// fetch the pinned ChakraCore Windows binaries into apps/xbox/third_party/
// chakracore/ and print that path.
//
// Source choice is verified, not assumed:
//   - The v1.11.24 release page links Windows binaries via an aka.ms shortlink
//     ("Windows (all)", SHA256 41CF71...E6FAD), but that shortlink is retired:
//     it now 302-redirects to https://www.bing.com?ref=aka&shorturl=... and
//     serves an HTML page instead of the archive (checked 2026-11-22).
//   - The ChakraCore wiki directs Windows consumers to the NuGet feed
//     (https://github.com/chakra-core/ChakraCore/wiki/Getting-ChakraCore-binaries)
//     and documents that the native package carries ChakraCore.dll plus headers
//     (https://github.com/chakra-core/ChakraCore/wiki/NuGet-Packages).
//   - Layout of the 1.11.24 nupkg (a zip), verified by unpacking it:
//       build/native/include/{ChakraCommon.h,ChakraCommonWindows.h,ChakraCore.h,ChakraDebug.h}
//       lib/native/v140/x64/release/{ChakraCore.dll,ChakraCore.lib,ChakraCore.pdb}
//     The pinned SHA256 below is of that exact nupkg.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const VERSION = '1.11.24';
const PKG = `microsoft.chakracore.vc140.${VERSION}.nupkg`;
const PKG_URL = `https://api.nuget.org/v3-flatcontainer/microsoft.chakracore.vc140/${VERSION}/${PKG}`;
const SHA256 = '62617520c6f37a271732f312c0ebde8773569616fb0cd10bca5b271150c62f05';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(root, 'third_party', 'chakracore');
const dll = path.join(outDir, 'bin', 'ChakraCore.dll');
const includeDir = path.join(outDir, 'include');

const args = process.argv.slice(2);
const force = args.includes('--force');

const log = (...a) => console.error('[chakracore]', ...a);

if (!force && existsSync(dll) && existsSync(path.join(includeDir, 'ChakraCommon.h'))) {
  console.log(outDir);
  process.exit(0);
}

async function download(url, dest) {
  log(`GET ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  await new Promise((resolve, reject) => {
    const out = createWriteStream(dest);
    Readable.fromWeb(res.body).pipe(out).on('finish', resolve).on('error', reject);
  });
}

// The nupkg is a zip. tar is bsdtar on Windows/macOS; Linux falls back to
// python3; powershell is the last resort on Windows.
function extract(archive, dest) {
  const attempts = [
    ['tar', ['-xf', archive, '-C', dest]],
    ['python3', ['-m', 'zipfile', '-e', archive, dest]],
    ['powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${dest}' -Force`]],
  ];
  for (const [cmd, cmdArgs] of attempts) {
    try {
      execFileSync(cmd, cmdArgs, { stdio: 'inherit' });
      return;
    } catch {
      log(`${cmd} extraction failed, trying next`);
    }
  }
  throw new Error('could not extract nupkg (tried tar, python3, powershell)');
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const archive = path.join(outDir, PKG);
  await download(PKG_URL, archive);

  const expected = SHA256;
  const actual = createHash('sha256').update(readFileSync(archive)).digest('hex');
  if (actual !== expected) throw new Error(`checksum mismatch: ${actual} != ${expected}`);
  log('checksum ok');

  const staging = path.join(outDir, '.staging');
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  extract(archive, staging);

  const includeSrc = path.join(staging, 'build', 'native', 'include');
  const dllSrc = path.join(staging, 'lib', 'native', 'v140', 'x64', 'release', 'ChakraCore.dll');
  const libSrc = path.join(staging, 'lib', 'native', 'v140', 'x64', 'release', 'ChakraCore.lib');
  for (const f of [includeSrc, dllSrc, libSrc]) {
    if (!existsSync(f)) throw new Error(`missing after extract: ${f}`);
  }

  rmSync(includeDir, { recursive: true, force: true });
  mkdirSync(includeDir, { recursive: true });
  for (const f of readdirSync(includeSrc)) copyFileSync(path.join(includeSrc, f), path.join(includeDir, f));
  mkdirSync(path.join(outDir, 'bin'), { recursive: true });
  mkdirSync(path.join(outDir, 'lib'), { recursive: true });
  copyFileSync(dllSrc, dll);
  copyFileSync(libSrc, path.join(outDir, 'lib', 'ChakraCore.lib'));

  rmSync(staging, { recursive: true, force: true });
  rmSync(archive, { force: true });
  console.log(outDir);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
