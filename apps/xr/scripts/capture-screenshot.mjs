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
    const filename = `screenshot_2d_${width}x${height}_${label}_${timestamp}.jpg`;
    const targetPath = path.join(outDir, filename);

    console.log(`Triggering Quest 2D camera capture...`);
    try {
      let captured = false;

      // Method 1: Trigger Quest System Camera Broadcast & Pull Latest Screenshot
      try {
        const beforeLatest = execSync(`${adb} shell "ls -t /sdcard/Oculus/Screenshots/*.jpg 2>/dev/null | head -n 1"`).toString().trim();
        execSync(`${adb} shell "am broadcast -a com.oculus.vrpowermanager.capture_screenshot"`, { stdio: 'ignore' });
        execSync(`${adb} shell "sleep 1.2"`, { stdio: 'ignore' });
        const afterLatest = execSync(`${adb} shell "ls -t /sdcard/Oculus/Screenshots/*.jpg 2>/dev/null | head -n 1"`).toString().trim();

        if (afterLatest && afterLatest !== beforeLatest) {
          execSync(`${adb} pull "${afterLatest}" "${targetPath}"`, { stdio: 'ignore' });
          if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
            captured = true;
          }
        }
      } catch {}

      // Method 2: Fallback to screencap
      if (!captured) {
        const pngPath = targetPath.replace(/\.jpg$/, '.png');
        const tempDevicePath = `/sdcard/screenshot_temp.png`;
        execSync(`${adb} shell screencap -p ${tempDevicePath}`);
        execSync(`${adb} pull ${tempDevicePath} "${pngPath}"`);
        execSync(`${adb} shell rm ${tempDevicePath}`);
      }

      const finalFile = fs.existsSync(targetPath) ? targetPath : targetPath.replace(/\.jpg$/, '.png');
      if (fs.existsSync(finalFile)) {
        const stats = fs.statSync(finalFile);
        console.log(`✅ Saved 2D Screenshot: ${finalFile} (${(stats.size / 1024).toFixed(1)} KB)\n`);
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
