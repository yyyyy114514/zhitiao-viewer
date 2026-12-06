'use strict';
// Account authentication manager: SMS, password, manual token, and automatic 401 refresh.
// Stores credentials inside encrypted Vault and keeps H5/Native clients synchronized.

const { decodeUserId, encodeUserId } = require('./zt');

function pick(data) {
  const d = data && data.data && typeof data.data === 'object' ? data.data : data && typeof data === 'object' ? data : {};
  const token = d.token || d.zwztToken || d.accessToken || d.access_token || '';
  const enc = d.encryptUserId || d.encryptuserid || d.zwztCode || d.code || '';
  const uid = d.id || d.userId || '';
  return { token, encryptUserId: enc || (uid ? encodeUserId(uid) : ''), raw: d };
}

function createAuth({ client, nativeClient, vault }) {
  let _refreshing = null;
  let _lastRefreshOkAt = 0;
  let _lastRefreshFailAt = 0;

  function canAutoRefresh() {
    const v = vault.get();
    return Boolean(v.mobile && v.password);
  }

  function isAuthExpiredH5(r) {
    if (!r) return false;
    const upCode = Number((r.data && r.data.status) || r.status || 0);
    const msg = String((r.data && (r.data.msg || r.data.message)) || r.error || '');
    if (upCode === 401 || upCode === 403) return true;
    if (/未登录|重新登录|请先登录|登录.*(过期|失效|超时)|token.*(invalid|expired|失效|过期|错误)|unauthorized|sign_mismatch|decrypt_failed/i.test(msg)) {
      return true;
    }
    if (upCode === 400 && msg.trim() === '' && canAutoRefresh() && Date.now() - _lastRefreshOkAt > 60_000) {
      return true;
    }
    return false;
  }

  function isAuthExpiredNative(r) {
    if (!r || r.ok) return false;
    const code = Number(r.code || 0);
    const httpSt = Number(r.httpStatus || 0);
    const msg = String(r.msg || r.error || '');
    if (code === 401 || code === 403 || httpSt === 401 || httpSt === 403 || r.error === 'no_credentials') return true;
    if (/未登录|重新登录|请先登录|登录.*(过期|失效|超时)|token|unauthorized/i.test(msg)) return true;
    if (code === 400 && !msg.trim() && canAutoRefresh() && Date.now() - _lastRefreshOkAt > 60_000) {
      return true;
    }
    return false;
  }

  function syncClients() {
    const v = vault.get();
    client.updateCredentials({ token: v.token, encryptUserId: v.encryptUserId });
    client.updateDeviceProfile({ ...(v.deviceProfile || {}), visitorId: v.visitorId, version: v.version, specialVersion: v.specialVersion });
    let plainUid = '';
    try {
      plainUid = v.encryptUserId ? decodeUserId(v.encryptUserId) : '';
    } catch {
      plainUid = '';
    }
    if (nativeClient) {
      nativeClient.updateCredentials({ userid: plainUid, token: v.token });
      nativeClient.updateDeviceProfile({
        ...(v.deviceProfile || {}),
        noteVersion: v.version,
        specialVersion: v.specialVersion || (v.deviceProfile && v.deviceProfile.specialVersion),
      });
    }
  }

  function persistLogin(token, encryptUserId, extra = {}) {
    const patch = { ...extra };
    if (token) patch.token = token;
    if (encryptUserId) patch.encryptUserId = encryptUserId;
    vault.update(patch);
    syncClients();
  }

  function state() {
    const v = vault.get();
    return {
      mobile: v.mobile || '',
      mode: v.loginMode || 'token-only',
      hasSavedPassword: Boolean(v.password),
      hasToken: Boolean(v.token),
      encryptUserId: v.encryptUserId || '',
      uid: client.userIdPlain || '',
      version: v.version || '6.4.9',
      specialVersion: v.specialVersion || '0x26040940',
      deviceProfile: v.deviceProfile || {},
      updatedAt: v.updatedAt || 0,
      lastError: v.lastError || '',
    };
  }

  async function probe({ autoRefresh = false } = {}) {
    try {
      let r = await client.request('/api/user/web/getUserInfo', { params: {} });
      let st = Number(r.data && r.data.status);
      let ok = !r.error && r.status >= 200 && r.status < 400 && (!Number.isFinite(st) || st < 400);
      if (!ok && autoRefresh && isAuthExpiredH5(r) && canAutoRefresh()) {
        const rr = await refresh();
        if (rr.ok) {
          r = await client.request('/api/user/web/getUserInfo', { params: {} });
          st = Number(r.data && r.data.status);
          ok = !r.error && r.status >= 200 && r.status < 400 && (!Number.isFinite(st) || st < 400);
        }
      }
      const d = (r.data && r.data.data) || r.data || {};
      return {
        ok,
        uid: ok ? (d.id || d.userId || client.userIdPlain || '') : '',
        nickname: ok ? (d.showName || d.nickName || d.nickname || '') : '',
        status: st || r.status,
        msg: !ok ? String((r.data && r.data.msg) || r.error || '') : '',
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async function smsSend(mobile) {
    const tries = [
      ['/api/user/web/sendSms', 'POST', { mobile }],
      ['/api/user/sendsms', 'POST', { mobile }],
    ];
    const errs = [];
    for (const [p, m, body] of tries) {
      try {
        const r = await client.request(p, { method: m, body });
        const st = Number(r.data && r.data.status);
        if (!r.error && r.status >= 200 && r.status < 400 && r.data && (!Number.isFinite(st) || st < 400)) {
          vault.update({ mobile, loginMode: 'sms' });
          return { ok: true, via: p };
        }
        errs.push({ path: p, status: st || r.status, msg: (r.data && r.data.msg) || r.error });
      } catch (e) {
        errs.push({ path: p, error: e.message });
      }
    }
    vault.update({ lastError: JSON.stringify(errs).slice(0, 300) });
    return { ok: false, tries: errs };
  }

  async function smsLogin(mobile, code) {
    const tries = [
      ['/api/user/web/login', 'POST', { mobile, code }],
      ['/api/user/login/code', 'POST', { mobile, code }],
    ];
    const errs = [];
    for (const [p, m, body] of tries) {
      try {
        const r = await client.request(p, { method: m, body });
        const st = Number(r.data && r.data.status);
        if (!r.error && r.status >= 200 && r.status < 400 && r.data && (!Number.isFinite(st) || st < 400)) {
          const got = pick(r.data);
          if (!got.token) {
            errs.push({ path: p, error: 'login_ok_but_no_token' });
            continue;
          }
          const cur = vault.get();
          const keepPwdMode = Boolean((mobile || cur.mobile) && cur.password);
          persistLogin(got.token, got.encryptUserId, { mobile, loginMode: keepPwdMode ? 'password' : 'sms', lastError: '' });
          return { ok: true, via: p, tokenSaved: true };
        }
        errs.push({ path: p, status: st || r.status, msg: (r.data && r.data.msg) || r.error });
      } catch (e) {
        errs.push({ path: p, error: e.message });
      }
    }
    vault.update({ lastError: JSON.stringify(errs).slice(0, 300) });
    return { ok: false, tries: errs };
  }

  async function passwordLogin(mobile, password) {
    try {
      const r = await client.request('/api/user/login', { method: 'POST', body: { mobile, password } });
      const st = Number(r.data && r.data.status);
      if (!r.error && r.status >= 200 && r.status < 400 && (!Number.isFinite(st) || st < 400)) {
        const got = pick(r.data);
        if (!got.token) return { ok: false, error: 'login_ok_but_no_token' };
        persistLogin(got.token, got.encryptUserId, { mobile, password, loginMode: 'password', lastError: '' });
        return { ok: true, via: '/api/user/login' };
      }
      return { ok: false, status: st || r.status, msg: (r.data && r.data.msg) || r.error };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function setManualToken(token, encryptUserIdOrUid) {
    const cleanUid = String(encryptUserIdOrUid || '').trim();
    const enc = /^\d+$/.test(cleanUid) ? encodeUserId(cleanUid) : cleanUid;
    const cur = vault.get();
    const keepPwdMode = Boolean(cur.mobile && cur.password);
    persistLogin(String(token || '').trim(), enc || cur.encryptUserId, {
      loginMode: keepPwdMode ? 'password' : 'token-only',
      lastError: '',
    });
    return { ok: true };
  }

  function saveProfile({ mobile, password, clearPassword = false, token, uidOrEncoded, version, specialVersion, deviceProfile } = {}) {
    const cur = vault.get();
    const patch = { lastError: '' };
    if (mobile !== undefined && String(mobile).trim() !== '') {
      patch.mobile = String(mobile).trim();
    }
    if (clearPassword) {
      patch.password = '';
    } else if (password !== undefined && String(password) !== '') {
      patch.password = String(password);
    }
    if (token !== undefined && String(token).trim() !== '') {
      patch.token = String(token).trim();
    }
    if (uidOrEncoded !== undefined && String(uidOrEncoded).trim() !== '') {
      const cleanUid = String(uidOrEncoded).trim();
      patch.encryptUserId = /^\d+$/.test(cleanUid) ? encodeUserId(cleanUid) : cleanUid;
    }
    if (version !== undefined && String(version).trim() !== '') {
      patch.version = String(version).trim();
    }
    if (specialVersion !== undefined && String(specialVersion).trim() !== '') {
      patch.specialVersion = String(specialVersion).trim();
    }
    if (deviceProfile && typeof deviceProfile === 'object') {
      const merged = { ...(cur.deviceProfile || {}) };
      for (const k of ['manufactures', 'phonetype', 'systemVersion', 'buildId', 'imei', 'channel', 'specialVersion']) {
        if (deviceProfile[k] !== undefined && String(deviceProfile[k]).trim() !== '') {
          merged[k] = String(deviceProfile[k]).trim();
        }
      }
      if (merged.specialVersion && !patch.specialVersion) patch.specialVersion = merged.specialVersion;
      patch.deviceProfile = merged;
    }
    const finalMobile = patch.mobile !== undefined ? patch.mobile : cur.mobile;
    const finalPassword = patch.password !== undefined ? patch.password : cur.password;
    if (finalMobile && finalPassword) {
      patch.loginMode = 'password';
    } else if (clearPassword) {
      patch.loginMode = 'token-only';
    }
    vault.update(patch);
    syncClients();
    return { ok: true, state: state() };
  }

  async function passwordSet(mobile, code, newPassword) {
    const cleanMobile = String(mobile || '').trim();
    const cleanCode = String(code || '').trim();
    const cleanPwd = String(newPassword || '');
    if (!/^1\d{10}$/.test(cleanMobile) || !cleanCode || cleanPwd.length < 6) {
      return { ok: false, message: '请输入 11 位手机号、短信验证码与至少 6 位新密码' };
    }
    const tries = [
      ['/api/user/forgetPw', 'POST', { mobile: cleanMobile, code: cleanCode, password: cleanPwd, newPassword: cleanPwd }],
      ['/api/user/password/reset', 'POST', { mobile: cleanMobile, code: cleanCode, password: cleanPwd, newPassword: cleanPwd }],
      ['/api/user/web/resetPassword', 'POST', { mobile: cleanMobile, code: cleanCode, password: cleanPwd, newPassword: cleanPwd }],
    ];
    const errs = [];
    for (const [p, m, body] of tries) {
      try {
        const r = await client.request(p, { method: m, body });
        const st = Number(r.data && r.data.status);
        if (!r.error && r.status >= 200 && r.status < 400 && r.data && (!Number.isFinite(st) || st < 400)) {
          saveProfile({ mobile: cleanMobile, password: cleanPwd });
          return { ok: true, via: p };
        }
        errs.push({ path: p, status: st || r.status, msg: (r.data && r.data.msg) || r.error });
      } catch (e) {
        errs.push({ path: p, error: e.message });
      }
    }
    return { ok: false, message: (errs[0] && errs[0].msg) || '重置密码失败', tries: errs };
  }

  async function refresh({ force = false } = {}) {
    if (_refreshing) return _refreshing;
    if (!force && _lastRefreshFailAt && Date.now() - _lastRefreshFailAt < 30_000) {
      return { ok: false, throttled: true, hint: 'auto_refresh_cooldown' };
    }
    _refreshing = (async () => {
      const v = vault.get();
      if (v.mobile && v.password) {
        const r = await passwordLogin(v.mobile, v.password);
        if (r.ok) {
          _lastRefreshOkAt = Date.now();
          _lastRefreshFailAt = 0;
          console.log('[auth] Token 自动续期成功');
          return { ok: true, via: 'password' };
        }
        _lastRefreshFailAt = Date.now();
        const reason = String(r.msg || r.error || 'auto_refresh_failed').slice(0, 240);
        vault.update({ lastError: reason });
        console.warn('[auth] Token 自动续期失败:', reason);
        return { ok: false, via: 'password', detail: r };
      }
      return { ok: false, need: 'sms_code', hint: '未保存账密，请在管理后台通过短信或手动 Token 续登' };
    })().finally(() => {
      _refreshing = null;
    });
    return _refreshing;
  }

  function logout() {
    vault.update({
      token: '',
      encryptUserId: '',
      mobile: '',
      password: '',
      loginMode: 'token-only',
      lastError: '',
    });
    syncClients();
    return { ok: true, state: state() };
  }

  // Unified H5 caller with automatic expired-token refresh (401/403/400 "用户未登录") + single retry
  async function callUpstreamH5(apiPath, { method = 'GET', params = null, body = null, refererPath = '', priority = false, retries = null } = {}) {
    const exec = () => client.request(apiPath, { method, params, body, refererPath, priority, retries });
    if (!client.token && canAutoRefresh()) {
      await refresh();
    }
    const tokBefore = client.token;
    let r = await exec();
    if (isAuthExpiredH5(r) && canAutoRefresh()) {
      if (client.token && client.token !== tokBefore) {
        r = await exec();
      } else {
        const rr = await refresh();
        if (rr.ok) r = await exec();
      }
    }
    if (r.error || !r.data || r.raw !== undefined) {
      const err = new Error(r.error || 'upstream_non_json_response');
      err.code = 502;
      throw err;
    }
    const upStatus = Number(r.data && r.data.status);
    if (Number.isFinite(upStatus) && upStatus >= 400) {
      const err = new Error((r.data && r.data.msg) || 'upstream_rejected');
      err.code = upStatus;
      throw err;
    }
    return r.data && r.data.data !== undefined ? r.data.data : r.data;
  }

  // Unified Native caller with automatic expired-token refresh (401/403/400) + single retry
  async function callUpstreamNative(apiPath, opts = {}) {
    if (!nativeClient) {
      const err = new Error('no_credentials');
      err.code = 503;
      throw err;
    }
    if ((!nativeClient.token || !nativeClient.userid) && canAutoRefresh()) {
      await refresh();
    }
    const tokBefore = nativeClient.token;
    let r = await nativeClient.request(apiPath, opts);
    if (isAuthExpiredNative(r) && canAutoRefresh()) {
      if (nativeClient.token && nativeClient.token !== tokBefore) {
        r = await nativeClient.request(apiPath, opts);
      } else {
        const rr = await refresh();
        if (rr.ok) r = await nativeClient.request(apiPath, opts);
      }
    }
    if (!r.ok) {
      const err = new Error(r.error || r.msg || 'native_failed');
      err.code = r.httpStatus === 200 ? 502 : (r.httpStatus || 502);
      throw err;
    }
    return r.data;
  }

  return {
    probe,
    smsSend,
    smsLogin,
    passwordLogin,
    passwordSet,
    setManualToken,
    saveProfile,
    refresh,
    logout,
    state,
    canAutoRefresh,
    persistLogin,
    callUpstreamH5,
    callUpstreamNative,
  };
}

module.exports = { createAuth };
