#!/usr/bin/env node

import { execFileSync, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const homeDir = process.env.USERPROFILE || process.env.HOME || '';
const sdkRoot =
  process.env.ANDROID_HOME ||
  process.env.ANDROID_SDK_ROOT ||
  path.join(homeDir, 'AppData', 'Local', 'Android', 'Sdk');

function findBuildTool(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const bat = process.platform === 'win32' ? `${name}.bat` : name;
  const btDir = path.join(sdkRoot, 'build-tools');
  if (fs.existsSync(btDir)) {
    const versions = fs.readdirSync(btDir).sort().reverse();
    for (const v of versions) {
      for (const candidate of [path.join(btDir, v, exe), path.join(btDir, v, bat)]) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  return name;
}

function findAdb() {
  try {
    execSync('adb version', { stdio: 'ignore' });
    return 'adb';
  } catch {}
  const candidate = path.join(sdkRoot, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
  return fs.existsSync(candidate) ? candidate : 'adb';
}

const aapt2 = findBuildTool('aapt2');
const apksigner = findBuildTool('apksigner');
const adb = findAdb();

const args = process.argv.slice(2);
const apkArg = args.find((a) => !a.startsWith('--'));
const releaseApk = path.resolve(process.cwd(), 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const debugApk = path.resolve(process.cwd(), 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const apkPath = apkArg ? path.resolve(apkArg) : fs.existsSync(releaseApk) ? releaseApk : debugApk;

let failures = 0;
let warnings = 0;

function pass(label, detail = '') {
  console.log(`  [PASS] ${label}${detail ? ` — ${detail}` : ''}`);
}
function warn(label, detail = '') {
  warnings++;
  console.log(`  [WARN] ${label}${detail ? ` — ${detail}` : ''}`);
}
function fail(label, detail = '') {
  failures++;
  console.log(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`);
}

console.log('====================================================');
console.log(' Meta Quest VRC Pre-Submission Check (modplayjs XR)');
console.log('====================================================\n');

if (!fs.existsSync(apkPath)) {
  fail('APK found', `Missing ${apkPath}. Build first with .\\gradlew.bat :app:assembleRelease`);
  process.exit(1);
}

const isRelease = apkPath.toLowerCase().includes('release');
console.log(`APK: ${apkPath} (${(fs.statSync(apkPath).size / (1024 * 1024)).toFixed(2)} MB)\n`);

// 1. Static APK checks via aapt2
console.log('1. Static APK & Manifest Checks');
let badging = '';
try {
  badging = execFileSync(aapt2, ['dump', 'badging', apkPath], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
} catch (err) {
  fail('aapt2 dump badging', err.message);
  process.exit(1);
}

const pkgMatch = badging.match(/package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/);
if (pkgMatch) {
  pass('Package metadata', `${pkgMatch[1]} v${pkgMatch[3]} (versionCode=${pkgMatch[2]})`);
} else {
  fail('Package metadata', 'Could not parse package name/version');
}

const targetSdkMatch = badging.match(/targetSdkVersion:'(\d+)'/);
const targetSdk = targetSdkMatch ? Number(targetSdkMatch[1]) : 0;
if (targetSdk >= 32) {
  pass('targetSdkVersion >= 32', `targetSdkVersion=${targetSdk}`);
} else {
  fail('targetSdkVersion >= 32', `got ${targetSdk}`);
}

const nativeMatch = badging.match(/native-code:\s*(.+)/);
const abis = nativeMatch ? nativeMatch[1].replace(/'/g, '').trim().split(/\s+/) : [];
if (abis.includes('arm64-v8a') && !abis.includes('armeabi-v7a')) {
  pass('64-bit ABI only (VRC.Quest.Functional)', abis.join(', '));
} else {
  fail('64-bit ABI only (VRC.Quest.Functional)', `ABIs: ${abis.join(', ') || 'none'}`);
}

const isDebuggable = badging.includes('application-debuggable');
if (!isDebuggable) {
  pass('Non-debuggable release build');
} else if (!isRelease) {
  warn('Debuggable APK', 'Testing debug APK; build :app:assembleRelease for store submission');
} else {
  fail('Non-debuggable release build', 'android:debuggable=true in release APK');
}

if (badging.includes("uses-feature: name='android.hardware.vr.headtracking'")) {
  pass('VR headtracking feature declared');
} else {
  fail('VR headtracking feature declared', 'Missing android.hardware.vr.headtracking');
}

const perms = [...badging.matchAll(/uses-permission: name='([^']+)'/g)].map((m) => m[1]);
pass('Permissions declared', perms.length ? perms.join(', ') : 'none');
if (perms.includes('android.permission.INTERNET')) {
  warn('INTERNET permission present', 'Expected offline-only app without INTERNET permission');
}

// 2. APK signature check
console.log('\n2. APK Signature Check');
try {
  execFileSync(apksigner, ['verify', '--print-certs', apkPath], {
    encoding: 'utf8',
    shell: apksigner.toLowerCase().endsWith('.bat'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  pass('APK signature verified (apksigner)');
} catch (err) {
  if (isRelease) {
    fail('APK signature verified', err.stderr?.toString().trim() || err.message);
  } else {
    warn('APK signature', 'Debug APK or apksigner failed');
  }
}

// 3. Live Quest 3 device checks (if connected)
console.log('\n3. Live Quest Device Checks (ADB)');
let deviceConnected = false;
try {
  const devOut = execFileSync(adb, ['devices'], { encoding: 'utf8' });
  const lines = devOut.split(/\r?\n/).slice(1).filter((l) => /\tdevice$/.test(l.trim()));
  deviceConnected = lines.length > 0;
} catch {}

if (!deviceConnected) {
  warn('Quest device', 'No ADB device connected — skipping live FPS & entitlement log checks');
} else {
  pass('Quest device connected');
  try {
    const log = execFileSync(adb, ['logcat', '-d', '-t', '2000'], {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });

    if (log.includes('entitlement check passed')) {
      pass('VRC.Quest.Security.1 (Entitlement)', 'Found "entitlement check passed" in logcat');
    } else if (log.includes('entitlement check failed')) {
      fail('VRC.Quest.Security.1 (Entitlement)', 'Found "entitlement check failed" in logcat');
    } else {
      warn('VRC.Quest.Security.1 (Entitlement)', 'No entitlement log found in recent logcat (launch app first)');
    }

    const vrLines = log.split(/\r?\n/).filter((l) => l.includes('FPS=') && l.includes('App='));
    if (vrLines.length > 0) {
      const fpsVals = vrLines
        .map((l) => l.match(/FPS=(\d+)\/(\d+)/))
        .filter(Boolean)
        .map((m) => ({ cur: Number(m[1]), target: Number(m[2]) }));
      const minFps = Math.min(...fpsVals.map((f) => f.cur));
      const targetFps = fpsVals[fpsVals.length - 1].target;
      const avgFps = (fpsVals.reduce((s, f) => s + f.cur, 0) / fpsVals.length).toFixed(1);
      if (minFps >= targetFps - 3) {
        pass('VRC.Quest.Performance.1 (FPS)', `avg=${avgFps}/${targetFps} FPS, min=${minFps} (${fpsVals.length} samples)`);
      } else {
        warn('VRC.Quest.Performance.1 (FPS)', `avg=${avgFps}/${targetFps} FPS, min=${minFps} (${fpsVals.length} samples)`);
      }
    } else {
      warn('VRC.Quest.Performance.1 (FPS)', 'No VrApi FPS lines in recent logcat');
    }
  } catch (err) {
    warn('Live logcat check', err.message);
  }
}

console.log('\n====================================================');
console.log(` Summary: ${failures} failed, ${warnings} warning(s)`);
console.log('====================================================');
process.exit(failures > 0 ? 1 : 0);
