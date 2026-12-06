'use strict';
// Builds clean, leak-free Windows single-file .exe (Node SEA) & cross-platform prebuilt Release assets into release/
// Usage: node scripts/build-release.js [version] [--prebuilt-only] [--skip-web-build]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { buildZip, readZipEntries } = require('../api/lib/zip');

const ROOT = path.resolve(__dirname, '..');
const API_DIR = path.join(ROOT, 'api');
const WEB_DIR = path.join(ROOT, 'web');
const PUBLIC_DIR = path.join(API_DIR, 'public');
const RELEASE_DIR = path.join(ROOT, 'release');

const cliArgs = process.argv.slice(2);
const PREBUILT_ONLY = cliArgs.includes('--prebuilt-only');
const SKIP_WEB_BUILD = cliArgs.includes('--skip-web-build');
const rawVersionArg = cliArgs.find((a) => !a.startsWith('--'));
const pkgVersion = JSON.parse(fs.readFileSync(path.join(API_DIR, 'package.json'), 'utf8')).version || '1.0.1';
const VERSION = (rawVersionArg || `v${pkgVersion}`).replace(/^v?/, 'v');

function latestMtimeInPath(targetPath) {
  let maxMtime = 0;
  if (!fs.existsSync(targetPath)) return 0;
  const st = fs.statSync(targetPath);
  if (st.isFile()) return st.mtimeMs;
  const stack = [targetPath];
  while (stack.length) {
    const cur = stack.pop();
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'dist') continue;
        stack.push(abs);
      } else if (ent.isFile()) {
        const mst = fs.statSync(abs).mtimeMs;
        if (mst > maxMtime) maxMtime = mst;
      }
    }
  }
  return maxMtime;
}

function ensureFreshWebBuild() {
  const pubIndex = path.join(PUBLIC_DIR, 'index.html');
  const webSrcLatest = Math.max(
    latestMtimeInPath(path.join(WEB_DIR, 'src')),
    latestMtimeInPath(path.join(WEB_DIR, 'index.html')),
    latestMtimeInPath(path.join(WEB_DIR, 'vite.config.ts')),
    latestMtimeInPath(path.join(WEB_DIR, 'package.json'))
  );
  const pubMtime = fs.existsSync(pubIndex) ? fs.statSync(pubIndex).mtimeMs : 0;
  if (pubMtime > 0 && pubMtime >= webSrcLatest) {
    return;
  }
  if (SKIP_WEB_BUILD) {
    if (!fs.existsSync(pubIndex)) {
      console.error('Missing api/public/index.html — run "npm --prefix web run build" first.');
      process.exit(1);
    }
    console.warn('[release] Warning: api/public/index.html is older than web/src (continuing due to --skip-web-build).');
    return;
  }
  console.log('[release] Frontend sources newer than api/public/ — running Vite production build...');
  const viteBin = path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  if (fs.existsSync(viteBin)) {
    execFileSync(process.execPath, [viteBin, 'build'], { cwd: WEB_DIR, stdio: 'inherit' });
  } else {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmBin, ['--prefix', WEB_DIR, 'run', 'build'], { cwd: ROOT, stdio: 'inherit' });
  }
  if (!fs.existsSync(pubIndex)) {
    console.error('Frontend build failed: api/public/index.html still missing.');
    process.exit(1);
  }
}

const FORBIDDEN_PATH_RES = [
  /api\/config\.json$/i,
  /auth-state\.json$/i,
  /index-store\.json$/i,
  /api\/data\//i,
  /\.sqlite/i,
  /\.enc\.json$/i,
  /ADMIN_BOOTSTRAP/i,
  /\.apk$/i,
  /\.log$/i,
];

function rmrf(p) {
  if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
}

function mkdirp(p) {
  fs.mkdirSync(p, { recursive: true });
}

function copyFile(src, dst) {
  mkdirp(path.dirname(dst));
  fs.copyFileSync(src, dst);
}

function copyDirClean(srcDir, dstDir) {
  mkdirp(dstDir);
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyDirClean(src, dst);
    } else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
    }
  }
}

function stageCommonApp(targetRoot) {
  mkdirp(targetRoot);
  copyFile(path.join(ROOT, 'README.md'), path.join(targetRoot, 'README.md'));
  copyFile(path.join(ROOT, 'LICENSE'), path.join(targetRoot, 'LICENSE'));

  const dstApi = path.join(targetRoot, 'api');
  for (const f of ['server.js', 'package.json', 'config.example.json', 'selftest.js']) {
    copyFile(path.join(API_DIR, f), path.join(dstApi, f));
  }
  const srcLib = path.join(API_DIR, 'lib');
  const dstLib = path.join(dstApi, 'lib');
  mkdirp(dstLib);
  for (const f of fs.readdirSync(srcLib)) {
    if (f.endsWith('.js')) copyFile(path.join(srcLib, f), path.join(dstLib, f));
  }
  copyDirClean(PUBLIC_DIR, path.join(dstApi, 'public'));
}

function writeUtf8(file, content, { bom = false, crlf = false } = {}) {
  mkdirp(path.dirname(file));
  const norm = crlf ? content.replace(/\r?\n/g, '\r\n') : content.replace(/\r\n/g, '\n');
  fs.writeFileSync(file, (bom ? '\uFEFF' : '') + norm, 'utf8');
}

function assertPureAscii(filePath) {
  const buf = fs.readFileSync(filePath);
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] > 0x7f) {
      throw new Error(`Non-ASCII byte 0x${buf[i].toString(16)} at offset ${i} in ${path.basename(filePath)}`);
    }
  }
}

function makePrebuiltLaunchers(targetRoot) {
  const startBat = [
    '@echo off',
    'where node >nul 2>&1',
    'if errorlevel 1 (',
    '  echo [ERROR] Node.js 22+ is required. Install from https://nodejs.org/ or use the win-x64 single-file .exe.',
    '  pause',
    '  exit /b 1',
    ')',
    'cd /d "%~dp0api"',
    'node --no-warnings "%~dp0api\\server.js" --open --launcher',
    'if errorlevel 1 pause',
    '',
  ].join('\n');

  const startBatPath = path.join(targetRoot, '启动纸条阅览器.bat');
  writeUtf8(startBatPath, startBat, { bom: false, crlf: true });
  assertPureAscii(startBatPath);

  const startSh = [
    '#!/usr/bin/env sh',
    'set -e',
    'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
    'cd "$DIR/api"',
    'exec node --no-warnings "$DIR/api/server.js" --open --launcher',
    '',
  ].join('\n');
  writeUtf8(path.join(targetRoot, 'start.sh'), startSh, { bom: false, crlf: false });

  const guide = [
    `纸条阅览器 ${VERSION} 使用说明（全平台免编译版）`,
    '============================================================',
    '',
    '【重要前提】',
    '本项目仅作为你个人自有「作文纸条 VIP 付费会员」账号的本地/多端阅览器，',
    '不提供任何破解或免费解锁付费内容的功能。',
    '',
    '【快速启动】',
    '1. 请确保系统已安装 Node.js >= 22，然后双击「启动纸条阅览器.bat」或在终端运行 ./start.sh。',
    '   （Windows 无 Node 环境请直接下载单文件版 zhitiao-viewer-' + VERSION + '-win-x64.exe 双击即用！）',
    '2. 首次启动会自动打开已免密登录的管理后台页面，同时在窗口与 api\\data\\ADMIN_BOOTSTRAP.txt',
    '   中输出一次性直达管理员入口链接与初始凭据（修改管理员密码后将自动销毁引导文件）。',
    '3. 在「纸条账号管理」中使用手机号+密码 / 短信验证码 / Token 登录你的纸条 VIP 账号。',
    '4. 之后访问 http://127.0.0.1:8787 即可沉浸阅读、生成真实 PDF 与下载听书 MP3。',
    '',
    '【数据与升级】',
    '- 所有配置、加密凭据与 SQLite 归档均保存在本目录 api\\data\\ 下。',
    '- 升级新版本时，保留 api\\data\\ 目录即可无缝继承所有归档与配置。',
    '- 如需更换端口（默认 8787），可在启动前设置环境变量 PORT=8788。',
    '',
  ].join('\n');
  writeUtf8(path.join(targetRoot, '使用说明.txt'), guide, { bom: true, crlf: true });
}

// Bundle api/lib/*.js + api/server.js into a single self-contained CommonJS entry script for Node SEA.
// Resolves relative requires against caller directory so both require('./lib/zt') and require('./zt')
// resolve to the EXACT same singleton module instance.
function buildSeaEntryBundle(outFile) {
  const libDir = path.join(API_DIR, 'lib');
  const libFiles = fs
    .readdirSync(libDir)
    .filter((f) => f.endsWith('.js'))
    .sort();

  const factories = [];
  for (const fname of libFiles) {
    const key = 'lib/' + fname.replace(/\.js$/, '');
    const code = fs.readFileSync(path.join(libDir, fname), 'utf8');
    factories.push(
      `  ${JSON.stringify(key)}: function(module, exports, require, __filename, __dirname) {\n${code}\n  }`
    );
  }
  const serverCode = fs.readFileSync(path.join(API_DIR, 'server.js'), 'utf8');
  factories.push(
    `  "server": function(module, exports, require, __filename, __dirname) {\n${serverCode}\n  }`
  );

  const bundle = [
    "'use strict';",
    '// Auto-generated Node SEA single-file entry bundle for zhitiao-viewer ' + VERSION,
    'const __nativeRequire = require;',
    'const __path = __nativeRequire("path");',
    'const __seaFactories = {',
    factories.join(',\n'),
    '};',
    'const __seaCache = Object.create(null);',
    'function __resolveSeaKey(fromDir, reqId) {',
    '  if (typeof reqId !== "string" || (!reqId.startsWith("./") && !reqId.startsWith("../"))) return null;',
    '  const joined = __path.posix.normalize((fromDir ? fromDir + "/" : "") + reqId).replace(/\\.js$/i, "");',
    '  return Object.prototype.hasOwnProperty.call(__seaFactories, joined) ? joined : null;',
    '}',
    'function __loadSeaModule(key) {',
    '  if (__seaCache[key]) return __seaCache[key].exports;',
    '  const mod = { exports: {} };',
    '  __seaCache[key] = mod;',
    '  const fromDir = key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : "";',
    '  const localReq = (id) => {',
    '    const k = __resolveSeaKey(fromDir, id);',
    '    if (k) return __loadSeaModule(k);',
    '    return __nativeRequire(id);',
    '  };',
    '  const fakeRoot = __path.dirname(process.execPath);',
    '  const fakeFile = __path.join(fakeRoot, key + ".js");',
    '  const fakeDir = __path.dirname(fakeFile);',
    '  __seaFactories[key](mod, mod.exports, localReq, fakeFile, fakeDir);',
    '  return mod.exports;',
    '}',
    'module.exports = __loadSeaModule("server");',
    '',
  ].join('\n');

  mkdirp(path.dirname(outFile));
  fs.writeFileSync(outFile, bundle, 'utf8');
  return libFiles.length + 1;
}

function collectPublicAssets(dir, prefix = 'public', out = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      collectPublicAssets(abs, key, out);
    } else if (entry.isFile()) {
      if (FORBIDDEN_PATH_RES.some((re) => re.test(key))) {
        throw new Error(`Forbidden file found in public assets: ${key}`);
      }
      out[key] = abs;
    }
  }
  return out;
}

function collectWorkspaceSecretNeedles() {
  const needles = [];
  const masterKeyFile = path.join(API_DIR, 'data', 'master.key');
  if (fs.existsSync(masterKeyFile)) {
    const mk = fs.readFileSync(masterKeyFile, 'utf8').trim();
    if (mk.length >= 32) needles.push({ label: 'workspace master.key', text: mk, buf: Buffer.from(mk, 'utf8') });
  }
  const bootFile = path.join(API_DIR, 'data', 'ADMIN_BOOTSTRAP.txt');
  if (fs.existsSync(bootFile)) {
    const txt = fs.readFileSync(bootFile, 'utf8');
    const m = txt.match(/(?:ADMIN_PASSWORD=|管理员密码:\s*)(\S+)/);
    if (m && m[1] && m[1].length >= 8) {
      needles.push({ label: 'workspace ADMIN_BOOTSTRAP password', text: m[1], buf: Buffer.from(m[1], 'utf8') });
    }
  }
  const vaultFile = path.join(API_DIR, 'data', 'secrets.enc.json');
  if (fs.existsSync(vaultFile)) {
    try {
      const env = JSON.parse(fs.readFileSync(vaultFile, 'utf8'));
      if (env && typeof env.data === 'string' && env.data.length >= 48) {
        const sample = env.data.slice(0, 48);
        needles.push({ label: 'workspace secrets.enc.json payload', text: sample, buf: Buffer.from(sample, 'utf8') });
      }
    } catch {}
  }
  const cfgFile = path.join(API_DIR, 'config.json');
  if (fs.existsSync(cfgFile)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      for (const k of ['token', 'encryptUserId']) {
        if (typeof cfg[k] === 'string' && cfg[k].length >= 16) {
          needles.push({ label: `workspace config.json ${k}`, text: cfg[k], buf: Buffer.from(cfg[k], 'utf8') });
        }
      }
    } catch {}
  }
  return needles;
}

const CONTENT_SECRET_RES = [
  { label: 'Zhitiao JWT (eyJ0eXAi...)', re: /eyJ0eXAi[A-Za-z0-9_=-]{20,}\.[A-Za-z0-9_=-]{10,}\.[A-Za-z0-9_=-]{10,}/ },
  { label: 'ADMIN_BOOTSTRAP plaintext', re: /ADMIN_PASSWORD=[A-Za-z0-9]{12,}/ },
];

function verifyExeClean(exePath) {
  const stat = fs.statSync(exePath);
  if (stat.size < 40 * 1024 * 1024) {
    throw new Error(`Unexpectedly small SEA executable (${stat.size} bytes)`);
  }
  const fd = fs.openSync(exePath, 'r');
  try {
    const mz = Buffer.alloc(2);
    fs.readSync(fd, mz, 0, 2, 0);
    if (mz.toString('ascii') !== 'MZ') {
      throw new Error(`Invalid Windows PE header in ${path.basename(exePath)}`);
    }
  } finally {
    fs.closeSync(fd);
  }

  // Ensure zero workspace personal credentials (master.key, ADMIN_BOOTSTRAP, secrets.enc.json, config.json) leaked into the single-file binary
  const needles = collectWorkspaceSecretNeedles();
  const exeBuf = fs.readFileSync(exePath);
  for (const n of needles) {
    if (exeBuf.indexOf(n.buf) !== -1) {
      throw new Error(`Secret leak detected in ${path.basename(exePath)}: ${n.label}`);
    }
  }
  if (exeBuf.indexOf(Buffer.from('eyJ0eXAiOiJKV1Qi', 'utf8')) !== -1) {
    throw new Error(`Secret leak detected in ${path.basename(exePath)}: embedded JWT signature`);
  }
  return stat.size;
}

function walkFilesForZip(baseDir, curDir = baseDir, out = []) {
  for (const entry of fs.readdirSync(curDir, { withFileTypes: true })) {
    const abs = path.join(curDir, entry.name);
    if (entry.isDirectory()) {
      walkFilesForZip(baseDir, abs, out);
    } else if (entry.isFile()) {
      const rel = path.relative(baseDir, abs).replace(/\\/g, '/');
      out.push({ name: rel, data: fs.readFileSync(abs) });
    }
  }
  return out;
}

function zipFolder(stageParentDir, zipOutPath) {
  rmrf(zipOutPath);
  const entries = walkFilesForZip(stageParentDir);
  const zipBuf = buildZip(entries);
  fs.writeFileSync(zipOutPath, zipBuf);
}

function verifyZipClean(zipPath) {
  const zipBuf = fs.readFileSync(zipPath);
  const entries = readZipEntries(zipBuf);
  const names = entries.map((e) => e.name.replace(/\\/g, '/'));

  const bad = names.filter((e) => FORBIDDEN_PATH_RES.some((re) => re.test(e)));
  if (bad.length > 0) {
    throw new Error(`Forbidden entries found in ${path.basename(zipPath)}: ${bad.join(', ')}`);
  }

  // Content-level scan across all text/code/config assets inside the ZIP
  const needles = collectWorkspaceSecretNeedles();
  const textExtRe = /\.(js|cjs|mjs|json|html|css|md|txt|bat|sh|svg)$/i;
  for (const ent of entries) {
    if (!textExtRe.test(ent.name)) continue;
    const txt = ent.data.toString('utf8');
    if (ent.name.endsWith('secrets.enc.json') || ent.name.endsWith('master.key')) {
      throw new Error(`Forbidden secret file inside ${path.basename(zipPath)}: ${ent.name}`);
    }
    for (const n of needles) {
      if (txt.includes(n.text)) {
        throw new Error(`Secret content leak (${n.label}) in ${path.basename(zipPath)}::${ent.name}`);
      }
    }
    for (const pat of CONTENT_SECRET_RES) {
      if (pat.re.test(txt)) {
        throw new Error(`Secret pattern (${pat.label}) in ${path.basename(zipPath)}::${ent.name}`);
      }
    }
  }
  return entries.length;
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

function resolveGcc() {
  if (process.env.ZT_GCC && fs.existsSync(process.env.ZT_GCC)) {
    return process.env.ZT_GCC;
  }
  const exeName = process.platform === 'win32' ? 'gcc.exe' : 'gcc';
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, exeName);
    if (fs.existsSync(candidate)) return candidate;
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const wingetRoot = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetRoot)) {
      for (const ent of fs.readdirSync(wingetRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        if (!/winlibs|mingw/i.test(ent.name)) continue;
        const candidate = path.join(wingetRoot, ent.name, 'mingw64', 'bin', 'gcc.exe');
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('MinGW64 gcc not found in PATH (or set ZT_GCC env var). Use --prebuilt-only to build the cross-platform archive without Windows SEA .exe.');
}

function verifyCompressedExe(exePath, expectedTag) {
  const stat = fs.statSync(exePath);
  if (stat.size < 15 * 1024 * 1024 || stat.size >= 35 * 1024 * 1024) {
    throw new Error(`Unexpected compressed single-file EXE size: ${(stat.size / 1048576).toFixed(2)} MB (expected 15-35 MB)`);
  }
  const fd = fs.openSync(exePath, 'r');
  try {
    const mz = Buffer.alloc(2);
    fs.readSync(fd, mz, 0, 2, 0);
    if (mz.toString('ascii') !== 'MZ') {
      throw new Error(`Invalid Windows PE header in ${path.basename(exePath)}`);
    }
    const tail = Buffer.alloc(40);
    fs.readSync(fd, tail, 0, 40, stat.size - 40);
    const magic = tail.subarray(32, 40).toString('ascii');
    const tag = tail.subarray(24, 32).toString('ascii');
    if (magic !== 'ZTLZMS01') {
      throw new Error(`Invalid LZMS trailer magic in ${path.basename(exePath)}: ${magic}`);
    }
    if (tag !== expectedTag) {
      throw new Error(`Build tag mismatch in ${path.basename(exePath)}: ${tag} !== ${expectedTag}`);
    }
  } finally {
    fs.closeSync(fd);
  }
  return stat.size;
}

function verifySingleReactInPublicAssets(publicDir) {
  const assetsDir = path.join(publicDir, 'assets');
  if (!fs.existsSync(assetsDir)) {
    throw new Error(`Missing built frontend assets directory: ${assetsDir}`);
  }
  let reactRuntimeCount = 0;
  const matchedFiles = [];
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(assetsDir, name), 'utf8');
    const hits = text.match(/H:\s*null,A:\s*null,T:\s*null,S:\s*null/g);
    if (hits && hits.length > 0) {
      reactRuntimeCount += hits.length;
      matchedFiles.push(`${name}(${hits.length})`);
    }
  }
  if (reactRuntimeCount !== 1) {
    throw new Error(
      `Expected exactly 1 React runtime copy in api/public/assets/*.js, found ${reactRuntimeCount} [${matchedFiles.join(', ')}]. Rebuild web/ cleanly.`
    );
  }
}

function main() {
  ensureFreshWebBuild();
  verifySingleReactInPublicAssets(PUBLIC_DIR);
  mkdirp(RELEASE_DIR);
  const stageSeaDir = path.join(RELEASE_DIR, '_stage_sea');
  const stagePreParent = path.join(RELEASE_DIR, '_stage_prebuilt');
  rmrf(stageSeaDir);
  rmrf(stagePreParent);

  const winExe = path.join(RELEASE_DIR, `zhitiao-viewer-${VERSION}-win-x64.exe`);
  const legacyWinZip = path.join(RELEASE_DIR, `zhitiao-viewer-${VERSION}-win-x64.zip`);
  const preZip = path.join(RELEASE_DIR, `zhitiao-viewer-${VERSION}-prebuilt.zip`);
  const shouldBuildExe = !PREBUILT_ONLY && process.platform === 'win32';
  const builtAssets = [];
  const sumLines = [];

  if (shouldBuildExe) {
    // Remove legacy multi-file Windows zip for this version so release/ has only the single-file .exe
    rmrf(legacyWinZip);
    rmrf(winExe);

    console.log(`[release] Building Windows single-file EXE (${VERSION}) via Node SEA + native LZMS...`);
    const seaEntryPath = path.join(stageSeaDir, 'sea-main.cjs');
    const innerCoreExe = path.join(stageSeaDir, 'zhitiao-core.exe');
    const bundledModules = buildSeaEntryBundle(seaEntryPath);
    const publicAssets = collectPublicAssets(PUBLIC_DIR);
    const assetCount = Object.keys(publicAssets).length;

    const seaConfigPath = path.join(stageSeaDir, 'sea-config.json');
    const seaConfig = {
      main: seaEntryPath,
      output: innerCoreExe,
      disableExperimentalSEAWarning: true,
      useCodeCache: true,
      assets: publicAssets,
    };
    fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2) + '\n', 'utf8');

    execFileSync(process.execPath, ['--build-sea', seaConfigPath], { stdio: 'inherit' });
    const rawCoreBytes = verifyExeClean(innerCoreExe);
    const buildTag = sha256File(innerCoreExe).slice(0, 8);

    const gccPath = resolveGcc();
    const stubExePath = path.join(stageSeaDir, 'launcher-stub.exe');
    const packerExePath = path.join(stageSeaDir, 'lzms-pack.exe');
    const compCorePath = path.join(stageSeaDir, 'core.lzms');

    console.log('[release] Compiling Win32 LZMS launcher stub & packer...');
    execFileSync(
      gccPath,
      [
        '-O2',
        '-s',
        '-municode',
        '-static',
        '-finput-charset=UTF-8',
        '-fexec-charset=UTF-8',
        path.join(__dirname, 'win-launcher.c'),
        '-o',
        stubExePath,
      ],
      { stdio: 'inherit' }
    );
    execFileSync(
      gccPath,
      ['-O2', '-s', '-static', path.join(__dirname, 'lzms-pack.c'), '-o', packerExePath],
      { stdio: 'inherit' }
    );

    console.log('[release] Compressing Node SEA core with Windows native LZMS (64 MiB window)...');
    execFileSync(packerExePath, [innerCoreExe, compCorePath], { stdio: 'inherit' });

    const stubBuf = fs.readFileSync(stubExePath);
    const compBuf = fs.readFileSync(compCorePath);
    const trailer = Buffer.alloc(40);
    trailer.writeBigUInt64LE(BigInt(stubBuf.length), 0);
    trailer.writeBigUInt64LE(BigInt(compBuf.length), 8);
    trailer.writeBigUInt64LE(BigInt(rawCoreBytes), 16);
    trailer.write(buildTag, 24, 8, 'ascii');
    trailer.write('ZTLZMS01', 32, 8, 'ascii');

    fs.writeFileSync(winExe, Buffer.concat([stubBuf, compBuf, trailer]));
    const exeBytes = verifyCompressedExe(winExe, buildTag);
    sumLines.push(`${sha256File(winExe)}  ${path.basename(winExe)}`);
    builtAssets.push({
      name: path.basename(winExe),
      sizeMB: Number((exeBytes / 1048576).toFixed(2)),
      uncompressedCoreMB: Number((rawCoreBytes / 1048576).toFixed(2)),
      stubKB: Number((stubBuf.length / 1024).toFixed(1)),
      buildTag,
      bundledModules,
      embeddedPublicFiles: assetCount,
    });
  } else {
    console.log(`[release] Skipping Windows single-file EXE (${PREBUILT_ONLY ? '--prebuilt-only' : process.platform}).`);
  }

  console.log(`[release] Staging cross-platform prebuilt archive (${VERSION})...`);
  const stagePreApp = path.join(stagePreParent, 'zhitiao-viewer');
  stageCommonApp(stagePreApp);
  makePrebuiltLaunchers(stagePreApp);
  zipFolder(stagePreParent, preZip);
  const preEntries = verifyZipClean(preZip);
  sumLines.push(`${sha256File(preZip)}  ${path.basename(preZip)}`);

  const sumFile = path.join(RELEASE_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(sumFile, sumLines.join('\n') + '\n', 'utf8');
  builtAssets.push({
    name: path.basename(preZip),
    sizeKB: Math.round(fs.statSync(preZip).size / 1024),
    entries: preEntries,
  });
  builtAssets.push({
    name: path.basename(sumFile),
    bytes: fs.statSync(sumFile).size,
  });

  rmrf(stageSeaDir);
  rmrf(stagePreParent);

  console.log(
    JSON.stringify(
      {
        ok: true,
        version: VERSION,
        prebuiltOnly: !shouldBuildExe,
        nodeSeaRuntime: `${process.version} (${process.arch})`,
        assets: builtAssets,
      },
      null,
      2
    )
  );
}

main();
