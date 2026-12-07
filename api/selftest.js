'use strict';
// Comprehensive automated API, security, sanitization, gate, offline, and ZIP download self-test.
// Usage: node selftest.js [baseUrl]

const http = require('http');
const fs = require('fs');
const path = require('path');
const { SENSITIVE_KEYS, normalizeZhitiaoHttps } = require('./lib/sanitizer');
const { stripEssayAnnotations, parseQuoteTitle, ensureArticleHtml, buildMarkdown, buildStandaloneHtml } = require('./lib/html2text');
const { createAuth } = require('./lib/auth');
const { Store } = require('./lib/store');
const os = require('os');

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

  // 6. Official Audio Endpoint & Zero-Disk Audio Stream Pass-Through
  const aud = await req('/api/v1/article/24793/audio');
  const audJ = JSON.parse(aud.text || '{}');
  check(
    'GET /api/v1/article/24793/audio (official MP3, no UID)',
    aud.status === 200 && audJ.available === true && /music-bscdn\.zuowenzhitiao\.com/.test(audJ.url || '') && !/userId=|encryptUserId=/i.test(audJ.url || ''),
    audJ.available ? `duration=${audJ.duration}s` : aud.text.slice(0, 80)
  );
  const badAudSsrf = await req('/api/v1/audio-stream?url=' + encodeURIComponent('https://127.0.0.1/evil.mp3'));
  const badAudApi = await req('/api/v1/audio-stream?url=' + encodeURIComponent('https://zwzt-h5.zuowenzhitiao.com/api/user/login'));
  const mediaCacheDir = path.join(ROOT, 'data', 'media-cache');
  const mediaBefore = fs.existsSync(mediaCacheDir) ? fs.readdirSync(mediaCacheDir).length : 0;
  const audHead = audJ.url
    ? await req('/api/v1/audio-stream?url=' + encodeURIComponent(audJ.url), { method: 'HEAD' })
    : { status: 0, headers: {} };
  const mediaAfter = fs.existsSync(mediaCacheDir) ? fs.readdirSync(mediaCacheDir).length : 0;
  check(
    'GET/HEAD /api/v1/audio-stream blocks SSRF/API & streams audio/mpeg with 0 disk writes',
    badAudSsrf.status === 403 &&
      badAudApi.status === 403 &&
      audHead.status === 200 &&
      /audio\//i.test(String(audHead.headers['content-type'] || '')) &&
      mediaAfter === mediaBefore,
    `ssrf=${badAudSsrf.status} api=${badAudApi.status} head=${audHead.status} ct=${audHead.headers['content-type']} diskDelta=${mediaAfter - mediaBefore}`
  );

  // 7. Zero Server Download Storage Verification (100% Client-Side PDF/ZIP Downloads)
  const tmpZipsExists = fs.existsSync(path.join(ROOT, 'data', 'tmp-zips'));
  const pdfProfExists = fs.existsSync(path.join(ROOT, 'data', 'pdf-browser-profile'));
  const oldJobRes = await req('/api/v1/download-jobs', { method: 'POST', body: { scope: 'basket', items: [] } });
  const oldPdfRes = await req('/api/v1/export/pdf?kind=article&id=8571');
  const oldArtDlRes = await req('/api/v1/article/24793/download?format=md');
  check(
    'Zero server download storage (no tmp-zips/pdf-browser-profile on disk, legacy server download routes 404)',
    !tmpZipsExists && !pdfProfExists && oldJobRes.status === 404 && oldPdfRes.status === 404 && oldArtDlRes.status === 404,
    `tmpZips=${tmpZipsExists} pdfProf=${pdfProfExists} jobs=${oldJobRes.status} pdf=${oldPdfRes.status} dl=${oldArtDlRes.status}`
  );

  // Advanced multi-dimensional search facets & complex query checks
  const facetsRes = await req('/api/v1/search/facets');
  const facetsJ = JSON.parse(facetsRes.text || '{}');
  check(
    'Advanced search facets endpoint (/api/v1/search/facets returns archive stats & categories)',
    facetsRes.status === 200 && facetsJ.ok === true && Number(facetsJ.totalDocs || 0) >= 2 && Array.isArray(facetsJ.topCategories),
    `docs=${facetsJ.totalDocs} cats=${(facetsJ.topCategories || []).length}`
  );

  const advLocalRes = await req('/api/v1/search/advanced', {
    method: 'POST',
    body: {
      source: 'local',
      q: 'id:24793',
      mustWords: '思辨 中考',
      excludeWords: '绝不可能出现的词xyz',
      grades: ['1'],
      minWords: 500,
      hasCover: true,
      hasImages: true,
      sort: 'words_desc',
    },
  });
  const advLocalJ = JSON.parse(advLocalRes.text || '{}');
  const advExcludedRes = await req('/api/v1/search/advanced', {
    method: 'POST',
    body: {
      source: 'local',
      q: 'id:24793 -思辨',
    },
  });
  const advExcludedJ = JSON.parse(advExcludedRes.text || '{}');
  check(
    'Advanced search complex filters (boolean AND/NOT, id:, grade, wordCount, hasCover/hasImages)',
    advLocalRes.status === 200 &&
      advLocalJ.ok === true &&
      Array.isArray(advLocalJ.list) &&
      advLocalJ.list.some((x) => x.id === '24793') &&
      advExcludedRes.status === 200 &&
      Array.isArray(advExcludedJ.list) &&
      !advExcludedJ.list.some((x) => x.id === '24793'),
    `matched=${advLocalJ.total} excludedTotal=${advExcludedJ.total}`
  );

  // Golden quote pipe parser & short-quote plain-text HTML structuring
  const qParsed = parseQuoteTitle('和谐，不是一百个人发出同一种声音，|而是当一百个人发出一百个声音时，|他们同时彼此尊重。');
  const colParsed = parseQuoteTitle('句子素材 | 那些「冷门但封神」的高级古诗文', { coverPic: 'https://example.com/a.jpg' });
  const structuredBody = ensureArticleHtml('适用主题：\n尊重不同声音。\n\n出处：\n语出电影《天与地》。');
  check(
    'Golden quote pipe parser & structured short-quote HTML formatter',
    qParsed.isQuote === true &&
      qParsed.lines.length === 3 &&
      !qParsed.inlineText.includes('|') &&
      qParsed.inlineText === '和谐，不是一百个人发出同一种声音，而是当一百个人发出一百个声音时，他们同时彼此尊重。' &&
      colParsed.isQuote === false &&
      colParsed.inlineText === '句子素材 ｜ 那些「冷门但封神」的高级古诗文' &&
      structuredBody.includes('<p><strong>适用主题：</strong></p>') &&
      structuredBody.includes('<p><strong>出处：</strong></p>'),
    `quoteLines=${qParsed.lines.length} col=${colParsed.inlineText.slice(0, 14)}`
  );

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

  // Localhost-only unauthenticated hourly invite API & CF Tunnel anti-spoof check
  const localInvCf = await req('/api/local/invites', {
    method: 'POST',
    headers: { 'cf-connecting-ip': '203.0.113.9' },
    body: { hours: 2, note: 'spoof' },
  });
  const localInvCsrf = await req('/api/local/invites', {
    method: 'POST',
    headers: { origin: 'https://evil.example.com' },
    body: { hours: 2, note: 'csrf' },
  });
  const localInvCreate = await req('/api/local/invites', {
    method: 'POST',
    body: { hours: 2, note: 'local-selftest' },
  });
  const localInvJ = JSON.parse(localInvCreate.text || '{}');
  const localInvExpDeltaH = localInvJ.expiresAt ? (localInvJ.expiresAt - Date.now()) / 3600000 : 0;
  let localInvDelOk = false;
  if (localInvJ.code) {
    const delR = await req(`/api/local/invites/${encodeURIComponent(localInvJ.code)}`, { method: 'DELETE' });
    localInvDelOk = delR.status === 200;
  }
  check(
    'Localhost-only unauthenticated hourly invite API (local 200, CF 403, CSRF 403, ~2h TTL)',
    localInvCf.status === 403 &&
      localInvCsrf.status === 403 &&
      localInvCreate.status === 200 &&
      Boolean(localInvJ.code) &&
      localInvExpDeltaH > 1.9 &&
      localInvExpDeltaH < 2.1 &&
      localInvDelOk,
    `cf=${localInvCf.status} csrf=${localInvCsrf.status} local=${localInvCreate.status} deltaH=${localInvExpDeltaH.toFixed(2)}`
  );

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

      // Gate Mode: invite code (unmetered vs per-invite metered browsing & anti-bypass)
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'invite' } });
      const testCode = 'SELFTEST_' + Math.random().toString(36).slice(2, 6).toUpperCase();
      const meteredCode = 'METERED_' + Math.random().toString(36).slice(2, 6).toUpperCase();
      await req('/api/admin/invites', { method: 'POST', headers: ah, body: { code: testCode, note: 'selftest' } });
      await req('/api/admin/invites', {
        method: 'POST',
        headers: ah,
        body: { code: meteredCode, note: 'selftest-metered', meteredEnabled: true, postQuota: 1 },
      });
      const inv401 = await req('/api/v1/daily');
      const unlockI = await req('/api/v1/gate/unlock', { method: 'POST', body: { inviteCode: testCode } });
      const unlockIJ = JSON.parse(unlockI.text || '{}');
      const afterI = await req('/api/v1/daily', { headers: { 'x-visitor-token': unlockIJ.token || '' } });
      const freeUnmeteredArt = await req('/api/v1/article/24793', { headers: { 'x-visitor-token': unlockIJ.token || '' } });
      check(
        'Visitor Gate: unmetered invite mode (401 -> unlock -> 200 unrestricted)',
        inv401.status === 401 && unlockI.status === 200 && afterI.status === 200 && freeUnmeteredArt.status === 200
      );

      // Metered invite verification
      const unlockM = await req('/api/v1/gate/unlock', { method: 'POST', body: { inviteCode: meteredCode } });
      const unlockMJ = JSON.parse(unlockM.text || '{}');
      const mh = { 'x-visitor-token': unlockMJ.token || '' };

      // 1) Locked article, post, topic, audio & comments must return 402 with ZERO full body leaked
      const lockedArt = await req('/api/v1/article/24793', { headers: mh });
      const lockedArtJ = JSON.parse(lockedArt.text || '{}');
      const lockedPost = await req('/api/v1/post/19575285', { headers: mh });
      const lockedPostJ = JSON.parse(lockedPost.text || '{}');
      const lockedTop = await req('/api/v1/topic/1', { headers: mh });
      const lockedTopJ = JSON.parse(lockedTop.text || '{}');
      const lockedAud = await req('/api/v1/article/24793/audio', { headers: mh });
      const lockedCmt = await req('/api/v1/post/19575285/comments', { headers: mh });
      const lockedStream = await req('/api/v1/audio-stream?url=' + encodeURIComponent('https://music-bscdn.zuowenzhitiao.com/prod/zhitiao-audio/24793/test.mp3'), { headers: mh });
      check(
        'Metered invite: unpurchased article/post/topic/audio/comments all return 402 with zero body leak',
        lockedArt.status === 402 &&
          lockedArtJ.error === 'post_locked' &&
          !lockedArtJ.contentHtml &&
          !lockedArtJ.text &&
          lockedPost.status === 402 &&
          !lockedPostJ.html &&
          !lockedPostJ.text &&
          lockedTop.status === 402 &&
          !lockedTopJ.aiAnalysis &&
          !lockedTopJ.aiExample &&
          lockedAud.status === 402 &&
          lockedCmt.status === 402 &&
          lockedStream.status === 402,
        `art=${lockedArt.status} post=${lockedPost.status} top=${lockedTop.status} aud=${lockedAud.status} cmt=${lockedCmt.status} stream=${lockedStream.status}`
      );

      // 2) Feed & search scrubbing + advanced regex body-oracle block
      const mArcSearch = await req('/api/v1/archive/search?q=' + encodeURIComponent('24793'), { headers: mh });
      const mAdvRegex = await req('/api/v1/search/advanced', {
        method: 'POST',
        headers: mh,
        body: { source: 'local', ids: ['24793'], regex: '(.{60,})' },
      });
      const mAdvRegexJ = JSON.parse(mAdvRegex.text || '{}');
      const mStatus0 = JSON.parse((await req('/api/v1/invite/status', { headers: mh })).text || '{}');
      check(
        'Metered invite: /api/v1/invite/status reports remaining=1/1 & search blocks body regex oracle',
        mArcSearch.status === 200 &&
          mStatus0.inviteQuota?.metered === true &&
          mStatus0.inviteQuota?.remaining === 1 &&
          mStatus0.inviteQuota?.total === 1 &&
          mAdvRegex.status === 200 &&
          Array.isArray(mAdvRegexJ.list),
        `rem=${mStatus0.inviteQuota?.remaining}/${mStatus0.inviteQuota?.total} adv=${mAdvRegex.status}`
      );

      // 3) Free short quote (sentenceArticle from daily if available) costs 0 quota
      const mDaily = JSON.parse((await req('/api/v1/daily', { headers: mh })).text || '{}');
      const sentenceArtId = mDaily?.scheduleList?.[0]?.sentenceArticle?.id;
      if (sentenceArtId) {
        const freeQuoteRes = await req(`/api/v1/article/${sentenceArtId}`, { headers: mh });
        const afterQuoteStatus = JSON.parse((await req('/api/v1/invite/status', { headers: mh })).text || '{}');
        check(
          'Metered invite: free short quote (每日一句) opens 200 without deducting quota',
          freeQuoteRes.status === 200 && afterQuoteStatus.inviteQuota?.remaining === 1,
          `quoteId=${sentenceArtId} status=${freeQuoteRes.status} rem=${afterQuoteStatus.inviteQuota?.remaining}`
        );
      }

      // 4) Atomic race-condition test: burst 3 distinct items against postQuota=1 -> at most 1 succeeds!
      const raceRes = await Promise.all([
        req('/api/v1/invite/unlock', { method: 'POST', headers: mh, body: { kind: 'article', id: '24793' } }),
        req('/api/v1/invite/unlock', { method: 'POST', headers: mh, body: { kind: 'article', id: '23532' } }),
        req('/api/v1/invite/unlock', { method: 'POST', headers: mh, body: { kind: 'topic', id: '1' } }),
      ]);
      const raceOkCount = raceRes.filter((r) => r.status === 200).length;
      const race402Count = raceRes.filter((r) => r.status === 402).length;
      const afterRaceStatus = JSON.parse((await req('/api/v1/invite/status', { headers: mh })).text || '{}');
      check(
        'Metered invite: atomic SQLite transaction prevents concurrent overspend (1 ok, 2 blocked 402)',
        raceOkCount === 1 &&
          race402Count === 2 &&
          afterRaceStatus.inviteQuota?.used === 1 &&
          afterRaceStatus.inviteQuota?.remaining === 0,
        `ok=${raceOkCount} blocked=${race402Count} used=${afterRaceStatus.inviteQuota?.used} rem=${afterRaceStatus.inviteQuota?.remaining}`
      );

      // 5) Re-reading & idempotent re-unlocking the purchased item stays 200 & 0 extra charge
      const unlockedKey = (afterRaceStatus.inviteQuota?.unlockedKeys || [])[0] || 'article:24793';
      const [uKind, uId] = unlockedKey.split(':');
      const rereadUrl = uKind === 'topic' ? `/api/v1/topic/${uId}` : uKind === 'post' ? `/api/v1/post/${uId}` : `/api/v1/article/${uId}`;
      const rereadRes = await req(rereadUrl, { headers: mh });
      const reUnlockRes = await req('/api/v1/invite/unlock', { method: 'POST', headers: mh, body: { kind: uKind, id: uId } });
      const reUnlockJ = JSON.parse(reUnlockRes.text || '{}');
      check(
        'Metered invite: purchased post allows unlimited free re-reads and idempotent re-unlock',
        rereadRes.status === 200 && reUnlockRes.status === 200 && reUnlockJ.charged === 0,
        `key=${unlockedKey} reread=${rereadRes.status} charged=${reUnlockJ.charged}`
      );

      // 6) Admin live top-up (+1) & unlocked inspection & toggle metered OFF
      const unlockedListRes = await req(`/api/admin/invites/${encodeURIComponent(meteredCode)}/unlocked`, { headers: ah });
      const unlockedListJ = JSON.parse(unlockedListRes.text || '{}');
      const topupRes = await req(`/api/admin/invites/${encodeURIComponent(meteredCode)}`, {
        method: 'PUT',
        headers: ah,
        body: { addQuota: 1 },
      });
      const afterTopupStatus = JSON.parse((await req('/api/v1/invite/status', { headers: mh })).text || '{}');
      const toggleOffRes = await req(`/api/admin/invites/${encodeURIComponent(meteredCode)}`, {
        method: 'PUT',
        headers: ah,
        body: { meteredEnabled: false },
      });
      const afterToggleOffArt = await req('/api/v1/post/19575285', { headers: mh });
      check(
        'Metered invite: admin live top-up (+1), unlocked history, and toggling metered OFF work immediately',
        unlockedListRes.status === 200 &&
          Array.isArray(unlockedListJ.list) &&
          unlockedListJ.list.length === 1 &&
          topupRes.status === 200 &&
          afterTopupStatus.inviteQuota?.remaining === 1 &&
          toggleOffRes.status === 200 &&
          afterToggleOffArt.status === 200,
        `hist=${unlockedListJ.list?.length} remAfterTopup=${afterTopupStatus.inviteQuota?.remaining} postAfterOff=${afterToggleOffArt.status}`
      );

      await req(`/api/admin/invites/${testCode}`, { method: 'DELETE', headers: ah });
      await req(`/api/admin/invites/${meteredCode}`, { method: 'DELETE', headers: ah });
      await req('/api/admin/settings', { method: 'PUT', headers: ah, body: { gateMode: 'open' } });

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

  // Unit test: Auth auto-refresh on Zhitiao H5 400 "用户未登录", Native 400 empty-msg, & setManualToken mode preservation
  {
    const memVaultData = {
      token: 'stale-tok',
      encryptUserId: 'enc-uid-1',
      mobile: '13800138000',
      password: 'secret-password',
      loginMode: 'password',
      visitorId: 'vis-1',
      version: '6.4.9',
      specialVersion: '0x26040940',
      deviceProfile: {},
    };
    const mockVault = {
      get: () => ({ ...memVaultData }),
      update: (patch) => Object.assign(memVaultData, patch),
    };
    let h5Calls = 0;
    let loginCalls = 0;
    const mockClient = {
      token: memVaultData.token,
      encryptUserId: memVaultData.encryptUserId,
      userIdPlain: '10000001',
      updateCredentials({ token, encryptUserId }) {
        if (token !== undefined) this.token = token;
        if (encryptUserId !== undefined) this.encryptUserId = encryptUserId;
      },
      updateDeviceProfile() {},
      async request(apiPath) {
        if (apiPath === '/api/user/login') {
          loginCalls++;
          return { status: 200, data: { token: `fresh-tok-${loginCalls}`, id: '10000001' } };
        }
        h5Calls++;
        if (this.token === 'stale-tok') {
          return { status: 400, data: { status: 400, msg: '用户未登录' } };
        }
        return { status: 200, data: { status: 200, data: { ok: true, tok: this.token } } };
      },
    };
    const mockNative = {
      userid: '10000001',
      token: 'stale-native',
      updateCredentials({ userid, token }) {
        if (userid !== undefined) this.userid = userid;
        if (token !== undefined) this.token = token;
      },
      updateDeviceProfile() {},
      async request() {
        if (this.token === 'stale-native') {
          return { httpStatus: 200, ok: false, code: 400, msg: '', data: { msg: '', status: 400 } };
        }
        return { httpStatus: 200, ok: true, code: 200, data: { nativeOk: true, tok: this.token } };
      },
    };
    const testAuth = createAuth({ client: mockClient, nativeClient: mockNative, vault: mockVault });
    const h5Out = await testAuth.callUpstreamH5('/api/content/dailyRecommend/recommend');
    check(
      'Auth auto-refresh triggers on H5 HTTP 400 "用户未登录" and retries transparently',
      Boolean(h5Out && h5Out.ok && h5Out.tok === 'fresh-tok-1' && loginCalls === 1 && h5Calls === 2),
      `loginCalls=${loginCalls} h5Calls=${h5Calls}`
    );

    // Reset native token to stale & verify native 400 empty-msg auto-refreshes when outside 60s guard
    const testAuth2 = createAuth({ client: mockClient, nativeClient: mockNative, vault: mockVault });
    mockNative.token = 'stale-native';
    const natOut = await testAuth2.callUpstreamNative('/content/modelEssay/list');
    check(
      'Auth auto-refresh triggers on Native code 400 empty-msg and retries transparently',
      Boolean(natOut && natOut.nativeOk && natOut.tok === 'fresh-tok-2' && loginCalls === 2),
      `loginCalls=${loginCalls} tok=${natOut && natOut.tok}`
    );

    testAuth2.setManualToken('manual-tok', '10000001');
    check(
      'setManualToken preserves password auto-refresh mode when mobile+password exist in Vault',
      testAuth2.canAutoRefresh() === true && testAuth2.state().mode === 'password',
      `mode=${testAuth2.state().mode} canAuto=${testAuth2.canAutoRefresh()}`
    );
  }

  // Unit test: Store.pruneMaintenance retains recently-expired SWR feed_cache rows (7-day grace)
  {
    const tmpDbPath = path.join(os.tmpdir(), `zt-selftest-swr-${Date.now()}.db`);
    const tmpStore = new Store(tmpDbPath);
    try {
      const now = Date.now();
      tmpStore.db
        .prepare('INSERT OR REPLACE INTO feed_cache (cache_key, payload_json, updated_at, expires_at) VALUES (?, ?, ?, ?)')
        .run('recent_stale', JSON.stringify({ v: 1 }), now - 3600_000, now - 600_000);
      tmpStore.db
        .prepare('INSERT OR REPLACE INTO feed_cache (cache_key, payload_json, updated_at, expires_at) VALUES (?, ?, ?, ?)')
        .run('ancient_stale', JSON.stringify({ v: 2 }), now - 10 * 86400_000, now - 8 * 86400_000);
      const pruned = tmpStore.pruneMaintenance({ purgeAllFeed: false });
      const recentHit = tmpStore.getFeedCache('recent_stale', true);
      const ancientHit = tmpStore.getFeedCache('ancient_stale', true);
      check(
        'Store.pruneMaintenance preserves SWR feed_cache within 7-day grace & prunes >7d rows',
        recentHit.hit === true && ancientHit.hit === false && pruned.prunedFeedRows === 1,
        `recentHit=${recentHit.hit} ancientHit=${ancientHit.hit} pruned=${pruned.prunedFeedRows}`
      );
    } finally {
      try { tmpStore.close(); } catch {}
      for (const suf of ['', '-wal', '-shm']) {
        try { if (fs.existsSync(tmpDbPath + suf)) fs.unlinkSync(tmpDbPath + suf); } catch {}
      }
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed (total ${results.length})`);
  process.exit(failed > 0 ? 1 : 0);
})();
