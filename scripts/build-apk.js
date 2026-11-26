'use strict';
// Compila l'APK Android firmato e lo copia in release/LibreCRM-Android-<versione>.apk
// Requisiti: JDK 21 e Android SDK (ANDROID_HOME, oppure %LOCALAPPDATA%\Android\Sdk).
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { version } = require('../package.json');
const env = { ...process.env };
if (!env.ANDROID_HOME) env.ANDROID_HOME = path.join(env.LOCALAPPDATA || '', 'Android', 'Sdk');
if (!fs.existsSync(env.ANDROID_HOME)) { console.error('Android SDK non trovato: impostare ANDROID_HOME'); process.exit(1); }
if (!fs.existsSync(path.join(ROOT, 'android-signing', 'keystore.properties'))) console.warn('ATTENZIONE: chiave di firma assente, l\'APK release non sarà firmato.');

const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, env, stdio: 'inherit' });
run('npx vite build --config vite.mobile.config.mjs');
run('npx cap sync android');
const ANDROID = path.join(ROOT, 'android');
run(`"${path.join(ANDROID, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')}" assembleRelease`, ANDROID);
fs.mkdirSync(path.join(ROOT, 'release'), { recursive: true });
const out = path.join(ROOT, 'release', `LibreCRM-Android-${version}.apk`);
fs.copyFileSync(path.join(ROOT, 'android', 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk'), out);
console.log('APK pronto:', out);
