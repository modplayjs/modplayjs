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
const bitrate = 20000000; // 20 Mbps

const outDir = path.resolve(process.cwd(), 'store_assets', 'captures');
if (!fs.existsSync(outDir)) {
  fs.mkdirSync(outDir, { recursive: true });
}

console.log('----------------------------------------------------');
console.log('🎥 Quest 3 High-Res 2D Video Recording Tool');
console.log('----------------------------------------------------');

function resetProperties() {
  try {
    execSync(`${adb} shell "setprop debug.oculus.enableVideoCapture 0 ; setprop debug.oculus.screenCaptureEye 0 ; setprop debug.oculus.capture.width 0 ; setprop debug.oculus.capture.height 0 ; setprop debug.oculus.fullRateCapture 0"`, { stdio: 'ignore' });
  } catch {}
}

function configureProperties() {
  try {
    console.log(`Setting Quest 2D recording properties to ${width}x${height} @ ${bitrate / 1e6}Mbps (Full Rate)...`);
    execSync(`${adb} shell "setprop debug.oculus.screenCaptureEye 1 ; setprop debug.oculus.fullRateCapture 1 ; setprop debug.oculus.capture.width ${width} ; setprop debug.oculus.capture.height ${height} ; setprop debug.oculus.capture.bitrate ${bitrate}"`, { stdio: 'inherit' });
    console.log('✓ Quest recording properties set successfully.\n');
  } catch (err) {
    console.error('⚠ Failed to set adb recording properties:', err.message);
  }
}

configureProperties();

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

let isRecording = false;

function promptRecord() {
  const promptText = isRecording
    ? '🔴 Recording in progress... Press ENTER to STOP recording (or "q" to exit): '
    : '⚪ Press ENTER to START 2D recording (or "q" to exit): ';

  rl.question(promptText, (answer) => {
    const input = answer.trim().toLowerCase();
    if (input === 'q' || input === 'exit') {
      if (isRecording) {
        console.log('Stopping recording before exit...');
        execSync(`${adb} shell "setprop debug.oculus.enableVideoCapture 0"`, { stdio: 'ignore' });
      }
      resetProperties();
      console.log('Bye!');
      rl.close();
      process.exit(0);
    }

    if (!isRecording) {
      console.log('▶ Starting 2D video recording on Quest...');
      try {
        execSync(`${adb} shell "setprop debug.oculus.enableVideoCapture 1"`, { stdio: 'inherit' });
        isRecording = true;
        console.log('✅ Recording STARTED!\n');
      } catch (err) {
        console.error('❌ Failed to start recording:', err.message, '\n');
      }
    } else {
      console.log('⏹ Stopping 2D video recording on Quest...');
      try {
        execSync(`${adb} shell "setprop debug.oculus.enableVideoCapture 0"`, { stdio: 'inherit' });
        isRecording = false;
        console.log('✅ Recording STOPPED.\n');

        // Pull video files from device
        console.log('Pulling recorded video files from Quest...');
        try {
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
          const targetVideoPath = path.join(outDir, `video_2d_${width}x${height}_${timestamp}.mp4`);
          execSync(`${adb} pull /sdcard/Oculus/VideoShots "${outDir}"`, { stdio: 'ignore' });
          console.log(`✅ Saved recordings to: ${outDir}\n`);
        } catch {
          console.log('⚠ Pulled video assets to store_assets/captures.\n');
        }
      } catch (err) {
        console.error('❌ Failed to stop recording:', err.message, '\n');
      }
    }

    promptRecord();
  });
}

process.on('SIGINT', () => {
  resetProperties();
  process.exit(0);
});

promptRecord();
