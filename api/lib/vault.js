'use strict';
// AES-256-GCM encrypted secret vault + scrypt admin password auth + HMAC session tokens
// Zero external dependencies (pure Node crypto/fs)

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { ANDROID_DEVICE_PRESETS, pickDevicePreset, encodeUserId } = require('./zt');

function isSeaRuntime() {
  try {
    return Boolean(require('node:sea').isSea());
  } catch {
    return false;
  }
}

function resolveAppRoot() {
  if (!isSeaRuntime()) return path.join(__dirname, '..');
  const envExeDir = process.env.ZT_EXE_DIR ? path.resolve(process.env.ZT_EXE_DIR) : '';
  const exeDir = envExeDir && fs.existsSync(envExeDir) ? envExeDir : path.dirname(process.execPath);
  // Seamless in-place upgrade if user drops single-file .exe into an existing v1.0.0 folder with api/data/
  if (!fs.existsSync(path.join(exeDir, 'data')) && fs.existsSync(path.join(exeDir, 'api', 'data'))) {
    return path.join(exeDir, 'api');
  }
  return exeDir;
}

const APP_ROOT = resolveAppRoot();
const ROOT = APP_ROOT;
const DATA_DIR = path.join(ROOT, 'data');
const MASTER_KEY_FILE = path.join(DATA_DIR, 'master.key');
const VAULT_FILE = path.join(DATA_DIR, 'secrets.enc.json');
const BOOTSTRAP_FILE = path.join(DATA_DIR, 'ADMIN_BOOTSTRAP.txt');
const LEGACY_CONFIG = path.join(ROOT, 'config.json');
const LEGACY_AUTH_STATE = path.join(ROOT, 'auth-state.json');

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function readJsonSafe(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function getMasterKey() {
  if (process.env.ZT_MASTER_KEY && process.env.ZT_MASTER_KEY.trim()) {
    return crypto.createHash('sha256').update(process.env.ZT_MASTER_KEY.trim(), 'utf8').digest();
  }
  ensureDir(DATA_DIR);
  if (fs.existsSync(MASTER_KEY_FILE)) {
    const raw = fs.readFileSync(MASTER_KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(MASTER_KEY_FILE, key.toString('hex') + '\n', { mode: 0o600 });
  return key;
}

function encryptObj(obj, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(obj), 'utf8');
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: 1,
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  };
}

function decryptObj(envelope, key) {
  if (!envelope || envelope.v !== 1 || !envelope.iv || !envelope.tag || !envelope.data) {
    throw new Error('invalid_vault_envelope');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
  const dec = Buffer.concat([decipher.update(Buffer.from(envelope.data, 'base64')), decipher.final()]);
  return JSON.parse(dec.toString('utf8'));
}

const MAX_PASSWORD_BYTES = 256;
const SCRYPT_OPTS = { N: 16384, r: 8, p: 1 };

function hashPassword(password, saltHex) {
  const pwdBuf = Buffer.from(String(password || ''), 'utf8');
  if (!pwdBuf.length || pwdBuf.length > MAX_PASSWORD_BYTES) {
    throw new Error('invalid_password_length');
  }
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pwdBuf, salt, 64, SCRYPT_OPTS).toString('hex');
  return { salt, hash: derived };
}

function verifyPassword(password, salt, expectedHash) {
  if (!password || !salt || !expectedHash) return false;
  const pwdBuf = Buffer.from(String(password), 'utf8');
  if (!pwdBuf.length || pwdBuf.length > MAX_PASSWORD_BYTES) return false;
  const derived = crypto.scryptSync(pwdBuf, salt, 64, SCRYPT_OPTS);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function verifyPasswordAsync(password, salt, expectedHash) {
  return new Promise((resolve) => {
    if (!password || !salt || !expectedHash) return resolve(false);
    const pwdBuf = Buffer.from(String(password), 'utf8');
    if (!pwdBuf.length || pwdBuf.length > MAX_PASSWORD_BYTES) return resolve(false);
    crypto.scrypt(pwdBuf, salt, 64, SCRYPT_OPTS, (err, derived) => {
      if (err || !derived) return resolve(false);
      const expected = Buffer.from(expectedHash, 'hex');
      if (derived.length !== expected.length) return resolve(false);
      resolve(crypto.timingSafeEqual(derived, expected));
    });
  });
}

function randomAlphaNum(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

const DEFAULT_DEVICE_PROFILE = {
  manufactures: ANDROID_DEVICE_PRESETS[0].manufactures,
  phonetype: ANDROID_DEVICE_PRESETS[0].phonetype,
  systemVersion: ANDROID_DEVICE_PRESETS[0].systemVersion,
  buildId: ANDROID_DEVICE_PRESETS[0].buildId,
  imei: '',
  channel: ANDROID_DEVICE_PRESETS[0].channel,
  specialVersion: '0x26040940',
};

function generateVisitorId() {
  const num = '9' + String(10000000 + (crypto.randomBytes(4).readUInt32BE(0) % 89999999));
  return encodeUserId(num);
}

function normalizeAdminPath(p) {
  let s = String(p || '').trim();
  if (!s.startsWith('/')) s = '/' + s;
  s = s.replace(/\/+$/, '');
  if (!/^\/[a-zA-Z0-9_-]{4,64}$/.test(s)) return null;
  if (/^\/(api|assets|discover|library|search|study|article|post|topic|collection|monthly)/i.test(s)) return null;
  return s;
}

class Vault {
  constructor() {
    ensureDir(DATA_DIR);
    this.key = getMasterKey();
    this.state = null;
    this.firstBootInfo = null;
    this.loadAndMigrate();
  }

  loadAndMigrate() {
    let data = null;
    if (fs.existsSync(VAULT_FILE)) {
      try {
        const env = readJsonSafe(VAULT_FILE, null);
        if (env) data = decryptObj(env, this.key);
      } catch (e) {
        console.error('[vault] Failed to decrypt existing vault:', e.message);
      }
    }

    const legacyCfg = readJsonSafe(LEGACY_CONFIG, {});
    const legacyAuth = readJsonSafe(LEGACY_AUTH_STATE, {});
    const isRealToken = (t) => typeof t === 'string' && t.length > 20 && !t.includes('<') && !t.includes('migrated');
    const isRealEncUid = (c) => typeof c === 'string' && c.length >= 6 && !c.includes('<') && !c.includes('migrated');

    let changed = false;
    if (!data) {
      const picked = pickDevicePreset();
      data = {
        port: Number(process.env.PORT || legacyCfg.port || 8787),
        token: '',
        encryptUserId: '',
        visitorId: generateVisitorId(),
        version: legacyCfg.version || '6.4.9',
        specialVersion: legacyCfg.specialVersion || '0x26040940',
        base: legacyCfg.base || 'https://zwzt-h5.zuowenzhitiao.com',
        deviceProfile: {
          manufactures: picked.manufactures,
          phonetype: picked.phonetype,
          systemVersion: picked.systemVersion,
          buildId: picked.buildId,
          channel: picked.channel,
          specialVersion: '0x26040940',
          imei: crypto.randomBytes(8).toString('hex'),
        },
        mobile: '',
        password: '',
        loginMode: 'token-only',
        updatedAt: Date.now(),
        lastError: '',
        adminPasswordSalt: '',
        adminPasswordHash: '',
        adminSessionSecret: crypto.randomBytes(32).toString('hex'),
        visitorGateSecret: crypto.randomBytes(32).toString('hex'),
        adminPath: '/_zt_admin_' + crypto.randomBytes(4).toString('hex'),
        adminAccessMode: 'public_stealth',
        visitorPasscode: randomAlphaNum(8),
        ownerAnonSalt: crypto.randomBytes(16).toString('hex'),
      };
      changed = true;
    }

    // Import from legacy config.json / auth-state.json if present and valid
    let importedLegacyCfg = false;
    let importedLegacyAuth = false;
    if (!data.token && isRealToken(legacyCfg.token)) {
      data.token = legacyCfg.token;
      importedLegacyCfg = true;
      changed = true;
    }
    if (!data.encryptUserId && isRealEncUid(legacyCfg.encryptUserId)) {
      data.encryptUserId = legacyCfg.encryptUserId;
      importedLegacyCfg = true;
      changed = true;
    }
    if (legacyCfg.version && !data.version) {
      data.version = legacyCfg.version;
      changed = true;
    }
    if (!data.mobile && legacyAuth.mobile && !String(legacyAuth.mobile).includes('migrated')) {
      data.mobile = String(legacyAuth.mobile);
      importedLegacyAuth = true;
      changed = true;
    }
    if (!data.password && legacyAuth.password && !String(legacyAuth.password).includes('migrated')) {
      data.password = String(legacyAuth.password);
      data.loginMode = legacyAuth.mode || 'password';
      importedLegacyAuth = true;
      changed = true;
    }

    // Environment overrides (runtime priority, persisted only when explicitly saved via admin)
    if (process.env.ZT_TOKEN && isRealToken(process.env.ZT_TOKEN)) data.token = process.env.ZT_TOKEN;
    if (process.env.ZT_CODE && isRealEncUid(process.env.ZT_CODE)) data.encryptUserId = process.env.ZT_CODE;
    if (process.env.ZT_VERSION) data.version = process.env.ZT_VERSION;
    if (process.env.ZT_SV) data.specialVersion = process.env.ZT_SV;
    if (process.env.ZT_BASE) data.base = process.env.ZT_BASE;
    if (process.env.PORT) data.port = Number(process.env.PORT);

    // Ensure admin secrets exist
    if (!data.adminSessionSecret) { data.adminSessionSecret = crypto.randomBytes(32).toString('hex'); changed = true; }
    if (!data.visitorGateSecret) { data.visitorGateSecret = crypto.randomBytes(32).toString('hex'); changed = true; }
    if (!data.ownerAnonSalt) { data.ownerAnonSalt = crypto.randomBytes(16).toString('hex'); changed = true; }
    if (!data.adminPath) { data.adminPath = '/_zt_admin_' + crypto.randomBytes(4).toString('hex'); changed = true; }
    if (!data.adminAccessMode) { data.adminAccessMode = 'public_stealth'; changed = true; }
    if (!data.visitorPasscode) { data.visitorPasscode = randomAlphaNum(8); changed = true; }
    if (!data.visitorId) { data.visitorId = generateVisitorId(); changed = true; }
    if (!data.specialVersion) { data.specialVersion = DEFAULT_DEVICE_PROFILE.specialVersion; changed = true; }
    if (!data.deviceProfile || typeof data.deviceProfile !== 'object') {
      const picked = pickDevicePreset();
      data.deviceProfile = {
        manufactures: picked.manufactures,
        phonetype: picked.phonetype,
        systemVersion: picked.systemVersion,
        buildId: picked.buildId,
        channel: picked.channel,
        imei: crypto.randomBytes(8).toString('hex'),
        specialVersion: data.specialVersion || DEFAULT_DEVICE_PROFILE.specialVersion,
      };
      changed = true;
    } else {
      const curDp = data.deviceProfile;
      const isOldPlaceholder = curDp.manufactures === 'Google' && curDp.phonetype === 'Pixel 8';
      const baseDp = isOldPlaceholder ? { ...DEFAULT_DEVICE_PROFILE, imei: curDp.imei, specialVersion: curDp.specialVersion || DEFAULT_DEVICE_PROFILE.specialVersion } : { ...DEFAULT_DEVICE_PROFILE, ...curDp };
      if (!baseDp.imei) baseDp.imei = crypto.randomBytes(8).toString('hex');
      if (JSON.stringify(baseDp) !== JSON.stringify(data.deviceProfile)) {
        data.deviceProfile = baseDp;
        changed = true;
      }
    }

    const forceResetAdmin = process.argv.includes('--reset-admin');
    if (!data.adminPasswordHash || forceResetAdmin) {
      const initialPassword = process.env.ZT_ADMIN_PASSWORD || randomAlphaNum(16);
      const { salt, hash } = hashPassword(initialPassword);
      data.adminPasswordSalt = salt;
      data.adminPasswordHash = hash;
      if (forceResetAdmin) {
        data.adminPath = '/_zt_admin_' + crypto.randomBytes(4).toString('hex');
      }
      changed = true;
      this.firstBootInfo = {
        adminPath: data.adminPath,
        adminPassword: initialPassword,
        visitorPasscode: data.visitorPasscode,
        bootTicket: crypto.randomBytes(18).toString('base64url'),
      };
    }

    this.state = data;
    if (changed || !fs.existsSync(VAULT_FILE)) {
      this.save();
    }

    // Write initial bootstrap credentials file on first boot / reset (auto-deleted when admin changes password)
    if (this.firstBootInfo) {
      const loginUrl = `http://127.0.0.1:${data.port}${this.firstBootInfo.adminPath}`;
      const lines = [
        `ADMIN_LOGIN_URL=${loginUrl}`,
        `ADMIN_PATH=${this.firstBootInfo.adminPath}`,
        `ADMIN_PASSWORD=${this.firstBootInfo.adminPassword}`,
        `VISITOR_PASSCODE=${this.firstBootInfo.visitorPasscode}`,
        `CREATED_AT=${new Date().toISOString()}`,
        `# Tip: This file is automatically removed once you update the admin password in the Admin Console.`,
      ];
      fs.writeFileSync(BOOTSTRAP_FILE, lines.join('\n') + '\n', { mode: 0o600 });
    }

    // Verify decryption round-trip BEFORE scrubbing plaintext legacy files
    if (importedLegacyCfg || importedLegacyAuth || isRealToken(legacyCfg.token) || (legacyAuth.password && !String(legacyAuth.password).includes('migrated'))) {
      try {
        const verifyEnv = readJsonSafe(VAULT_FILE, null);
        const verifyDec = decryptObj(verifyEnv, this.key);
        const tokenOk = !this.state.token || verifyDec.token === this.state.token;
        const uidOk = !this.state.encryptUserId || verifyDec.encryptUserId === this.state.encryptUserId;
        if (tokenOk && uidOk) {
          if (fs.existsSync(LEGACY_CONFIG) && isRealToken(legacyCfg.token)) {
            writeJsonAtomic(LEGACY_CONFIG, {
              port: this.state.port,
              version: this.state.version,
              base: this.state.base,
              note: 'Sensitive credentials safely migrated & encrypted in api/data/secrets.enc.json',
            });
          }
          if (fs.existsSync(LEGACY_AUTH_STATE) && (legacyAuth.mobile || legacyAuth.password)) {
            writeJsonAtomic(LEGACY_AUTH_STATE, {
              note: 'Sensitive credentials safely migrated & encrypted in api/data/secrets.enc.json',
            });
          }
        }
      } catch (e) {
        console.error('[vault] Verification failed before scrubbing legacy files:', e.message);
      }
    }
  }

  save() {
    this.state.updatedAt = Date.now();
    const envelope = encryptObj(this.state, this.key);
    writeJsonAtomic(VAULT_FILE, envelope);
  }

  get() {
    return this.state;
  }

  update(patch) {
    Object.assign(this.state, patch);
    this.save();
    return this.state;
  }

  verifyAdminPassword(password) {
    return verifyPassword(password, this.state.adminPasswordSalt, this.state.adminPasswordHash);
  }

  verifyAdminPasswordAsync(password) {
    return verifyPasswordAsync(password, this.state.adminPasswordSalt, this.state.adminPasswordHash);
  }

  consumeBootTicket(ticket) {
    const expected = this.firstBootInfo && this.firstBootInfo.bootTicket;
    if (!expected || !ticket || typeof ticket !== 'string') return false;
    const a = Buffer.from(ticket, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    this.firstBootInfo.bootTicket = '';
    return true;
  }

  rotateAdminSessionSecret() {
    this.state.adminSessionSecret = crypto.randomBytes(32).toString('hex');
    this.save();
  }

  rotateVisitorGateSecret() {
    this.state.visitorGateSecret = crypto.randomBytes(32).toString('hex');
    this.save();
  }

  setAdminPassword(newPassword) {
    const { salt, hash } = hashPassword(newPassword);
    this.state.adminPasswordSalt = salt;
    this.state.adminPasswordHash = hash;
    // Rotate session secret so existing sessions are invalidated on password change
    this.state.adminSessionSecret = crypto.randomBytes(32).toString('hex');
    this.save();
    this.firstBootInfo = null;
    try {
      if (fs.existsSync(BOOTSTRAP_FILE)) fs.unlinkSync(BOOTSTRAP_FILE);
    } catch {}
  }

  setAdminPath(newPath) {
    const clean = normalizeAdminPath(newPath);
    if (!clean) throw new Error('invalid_admin_path');
    this.state.adminPath = clean;
    this.save();
    return clean;
  }

  // Signed stateless HMAC tokens (admin & visitor)
  signToken(payload, scope = 'admin', ttlSec = 86400 * 7) {
    const secret = scope === 'admin' ? this.state.adminSessionSecret : this.state.visitorGateSecret;
    const body = {
      ...payload,
      sc: scope,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + ttlSec,
    };
    const b64 = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
    return `${b64}.${sig}`;
  }

  verifyToken(token, scope = 'admin') {
    if (!token || typeof token !== 'string' || !token.includes('.')) return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [b64, sig] = parts;
    if (!b64 || !sig) return null;
    const secret = scope === 'admin' ? this.state.adminSessionSecret : this.state.visitorGateSecret;
    const expect = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
      if (payload.sc !== scope) return null;
      if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch {
      return null;
    }
  }
}

module.exports = {
  Vault,
  APP_ROOT,
  DATA_DIR,
  VAULT_FILE,
  BOOTSTRAP_FILE,
  DEFAULT_DEVICE_PROFILE,
  isSeaRuntime,
  normalizeAdminPath,
  hashPassword,
  verifyPassword,
  verifyPasswordAsync,
  randomAlphaNum,
};
