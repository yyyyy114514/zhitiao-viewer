'use strict';
// Comprehensive automated API, security, sanitization, gate, offline, and ZIP download self-test.
// Usage: node selftest.js [baseUrl]

const http = require('http');
const fs = require('fs');
const path = require('path');
const { SENSITIVE_KEYS, normalizeZhitiaoHttps } = require('./lib/sanitizer');
const { stripEssayAnnotations, buildMarkdown, buildStandaloneHtml } = require('./lib/html2text');

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const ROOT = __dirname;
const results = [];

function req(reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve) => {
    const u = new URL(reqPath, BASE);
    const payload = body != null ? Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8') : null;
    const h = { ...headers };
    if (payload && !h['content-type']) h['content-type'] = 'application/json';
    if (payload) h['content-length'] = payload.length;
    const r = http.request(
      { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: h, timeout: 45000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, buffer: buf, text: buf.toString('utf8') });
        });
      }
    );
    r.on('error', (e) => resolve({ status: 0, error: e.message, buffer: Buffer.alloc(0), text: '' }));
    r.on('timeout', () => r.destroy(new Error('timeout')));
    if (payload) r.write(payload);
    r.end();
  });
}

function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

function findSensitiveKeys(obj, trail = '', found = []) {
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => findSensitiveKeys(v, `${trail}[${i}]`, found));
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(k)) found.push(trail ? `${trail}.${k}` : k);
    else if (v && typeof v === 'object') findSensitiveKeys(v, trail ? `${trail}.${k}` : k, found);
  }
  return found;
}

function parseBootstrapFile() {
  const f = path.join(ROOT, 'data', 'ADMIN_BOOTSTRAP.txt');
  const out = {};
  if (!fs.existsSync(f)) return out;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.+)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

(async () => {
  // 1. Stealth legacy route blocking & anti-fingerprinting
  for (const legacyPath of ['/me', '/health', '/auth/status', '/p?path=/api/user/web/getUserInfo', '/throttle', '/capabilities']) {
    const r = await req(legacyPath);
    const noLeak = !/zhitiao-readonly-api|eyJ0eXAi|encryptUserId/i.test(r.text);
    check(`Stealth block ${legacyPath}`, r.status === 404 && noLeak, `HTTP ${r.status}`);
  }

  // 2. Encrypted Vault & Zero Plaintext Credentials on Disk
  const vaultFile = path.join(ROOT, 'data', 'secrets.enc.json');
  const legacyCfgText = fs.existsSync(path.join(ROOT, 'config.json')) ? fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8') : '';
  const legacyAuthText = fs.existsSync(path.join(ROOT, 'auth-state.json')) ? fs.readFileSync(path.join(ROOT, 'auth-state.json'), 'utf8') : '';
  check('Encrypted vault exists', fs.existsSync(vaultFile), vaultFile);
  check('No plaintext JWT/password in legacy config/auth-state', !/eyJ0eXAi/.test(legacyCfgText) && !/"password"\s*:/i.test(legacyAuthText));

  // 3. Compiled frontend bundle contains zero secret admin path / JWT + verifies lazy code splitting
  const assetsDir = path.join(ROOT, 'public', 'assets');
  let bundleClean = true;
  let hasAdminChunk = false;
  if (fs.existsSync(assetsDir)) {
    for (const f of fs.readdirSync(assetsDir).filter((x) => x.endsWith('.js'))) {
      if (/AdminPage/i.test(f)) hasAdminChunk = true;
      const content = fs.readFileSync(path.join(assetsDir, f), 'utf8');
      if (/_zt_admin_|eyJ0eXAi/.test(content)) bundleClean = false;
    }
  }
  check('Frontend JS bundle leaks zero adminPath or JWT', bundleClean);
  check('Code-splitting isolates AdminPage into lazy chunk', hasAdminChunk);

  // 4. Public ping & bootstrap
  const ping = await req('/api/v1/ping');
  check('GET /api/v1/ping minimal', ping.status === 200 && ping.text === '{"ok":true}', ping.text);

  const boot = await req('/api/v1/bootstrap');
  const bootJ = JSON.parse(boot.text || '{}');
  check(
    'GET /api/v1/bootstrap clean',
    boot.status === 200 && bootJ.exposure && !bootJ.adminPath && !bootJ.uid && !bootJ.visitorPasscode && bootJ.archiveTotal === undefined,
    `gate=${bootJ.gateMode} grade=${bootJ.defaultGrade}`
  );

  // 5. Public content endpoints & response sanitization audit
  const publicChecks = [
    ['/api/v1/daily', (j) => Array.isArray(j.scheduleList) && j.scheduleList.length > 0],
    ['/api/v1/article/24793', (j) => Boolean(j.title && j.contentHtml && j.text)],
    ['/api/v1/post/19575285', (j) => Boolean(j.id && Array.isArray(j.images) && j.images.length > 0)],
    ['/api/v1/topic/1', (j) => Boolean(j.topic && j.aiAnalysis && j.aiExample)],
    ['/api/v1/fanwen?filter=2&page=1', (j) => Boolean(j.pageData && Array.isArray(j.pageData.list) && j.pageData.list.length > 0)],
    ['/api/v1/discover', (j) => Boolean(j.searchPage && Array.isArray(j.materialTabs))],
    ['/api/v1/search3?word=' + encodeURIComponent('中考') + '&type=2', (j) => Array.isArray(j.list) && j.list.length > 0],
    ['/api/v1/posts/search?word=' + encodeURIComponent('中考'), (j) => Array.isArray(j.list) && j.list.length > 0],
    ['/api/v1/collections/1048', (j) => Boolean(j.id && j.name)],
    ['/api/v1/collections/1048/contents?page=1', (j) => Array.isArray(j.list) && j.list.length > 0],
    ['/api/v1/monthly/list?grade=2', (j) => Array.isArray(j.list) && j.list.length > 0],
    ['/api/v1/monthly/97', (j) => Array.isArray(j.contentList) && j.contentList.length > 0],
    ['/api/v1/plans', (j) => Array.isArray(j.stagePlanList) && j.stagePlanList.length > 0],
    ['/api/v1/learning-guide?month=2026-12', (j) => Array.isArray(j.dateList)],
    ['/api/v1/flashcards', (j) => Array.isArray(j) && j.length > 0],
  ];

  for (const [ep, validator] of publicChecks) {
    const r = await req(ep);
    let j = null;
    try { j = JSON.parse(r.text); } catch {}
    const leaks = j ? findSensitiveKeys(j) : ['parse_fail'];
    const ok = r.status === 200 && j && validator(j) && leaks.length === 0;
    check(`GET ${ep} (valid + 0 sensitive keys)`, ok, leaks.length ? `LEAKS: ${leaks.slice(0, 5).join(', ')}` : `HTTP 200`);
  }

  // 6. Official Audio Endpoint
  const aud = await req('/api/v1/article/24793/audio');
  const audJ = JSON.parse(aud.text || '{}');
  check(
    'GET /api/v1/article/24793/audio (official MP3, no UID)',
    aud.status === 200 && audJ.available === true && /music-bscdn\.zuowenzhitiao\.com/.test(audJ.url || '') && !/userId=|encryptUserId=/i.test(audJ.url || ''),
    audJ.available ? `duration=${audJ.duration}s` : aud.text.slice(0, 80)
  );

  // 7. Single-item downloads
  for (const fmt of ['md', 'txt', 'html']) {
    const d = await req(`/api/v1/article/24793/download?format=${fmt}`);
    check(`GET /api/v1/article/24793/download?format=${fmt}`, d.status === 200 && d.buffer.length > 500, `${d.buffer.length} bytes`);
  }
  const td = await req('/api/v1/topic/1/download?format=md');
  check('GET /api/v1/topic/1/download?format=md', td.status === 200 && td.text.includes('智能解析'), `${td.buffer.length} bytes`);

  // 8. Async Batch ZIP Job (with images)
  const jobCreate = await req('/api/v1/download-jobs', {
    method: 'POST',
    body: {
      scope: 'basket',
      title: '自测合辑',
      items: [
        { kind: 'article', id: '24793' },
        { kind: 'post', id: '19575285' },
        { kind: 'topic', id: '1' },
      ],
      formats: ['md', 'html'],
      includeImages: true,
    },
  });
  const jobCreateJ = JSON.parse(jobCreate.text || '{}');
  let zipOk = false;
  let zipDetail = '';
  if (jobCreate.status === 202 && jobCreateJ.jobId) {
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const st = await req(`/api/v1/download-jobs/${jobCreateJ.jobId}`);
      const stJ = JSON.parse(st.text || '{}');
      if (stJ.status === 'done') {
        const zf = await req(`/api/v1/download-jobs/${jobCreateJ.jobId}/file`);
        const isPkZip = zf.buffer.length > 4 && zf.buffer[0] === 0x50 && zf.buffer[1] === 0x4b && zf.buffer[2] === 0x03 && zf.buffer[3] === 0x04;
        zipOk = zf.status === 200 && isPkZip && zf.buffer.length > 5000;
        zipDetail = `PKZIP ${zf.buffer.length} bytes (${stJ.filename})`;
        break;
      }
      if (stJ.status === 'error') {
        zipDetail = 'job error: ' + stJ.error;
        break;
      }
    }
  }
  check('Async batch ZIP job (MD + HTML + Images)', zipOk, zipDetail);

  // 9. Public Feature, Speed, Tunnel, Calendar, Grade, Annotation, Infinite-Scroll & Link Checks
  const rootHtml = await req('/');
  const hasInlineBoot = rootHtml.text.includes('window.__ZT_BOOTSTRAP__=');
  const htmlNoLeaks =
    !rootHtml.text.includes('__ZT_ADMIN_BASE__') &&
    !rootHtml.text.includes('eyJ0eXAi') &&
    !rootHtml.text.includes('visitorPasscode');
  check(
    'Zero-RTT SSR inlines window.__ZT_BOOTSTRAP__ with zero credential/adminPath leak',
    rootHtml.status === 200 && hasInlineBoot && htmlNoLeaks
  );

  // Combined /api/v1/home-init + SWR < 50ms repeat hit
  const hi1 = await req('/api/v1/home-init');
  const hi1J = JSON.parse(hi1.text || '{}');
  const t0 = Date.now();
  const hi2 = await req('/api/v1/home-init');
  const swrMs = Date.now() - t0;
  check(
    'GET /api/v1/home-init returns daily+extracts+hot & SWR cached repeat < 50ms',
    hi1.status === 200 && hi2.status === 200 && Boolean(hi1J.daily && Array.isArray(hi1J.extracts)) && swrMs < 50,
    `swrRepeat=${swrMs}ms`
  );

  // Home infinite stream (/api/v1/daily/stream?page=2)
  const ds2 = await req('/api/v1/daily/stream?page=2&size=12');
  const ds2J = JSON.parse(ds2.text || '{}');
  check(
    'GET /api/v1/daily/stream?page=2 returns deduped continuation stream',
    ds2.status === 200 && Array.isArray(ds2J.list) && ds2J.list.length > 0 && ds2J.hasMore === true,
    `items=${(ds2J.list || []).length} hasMore=${ds2J.hasMore}`
  );

  // Discover infinite illustrated feed (featured p1 + p2)
  const df1 = await req('/api/v1/discover/feed?channel=featured&page=1&size=18&grade=2');
  const df1J = JSON.parse(df1.text || '{}');
  const df1Covers = (df1J.list || []).filter((a) => Boolean(a && a.coverPic)).length;
  const df2 = await req('/api/v1/discover/feed?channel=featured&page=2&size=18&grade=2');
  const df2J = JSON.parse(df2.text || '{}');
  check(
    'GET /api/v1/discover/feed featured p1 & p2 return rich illustrated paginated feed',
    df1.status === 200 && df2.status === 200 && (df1J.list || []).length >= 12 && df1Covers >= 10 && (df2J.list || []).length > 0,
    `p1=${(df1J.list || []).length} (covers=${df1Covers}) p2=${(df2J.list || []).length}`
  );

  // Linked quote_block reference article (encoded ID TWpRMU16TT0 -> 24533)
  const linkedArt = await req('/api/v1/article/TWpRMU16TT0');
  const linkedJ = JSON.parse(linkedArt.text || '{}');
  check(
    'GET /api/v1/article/TWpRMU16TT0 resolves encoded reference card link',
    linkedArt.status === 200 && Boolean(linkedJ.title && linkedJ.contentHtml),
    linkedJ.title ? linkedJ.title.slice(0, 32) : `HTTP ${linkedArt.status}`
  );

  // Tunnel HTTPS image upgrade + media-proxy ETag / 304
  const upgraded = normalizeZhitiaoHttps('http://zt-cdn.zuowenzhitiao.com/article-cover/2020-04-03/40e2668dfb0242f0a2eaf3d6e0676cc2.png');
  check('normalizeZhitiaoHttps upgrades http://zt-cdn -> https://', upgraded.startsWith('https://zt-cdn.zuowenzhitiao.com/'), upgraded);
  const mp1 = await req('/api/v1/media-proxy?url=' + encodeURIComponent('http://zt-cdn.zuowenzhitiao.com/article-cover/2020-04-03/40e2668dfb0242f0a2eaf3d6e0676cc2.png'));
  const mpEtag = mp1.headers['etag'] || '';
  const mp304 = mpEtag ? await req('/api/v1/media-proxy?url=' + encodeURIComponent('https://zt-cdn.zuowenzhitiao.com/article-cover/2020-04-03/40e2668dfb0242f0a2eaf3d6e0676cc2.png'), { headers: { 'if-none-match': mpEtag } }) : { status: 0 };
  check(
    'CF Tunnel media-proxy: 200 + ETag + 304 Not Modified on If-None-Match',
    mp1.status === 200 && Boolean(mpEtag) && mp304.status === 304,
    `s1=${mp1.status} etag=${mpEtag} s304=${mp304.status}`
  );

  // Open mode Cache-Control + ETag/304 on /api/v1/daily
  const openDailyPub = await req('/api/v1/daily');
  const openEtagPub = openDailyPub.headers['etag'] || '';
  const open304Pub = openEtagPub ? await req('/api/v1/daily', { headers: { 'if-none-match': openEtagPub } }) : { status: 0 };
  check(
    'ETag & 304 Not Modified on /api/v1/daily',
    openDailyPub.status === 200 && Boolean(openEtagPub) && open304Pub.status === 304,
    `cc=${openDailyPub.headers['cache-control']} 304=${open304Pub.status}`
  );

  // Past-date home calendar endpoint (/api/v1/daily/by-date)
  const pastDay = await req('/api/v1/daily/by-date?date=2026-11-23');
  const pastDayJ = JSON.parse(pastDay.text || '{}');
  check(
    'GET /api/v1/daily/by-date?date=2026-11-23 returns historical articles',
    pastDay.status === 200 && Boolean(pastDayJ.themeArticle || (pastDayJ.hotArticleList && pastDayJ.hotArticleList.length)),
    `HTTP ${pastDay.status} total=${pastDayJ.totalCount || 0}`
  );

  // Stateless grade switching across fanwen grades 1 / 2 / 3
  const [fw1, fw2, fw3] = await Promise.all([
    req('/api/v1/fanwen?grade=1&page=1'),
    req('/api/v1/fanwen?grade=2&page=1'),
    req('/api/v1/fanwen?grade=3&page=1'),
  ]);
  const fw1L = (JSON.parse(fw1.text || '{}').pageData || {}).list || [];
  const fw2L = (JSON.parse(fw2.text || '{}').pageData || {}).list || [];
  const fw3L = (JSON.parse(fw3.text || '{}').pageData || {}).list || [];
  check(
    'Grade switching /api/v1/fanwen works for grades 1 / 2 / 3',
    fw1.status === 200 && fw2.status === 200 && fw3.status === 200 && fw1L.length > 0 && fw2L.length > 0 && fw3L.length > 0,
    `g1=${fw1L.length} g2=${fw2L.length} g3=${fw3L.length}`
  );

  // Model essay 23532 keeps TextRemarks in reader JSON but strips them cleanly in downloads
  const art23532 = await req('/api/v1/article/23532');
  const art23532J = JSON.parse(art23532.text || '{}');
  const hasReaderNotes = /TextRemarks|pic_article_notes_/.test(art23532J.contentHtml || '');
  const cleanMd = buildMarkdown(art23532J, art23532J.contentHtml || '');
  const cleanHtml = buildStandaloneHtml([{ kind: 'article', data: art23532J }], { title: art23532J.title });
  const dlClean = !/TextRemarks|pic_article_notes_/.test(cleanMd) && !/TextRemarks|pic_article_notes_/.test(cleanHtml) && !/TextRemarks|pic_article_notes_/.test(stripEssayAnnotations(art23532J.contentHtml || ''));
  check(
    'Model essay 23532 retains TextRemarks for reader & strips cleanly in MD/HTML downloads',
    art23532.status === 200 && hasReaderNotes && dlClean,
    `readerNotes=${hasReaderNotes} dlClean=${dlClean}`
  );

  // Exposure isolation default check
  const favBlockedPub = await req('/api/v1/self/favorites');
  check('Exposure isolation: /api/v1/self/favorites blocked (403) in shared_readonly', favBlockedPub.status === 403, `HTTP ${favBlockedPub.status}`);

  // 10. Admin Auth, Dynamic Injection, Gate Modes, Localhost Anti-CF-Spoof, Offline Zero-Upstream (when bootstrap/env password matches)
  const bs = parseBootstrapFile();
  const adminPath = process.env.ZT_ADMIN_PATH || bs.ADMIN_PATH;
  const adminPassword = process.env.ZT_ADMIN_PASSWORD || bs.ADMIN_PASSWORD;
  if (adminPath && adminPassword) {
    const loginRes = await req('/api/admin/login', { method: 'POST', body: { password: adminPassword } });
    const loginJ = JSON.parse(loginRes.text || '{}');
    const adminToken = loginJ.token || '';
    if (loginRes.status === 401 && !process.env.ZT_ADMIN_PASSWORD) {
      console.log('SKIP  Admin mutation suite — custom admin credentials configured (set ZT_ADMIN_PATH & ZT_ADMIN_PASSWORD to run)');
    } else {
      const admHtml = await req(adminPath);
      check(
        'Dynamic Admin HTML injection (hidden on /, present on secret path)',
        !rootHtml.text.includes('__ZT_ADMIN_BASE__') && admHtml.text.includes('__ZT_ADMIN_BASE__')
      );
      check('POST /api/admin/login', loginRes.status === 200 && Boolean(adminToken));
    }

    if (adminToken) {
      const ah = { 'x-admin-token': adminToken };

      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { exposure: { owner_cloud_favorites: true } } });
      const favAllowed = await req('/api/v1/self/favorites');
      check('Exposure isolation: /api/v1/self/favorites allowed (200) when enabled', favAllowed.status === 200, `HTTP ${favAllowed.status}`);
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { exposureProfile: 'shared_readonly' } });

      // Gate Mode: passcode
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'passcode' } });
      const gate401 = await req('/api/v1/daily');
      const unlockP = await req('/api/v1/gate/unlock', { method: 'POST', body: { passcode: bs.VISITOR_PASSCODE } });
      const unlockPJ = JSON.parse(unlockP.text || '{}');
      const afterP = await req('/api/v1/daily', { headers: { 'x-visitor-token': unlockPJ.token || '' } });
      check('Visitor Gate: passcode mode (401 -> unlock -> 200)', gate401.status === 401 && unlockP.status === 200 && afterP.status === 200);

      // Gate Mode: invite code
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'invite' } });
      const testCode = 'SELFTEST_' + Math.random().toString(36).slice(2, 6).toUpperCase();
      await req('/api/admin/invites', { method: 'POST', headers: ah, body: { code: testCode, note: 'selftest', maxUses: 5 } });
      const inv401 = await req('/api/v1/daily');
      const unlockI = await req('/api/v1/gate/unlock', { method: 'POST', body: { inviteCode: testCode } });
      const unlockIJ = JSON.parse(unlockI.text || '{}');
      const afterI = await req('/api/v1/daily', { headers: { 'x-visitor-token': unlockIJ.token || '' } });
      await req(`/api/admin/invites/${testCode}`, { method: 'DELETE', headers: ah });
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'open' } });
      check('Visitor Gate: invite mode (401 -> unlock -> 200)', inv401.status === 401 && unlockI.status === 200 && afterI.status === 200);

      // Anti-CF-Spoof check in localhost_only admin mode
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { adminAccessMode: 'localhost_only' } });
      const cfSpoof = await req('/api/admin/overview', { headers: { ...ah, 'cf-connecting-ip': '203.0.113.5' } });
      const realLocal = await req('/api/admin/overview', { headers: ah });
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { adminAccessMode: 'public_stealth' } });
      check(
        'CF Tunnel anti-spoof: localhost_only rejects CF-Connecting-IP (403) & allows genuine local (200)',
        cfSpoof.status === 403 && realLocal.status === 200,
        `cf=${cfSpoof.status} local=${realLocal.status}`
      );

      // Zero-Upstream offlineOnly mode check
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { offlineOnly: true } });
      const beforeOv = JSON.parse((await req('/api/admin/overview', { headers: ah })).text || '{}');
      const reqBefore = beforeOv.throttle?.totalRequests || 0;
      const offArt = await req('/api/v1/article/24793');
      const offSearch = await req('/api/v1/archive/search?q=' + encodeURIComponent('中考'));
      const afterOv = JSON.parse((await req('/api/admin/overview', { headers: ah })).text || '{}');
      const reqAfter = afterOv.throttle?.totalRequests || 0;
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { offlineOnly: false } });
      check(
        'Offline-only mode serves archived content with ZERO upstream requests',
        offArt.status === 200 && offSearch.status === 200 && reqAfter === reqBefore,
        `upstream delta=${reqAfter - reqBefore}`
      );

      // Gate-aware Cache-Control (open -> public; passcode -> private)
      const openDaily = await req('/api/v1/daily');
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'passcode' } });
      const uP = JSON.parse((await req('/api/v1/gate/unlock', { method: 'POST', body: { passcode: bs.VISITOR_PASSCODE } })).text || '{}');
      const gatedDaily = await req('/api/v1/daily', { headers: { 'x-visitor-token': uP.token || '' } });
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'open' } });
      check(
        'Gate-aware Cache-Control (open public vs gated private)',
        String(openDaily.headers['cache-control'] || '').includes('public') &&
          String(gatedDaily.headers['cache-control'] || '').includes('private')
      );

      // Admin save-profile (non-destructive deviceProfile save)
      const saveProf = await req('/api/admin/zt-auth/save-profile', {
        method: 'POST',
        headers: ah,
        body: { specialVersion: '0x26040940', probe: false },
      });
      check('POST /api/admin/zt-auth/save-profile succeeds', saveProf.status === 200 && JSON.parse(saveProf.text || '{}').ok === true);

      // Admin local zero-upstream archive import + one-click full ZIP export
      const impRes = await req('/api/admin/archive/import-local', { method: 'POST', headers: ah });
      const impJ = JSON.parse(impRes.text || '{}');
      check('POST /api/admin/archive/import-local imports local docs (0 upstream)', impRes.status === 200 && impJ.ok === true && Number(impJ.total || 0) >= 50, `imported=${impJ.imported} total=${impJ.total}`);

      const expCreate = await req('/api/admin/archive/export', { method: 'POST', headers: ah, body: { formats: ['md', 'jsonl'], includeCachedImages: false } });
      const expCreateJ = JSON.parse(expCreate.text || '{}');
      let expDone = false;
      let expZipOk = false;
      if (expCreateJ.jobId) {
        for (let i = 0; i < 30; i++) {
          await new Promise((r) => setTimeout(r, 300));
          const st = JSON.parse((await req(`/api/admin/archive/export/${expCreateJ.jobId}`, { headers: ah })).text || '{}');
          if (st.status === 'done') { expDone = true; break; }
          if (st.status === 'error') break;
        }
        if (expDone) {
          const zf = await req(`/api/admin/archive/export/${expCreateJ.jobId}/file`, { headers: ah });
          expZipOk = zf.status === 200 && zf.buffer.length > 200 && zf.buffer[0] === 0x50 && zf.buffer[1] === 0x4b;
        }
      }
      check('POST /api/admin/archive/export produces valid PKZIP archive', expDone && expZipOk, `job=${expCreateJ.jobId}`);

      // Scheduled cache stats & manual cleanup endpoint
      const cStats = await req('/api/admin/cache/stats', { headers: ah });
      const cClean = await req('/api/admin/cache/cleanup', { method: 'POST', headers: ah, body: { purgeAllMedia: false, purgeAllFeed: false } });
      const cCleanJ = JSON.parse(cClean.text || '{}');
      check(
        'GET /api/admin/cache/stats & POST /api/admin/cache/cleanup succeed',
        cStats.status === 200 && cClean.status === 200 && cCleanJ.ok === true && Boolean(cCleanJ.storage),
        `freed=${cCleanJ.freedBytes}`
      );
    }
  } else {
    check('Admin bootstrap credentials loaded', false, 'Missing api/data/ADMIN_BOOTSTRAP.txt');
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${results.length})`);
  process.exit(failed > 0 ? 1 : 0);
})();
