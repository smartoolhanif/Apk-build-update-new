// Builds the web game and makes the Capacitor project in ./app (run from the repo root).
import fs from 'node:fs'; import path from 'node:path'; import { execSync } from 'node:child_process';
const sh = (c, cwd = '.') => { console.log('$ ' + c); execSync(c, { stdio: 'inherit', cwd, shell: true }); };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
const app = readJson('app.json'), ad = readJson('admob.json');

// 1. find the game folder. The AI Studio ZIP can be uploaded as it is: it is extracted here.
const zips = fs.readdirSync('game').filter((x) => x.toLowerCase().endsWith('.zip'));
if (zips.length) {
  fs.rmSync('game_unzipped', { recursive: true, force: true });
  sh(`unzip -q -o "game/${zips[0]}" -d game_unzipped`);
}
let g = zips.length ? 'game_unzipped' : 'game';
for (let i = 0; i < 3; i++) {
  const items = fs.readdirSync(g).filter((x) => !x.startsWith('.') && x !== 'PUT_GAME_FILES_HERE.md' && x !== '__MACOSX');
  if (items.includes('package.json') || items.includes('index.html')) break;
  const dirs = items.filter((x) => fs.statSync(path.join(g, x)).isDirectory());
  if (dirs.length === 1) g = path.join(g, dirs[0]); else break;
}
console.log('Game folder:', g);
if (!fs.existsSync(path.join(g, 'package.json')) && !fs.existsSync(path.join(g, 'index.html')))
  throw new Error('No game found. Upload the files from the AI Studio ZIP into the "game" folder.');

// 2. build it
let www = g;
if (fs.existsSync(path.join(g, 'package.json'))) {
  sh(fs.existsSync(path.join(g, 'package-lock.json')) ? 'npm ci --legacy-peer-deps || npm install --legacy-peer-deps' : 'npm install --legacy-peer-deps', g);
  sh('npx vite build --base ./ || npm run build', g);
  www = ['dist', 'build', 'out'].map((d) => path.join(g, d)).find((d) => fs.existsSync(path.join(d, 'index.html')));
  if (!www) throw new Error('Build finished but no dist/index.html was found.');
}
fs.rmSync('app', { recursive: true, force: true }); fs.mkdirSync('app/www', { recursive: true });
fs.cpSync(www, 'app/www', { recursive: true });

// 2b. put your privacy policy link into the game (replaces the placeholder link)
if (app.privacyUrl) {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of walk('app/www').filter((f) => /\.(js|html)$/.test(f))) {
    const s = fs.readFileSync(f, 'utf8');
    if (s.includes('https://example.github.io/privacy.html')) fs.writeFileSync(f, s.split('https://example.github.io/privacy.html').join(app.privacyUrl));
  }
}

// 3. inject the ads bridge at the very start of <head> (no ad unit IDs injected; ads obey runtime setAdConfig only)
const cfg = { configUrl: app.configUrl || '' };
fs.writeFileSync('app/www/gamebridge.js', 'window.__GB_CFG=' + JSON.stringify(cfg) + ';\n' + fs.readFileSync('builder/bridge.js', 'utf8'));
let html = fs.readFileSync('app/www/index.html', 'utf8');
html = html.replace(/<head([^>]*)>/i, '<head$1>\n<script src="./gamebridge.js"></script>');
html = html.replace(/(src|href)="\/(?!\/)/g, '$1="./');   // absolute paths -> relative
fs.writeFileSync('app/www/index.html', html);
const ext = [...html.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https?:\/\/[^"]+)"/gi)].map((m) => m[1]);
if (ext.length) console.log('::warning::The game loads files from the internet (needs internet on the phone):\n' + ext.join('\n'));

// 4. Capacitor project (AdMob uses direct Legacy play-services-ads SDK in :app, not @capacitor-community/admob v9 Next-Gen SDK)
const pkg = { name: 'game-app', private: true, version: '1.0.0', dependencies: {
  '@capacitor/core': '^9.1.0', '@capacitor/android': '^9.1.0', '@capacitor/app': '^9.0.2' },
  devDependencies: { '@capacitor/cli': '^9.1.0', '@capacitor/assets': '^4.0.0' } };
fs.writeFileSync('app/package.json', JSON.stringify(pkg, null, 2));
fs.writeFileSync('app/capacitor.config.json', JSON.stringify({ appId: app.packageId, appName: app.appName, webDir: 'www', loggingBehavior: 'production',
  android: { backgroundColor: app.backgroundColor || '#0E1330' } }, null, 2));
sh('npm install', 'app');
sh('npx cap add android', 'app');

// 5. icon (icon.png in the repo root, 1024x1024)
if (fs.existsSync('icon.png')) {
  fs.mkdirSync('app/assets', { recursive: true }); fs.copyFileSync('icon.png', 'app/assets/icon.png');
  sh(`npx capacitor-assets generate --android --iconBackgroundColor "${app.backgroundColor || '#0E1330'}" --splashBackgroundColor "${app.backgroundColor || '#0E1330'}"`, 'app');
}

// 6. AdMob App ID, version, signing, Firebase Cloud Messaging, and Chrome Custom Tabs
const A = 'app/android/app';
const pkgPath = app.packageId.replace(/\./g, '/');

// 6a. Require google-services.json at the repo root and copy into Android app module
if (!fs.existsSync('google-services.json')) {
  throw new Error('Missing google-services.json in the root of this repository. Download it from Firebase Console (Android app matching packageId "' + app.packageId + '") and commit it to the repo root.');
}
fs.copyFileSync('google-services.json', `${A}/google-services.json`);

// 6b. Copy notification icon/color/channel resources
fs.cpSync('builder/android/res', `${A}/src/main/res`, { recursive: true, force: true });

// 6c. Copy native Java files with the app's packageId
const javaDest = `${A}/src/main/java/${pkgPath}`;
fs.mkdirSync(javaDest, { recursive: true });
for (const file of fs.readdirSync('builder/android/java').filter((f) => f.endsWith('.java'))) {
  const src = fs.readFileSync(path.join('builder/android/java', file), 'utf8').replaceAll('__PACKAGE_NAME__', app.packageId);
  fs.writeFileSync(path.join(javaDest, file), src);
}

// 6d. Append ProGuard/R8 keep rules for Firebase, AdMob, Unity Ads, Custom Tabs, and AdManager
const proguardPath = `${A}/proguard-rules.pro`;
const existingProguard = fs.existsSync(proguardPath) ? fs.readFileSync(proguardPath, 'utf8') : '';
if (!existingProguard.includes('UnityAdsAdapter')) {
  const extraRules = fs.readFileSync('builder/android/proguard-firebase.pro', 'utf8').replaceAll('__PACKAGE_NAME__', app.packageId);
  fs.writeFileSync(proguardPath, existingProguard.trimEnd() + '\n\n' + extraRules.trim() + '\n');
}

// 6e. Update AndroidManifest.xml (AdMob + POST_NOTIFICATIONS + Custom Tabs queries + FCM meta-data & service)
let mf = fs.readFileSync(`${A}/src/main/AndroidManifest.xml`, 'utf8');
if (!mf.includes('android.permission.POST_NOTIFICATIONS')) {
  mf = mf.replace(
    /<application/,
    `    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n\n    <application`
  );
}
if (!mf.includes('android.support.customtabs.action.CustomTabsService')) {
  mf = mf.replace(
    /<application/,
    `    <queries>
        <intent>
            <action android:name="android.support.customtabs.action.CustomTabsService" />
        </intent>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="https" />
        </intent>
        <intent>
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.BROWSABLE" />
            <data android:scheme="http" />
        </intent>
    </queries>\n\n    <application`
  );
}
if (!ad.appId) {
  console.log('::warning::admob.json appId is empty. Set your AdMob App ID in admob.json (required in AndroidManifest.xml by the Google Mobile Ads SDK).');
}
const appMeta = [
  `<meta-data android:name="com.google.android.gms.ads.APPLICATION_ID" android:value="${ad.appId || ''}" />`,
  `<meta-data android:name="com.google.firebase.messaging.default_notification_channel_id" android:value="default" />`,
  `<meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_notification" />`,
  `<meta-data android:name="com.google.firebase.messaging.default_notification_color" android:resource="@color/notification_accent" />`,
  `<service android:name=".DailyDropMessagingService" android:exported="false">\n            <intent-filter>\n                <action android:name="com.google.firebase.MESSAGING_EVENT" />\n            </intent-filter>\n        </service>`,
];
mf = mf.replace(/<application([^>]*)>/, `<application$1>\n        ${appMeta.join('\n        ')}`);
fs.writeFileSync(`${A}/src/main/AndroidManifest.xml`, mf);

// 6f. Update project-level Gradle (ensure google() repo and Google Services plugin classpath)
let rootGr = fs.readFileSync('app/android/build.gradle', 'utf8');
if (!rootGr.includes('com.google.gms:google-services')) {
  rootGr = rootGr.replace(
    /(classpath\s+['"]com\.android\.tools\.build:gradle:[^'"]+['"])/,
    `$1\n        classpath 'com.google.gms:google-services:4.4.2'`
  );
}
if (!/allprojects\s*\{[\s\S]*?google\s*\(\s*\)/.test(rootGr)) {
  rootGr = rootGr.replace(/allprojects\s*\{\s*repositories\s*\{/, `allprojects {\n    repositories {\n        google()`);
}
fs.writeFileSync('app/android/build.gradle', rootGr);

// 6g. Update app-level Gradle (version, signing, buildConfig, Firebase BoM + Messaging, Custom Tabs, Google Services plugin)
let gr = fs.readFileSync(`${A}/build.gradle`, 'utf8');
gr = gr.replace(/versionCode \d+/, `versionCode ${parseInt(app.versionCode, 10) || 1}`).replace(/versionName "[^"]*"/, `versionName "${app.versionName || '1.0.0'}"`);
gr = gr.replace(/buildTypes \{\s*release \{/, `signingConfigs {
        release {
            storeFile file(System.getenv("KEYSTORE_FILE") ?: "release.jks")
            storePassword System.getenv("KEY_PASSWORD")
            keyAlias "upload"
            keyPassword System.getenv("KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.release`);
gr = gr.replace('minifyEnabled true', 'minifyEnabled false');

// Enable BuildConfig so BuildConfig.DEBUG safely gates token logging in Java (AGP 8+)
if (!/buildConfig\s+true/.test(gr)) {
  if (/buildFeatures\s*\{/.test(gr)) {
    gr = gr.replace(/buildFeatures\s*\{/, `buildFeatures {\n        buildConfig true`);
  } else {
    gr = gr.replace(/android\s*\{/, `android {\n    buildFeatures {\n        buildConfig true\n    }`);
  }
}

// Add Legacy Google Mobile Ads SDK (for AdMobAdapter.java), Firebase Messaging (via BoM), AndroidX Browser (Custom Tabs), and Unity Ads 4.18.1
// Uses 25.5.0 instead of 25.6.0 because 25.6.0 requires Kotlin 2.3.0+, while Capacitor 9 / AGP 9 ships built-in Kotlin 2.2.x.
const extraDeps = [];
if (!gr.includes('com.google.android.gms:play-services-ads')) {
  extraDeps.push(`    implementation 'com.google.android.gms:play-services-ads:25.5.0'`);
}
if (!gr.includes('com.google.firebase:firebase-bom')) {
  extraDeps.push(`    implementation platform('com.google.firebase:firebase-bom:33.7.0')`);
}
if (!gr.includes('com.google.firebase:firebase-messaging')) {
  extraDeps.push(`    implementation 'com.google.firebase:firebase-messaging'`);
}
if (!gr.includes('androidx.browser:browser')) {
  extraDeps.push(`    implementation 'androidx.browser:browser:1.8.0'`);
}
if (!gr.includes('com.unity3d.ads:unity-ads')) {
  extraDeps.push(`    implementation 'com.unity3d.ads:unity-ads:4.18.1'`);
}
if (extraDeps.length) {
  gr = gr.replace(/^dependencies\s*\{/m, `dependencies {\n${extraDeps.join('\n')}`);
}

// Replace Capacitor's silent optional google-services block with strict apply plugin
const capGmsTryBlock = /try\s*\{\s*def\s+servicesJSON[\s\S]*?google-services plugin not applied[^\n]*\n\s*\}/;
if (capGmsTryBlock.test(gr)) {
  gr = gr.replace(capGmsTryBlock, `apply plugin: 'com.google.gms.google-services'`);
} else if (!gr.includes("apply plugin: 'com.google.gms.google-services'") && !gr.includes('com.google.gms.google-services')) {
  gr = gr.trimEnd() + `\n\napply plugin: 'com.google.gms.google-services'\n`;
}

fs.writeFileSync(`${A}/build.gradle`, gr);
sh('npx cap sync android', 'app');
console.log('READY: app/android');
