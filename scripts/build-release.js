'use strict';
// Builds clean, leak-free standalone & prebuilt Release archives into release/
// Usage: node scripts/build-release.js [version]

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const API_DIR = path.join(ROOT, 'api');
const PUBLIC_DIR = path.join(API_DIR, 'public');
const RELEASE_DIR = path.join(ROOT, 'release');

const pkgVersion = JSON.parse(fs.readFileSync(path.join(API_DIR, 'package.json'), 'utf8')).version || '1.0.0';
const VERSION = (process.argv[2] || `v${pkgVersion}`).replace(/^v?/, 'v');

if (!fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
  console.error('Missing api/public/index.html — run "npm --prefix web run build" first.');
  process.exit(1);
}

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

function makeWinLaunchers(targetRoot, { bundledRuntime }) {
  const startBat = bundledRuntime
    ? [
        '@echo off',
        'chcp 65001 >nul',
        `title 纸条阅览器 ${VERSION}`,
        'cd /d "%~dp0api"',
        'echo ======================================================',
        `echo   纸条阅览器 ${VERSION}（免安装便携版）正在启动...`,
        'echo   首次启动会自动打开管理后台，请按窗口提示密码登录。',
        'echo   保持此窗口开启即可持续使用，关闭窗口即停止服务。',
        'echo ======================================================',
        'echo.',
        '"%~dp0runtime\\node.exe" --no-warnings "%~dp0api\\server.js" --open',
        'if errorlevel 1 (',
        '  echo.',
        '  echo [提示] 服务异常退出，请查看上方日志信息。',
        '  pause',
        ')',
        '',
      ].join('\n')
    : [
        '@echo off',
        'chcp 65001 >nul',
        `title 纸条阅览器 ${VERSION}`,
        'where node >nul 2>&1',
        'if errorlevel 1 (',
        '  echo [错误] 未检测到 Node.js，请先安装 Node.js 22+（https://nodejs.org/），',
        '  echo 或直接下载 GitHub Release 中的 win-x64 免安装独立版！',
        '  pause',
        '  exit /b 1',
        ')',
        'cd /d "%~dp0api"',
        'node --no-warnings "%~dp0api\\server.js" --open',
        'if errorlevel 1 pause',
        '',
      ].join('\n');

  writeUtf8(path.join(targetRoot, '启动纸条阅览器.bat'), startBat, { bom: false, crlf: true });

  if (bundledRuntime) {
    // Pure ASCII VBScript so wscript.exe works cleanly on every Windows locale
    const silentVbs = [
      'Set fso = CreateObject("Scripting.FileSystemObject")',
      'Set sh = CreateObject("WScript.Shell")',
      'baseDir = fso.GetParentFolderName(WScript.ScriptFullName)',
      'sh.CurrentDirectory = baseDir & "\\api"',
      'cmd = """" & baseDir & "\\runtime\\node.exe"" --no-warnings """ & baseDir & "\\api\\server.js"" --open"',
      'sh.Run cmd, 0, False',
      '',
    ].join('\n');
    writeUtf8(path.join(targetRoot, '后台静默启动.vbs'), silentVbs, { bom: false, crlf: true });

    const stopBat = [
      '@echo off',
      'chcp 65001 >nul',
      'set "BASE=%~dp0"',
      'powershell -NoProfile -Command "$b = [Environment]::GetEnvironmentVariable(\'BASE\'); $procs = Get-CimInstance Win32_Process -Filter \\"Name=\'node.exe\'\\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($b, [System.StringComparison]::OrdinalIgnoreCase) }; if ($procs) { $procs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; Write-Output (\'已停止 \' + $procs.Count + \' 个纸条阅览器后台进程。\') } else { Write-Output \'未检测到正在运行的本目录纸条阅览器后台进程。\' }"',
      'pause',
      '',
    ].join('\n');
    writeUtf8(path.join(targetRoot, '停止后台服务.bat'), stopBat, { bom: false, crlf: true });
  } else {
    const startSh = [
      '#!/usr/bin/env sh',
      'set -e',
      'DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"',
      'cd "$DIR/api"',
      'exec node --no-warnings "$DIR/api/server.js" --open',
      '',
    ].join('\n');
    writeUtf8(path.join(targetRoot, 'start.sh'), startSh, { bom: false, crlf: false });
  }

  const guide = [
    `纸条阅览器 ${VERSION} 使用说明`,
    '============================================================',
    '',
    '【重要前提】',
    '本项目仅作为你个人自有「作文纸条 VIP 付费会员」账号的本地/多端阅览器，',
    '不提供任何破解或免费解锁付费内容的功能。',
    '',
    '【快速启动】',
    bundledRuntime
      ? '1. 直接双击「启动纸条阅览器.bat」（无需安装 Node.js 或任何依赖）。'
      : '1. 请确保系统已安装 Node.js >= 22，然后双击「启动纸条阅览器.bat」或在终端运行 ./start.sh。',
    '2. 首次启动会自动弹出管理后台页面，并在黑框窗口与 api\\data\\ADMIN_BOOTSTRAP.txt',
    '   中输出初始管理员密码与访客口令。',
    '3. 登录管理后台 -> 进入「纸条账号管理」-> 使用手机号密码 / 短信验证码 / Token 登录你的 VIP 账号。',
    '4. 之后访问 http://127.0.0.1:8787 即可沉浸阅读、生成长图与导出离线归档。',
    ...(bundledRuntime
      ? [
          '',
          '【无黑框后台运行】',
          '- 双击「后台静默启动.vbs」可在后台静默启动并直接打开浏览器。',
          '- 需要退出后台进程时，双击「停止后台服务.bat」即可。',
        ]
      : []),
    '',
    '【数据与升级】',
    '- 所有配置、加密凭据与 SQLite 归档均保存在本目录 api\\data\\ 下。',
    '- 升级新版本时，保留 api\\data\\ 目录即可无缝继承所有归档与配置。',
    '- 如需更换端口（默认 8787），可在启动前设置环境变量 PORT=8788。',
    '',
  ].join('\n');
  writeUtf8(path.join(targetRoot, '使用说明.txt'), guide, { bom: true, crlf: true });
}

function zipFolder(stageParentDir, zipOutPath) {
  rmrf(zipOutPath);
  const ps = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${stageParentDir.replace(/'/g, "''")}', '${zipOutPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`,
  ].join(' ');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
}

function verifyZipClean(zipPath) {
  const ps = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
    `$z = [System.IO.Compression.ZipFile]::OpenRead('${zipPath.replace(/'/g, "''")}');`,
    '$names = $z.Entries | ForEach-Object { $_.FullName };',
    '$z.Dispose();',
    '$names -join "`n"',
  ].join(' ');
  const entries = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8' })
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const forbidden = [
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
  const bad = entries.filter((e) => forbidden.some((re) => re.test(e)));
  if (bad.length > 0) {
    throw new Error(`Forbidden entries found in ${path.basename(zipPath)}: ${bad.join(', ')}`);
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

function main() {
  mkdirp(RELEASE_DIR);
  const stageWinParent = path.join(RELEASE_DIR, '_stage_win');
  const stagePreParent = path.join(RELEASE_DIR, '_stage_prebuilt');
  rmrf(stageWinParent);
  rmrf(stagePreParent);

  const stageWinApp = path.join(stageWinParent, 'zhitiao-viewer');
  const stagePreApp = path.join(stagePreParent, 'zhitiao-viewer');

  console.log(`[release] Staging ${VERSION}...`);
  stageCommonApp(stageWinApp);
  copyFile(process.execPath, path.join(stageWinApp, 'runtime', 'node.exe'));
  makeWinLaunchers(stageWinApp, { bundledRuntime: true });

  stageCommonApp(stagePreApp);
  makeWinLaunchers(stagePreApp, { bundledRuntime: false });

  const winZip = path.join(RELEASE_DIR, `zhitiao-viewer-${VERSION}-win-x64.zip`);
  const preZip = path.join(RELEASE_DIR, `zhitiao-viewer-${VERSION}-prebuilt.zip`);

  console.log('[release] Compressing archives...');
  zipFolder(stageWinParent, winZip);
  zipFolder(stagePreParent, preZip);

  const winEntries = verifyZipClean(winZip);
  const preEntries = verifyZipClean(preZip);

  const sums = [
    `${sha256File(winZip)}  ${path.basename(winZip)}`,
    `${sha256File(preZip)}  ${path.basename(preZip)}`,
  ].join('\n') + '\n';
  const sumFile = path.join(RELEASE_DIR, 'SHA256SUMS.txt');
  fs.writeFileSync(sumFile, sums, 'utf8');

  rmrf(stageWinParent);
  rmrf(stagePreParent);

  console.log(JSON.stringify({
    ok: true,
    version: VERSION,
    nodeBundled: `${process.version} (${process.arch})`,
    assets: [
      { name: path.basename(winZip), sizeMB: Number((fs.statSync(winZip).size / 1048576).toFixed(2)), entries: winEntries },
      { name: path.basename(preZip), sizeKB: Math.round(fs.statSync(preZip).size / 1024), entries: preEntries },
      { name: path.basename(sumFile), bytes: fs.statSync(sumFile).size },
    ],
  }, null, 2));
}

main();
