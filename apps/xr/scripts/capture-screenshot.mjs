#!/usr/bin/env node

import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import readline from 'readline';

function getAdbPath() {
  try {
    execSync('adb version', { stdio: 'ignore' });
    return 'adb';
  } catch {}

  const homeDir = process.env.USERPROFILE || process.env.HOME || '';
  const candidates = [
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'),
    path.join(homeDir, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    path.join(homeDir, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
    path.join(homeDir, 'Android', 'Sdk', 'platform-tools', 'adb'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return `"${candidate}"`;
    }
  }

  return 'adb';
}

const adb = getAdbPath();
const width = 2560;
const height = 1440;
const bitrate = 20000000;

const outDir = path.resolve(process.cwd(), 'store_assets', 'captures');
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

console.log('----------------------------------------------------');
console.log('📸 Quest 3 High-Res 2D Single-Eye Screenshot Tool');
console.log('----------------------------------------------------');

// Configure Quest single-eye 2D capture properties via ADB
try {
  console.log(`Setting Quest single-eye 2D capture resolution to ${width}x${height} @ ${bitrate / 1e6}Mbps...`);
  execSync(`${adb} shell "setprop debug.oculus.capture.width ${width} ; setprop debug.oculus.capture.height ${height} ; setprop debug.oculus.capture.bitrate ${bitrate} ; setprop debug.oculus.capture.eye 0 ; setprop debug.oculus.single_eye 1"`, { stdio: 'inherit' });
  console.log('✓ Quest single-eye 2D capture properties set successfully.\n');
} catch (err) {
  console.error('⚠ Failed to set adb properties (is device connected?):', err.message);
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function promptScreenshot() {
  rl.question('📷 Press ENTER for 2D screenshot (or type label, or "q" to exit): ', (answer) => {
    const input = answer.trim();
    if (input.toLowerCase() === 'q' || input.toLowerCase() === 'exit') {
      console.log('Bye!');
      rl.close();
      process.exit(0);
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const label = input ? input.replace(/[^a-zA-Z0-9_-]/g, '_') : 'quest_2d';
    const filename = `screenshot_2d_${width}x${height}_${label}_${timestamp}.png`;
    const targetPath = path.join(outDir, filename);

    console.log(`Capturing single-eye 2D screenshot from Quest...`);
    try {
      let captured = false;
      try {
        execSync(`metavr capture screenshot --width ${width} --height ${height} --method metacam -o "${targetPath}"`, { stdio: 'ignore' });
        if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
          captured = true;
        }
      } catch {}

      if (!captured) {
        const tempDevicePath = `/sdcard/screenshot_temp.png`;
        execSync(`${adb} shell screencap -p ${tempDevicePath}`);
        execSync(`${adb} pull ${tempDevicePath} "${targetPath}"`);
        execSync(`${adb} shell rm ${tempDevicePath}`);
      }

      if (fs.existsSync(targetPath)) {
        const stats = fs.statSync(targetPath);
        console.log(`✅ Saved 2D Screenshot: ${targetPath} (${(stats.size / 1024).toFixed(1)} KB)\n`);
      } else {
        console.error('❌ Failed to save screenshot file.\n');
      }
    } catch (err) {
      console.error('❌ Screenshot capture error:', err.message, '\n');
    }

    promptScreenshot();
  });
}

promptScreenshot();
