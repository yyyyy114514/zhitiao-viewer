'use strict';
// Built-in node:sqlite persistent archive, feed cache, inverted full-text search,
// exposure surface settings, invite codes, blacklist, IP bans, crawl queue, and audit logs.
// Zero external dependencies (Node >= 22 built-in node:sqlite).

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { DATA_DIR, APP_ROOT } = require('./vault');
const { htmlToText, parseQuoteTitle } = require('./html2text');

const DB_FILE = path.join(DATA_DIR, 'archive.sqlite');
const ROOT = APP_ROOT;

const STOP = new Set([
  '的', '了', '和', '是', '就', '都', '而', '及', '与', '着', '或', '一个', '没有', '我们', '你们', '他们',
  'the', 'a', 'an', 'of', 'to', 'in', 'and', 'is', 'are', 'was', 'were', 'for', 'on', 'at', 'by', 'with',
]);
const WORD_RE = /[a-z0-9]+/g;

function tokenize(text) {
  const out = [];
  if (!text) return out;
  const s = String(text).toLowerCase();
  let m;
  WORD_RE.lastIndex = 0;
  while ((m = WORD_RE.exec(s))) {
    if (m[0].length > 1 && !STOP.has(m[0])) out.push(m[0]);
  }
  const cjk = s.match(/[\u4e00-\u9fa5\u3400-\u4dbf]+/g) || [];
  for (const run of cjk) {
    for (let i = 0; i < run.length; i++) {
      const ch = run[i];
      if (!STOP.has(ch)) out.push(ch);
      if (i + 1 < run.length) {
        const bi = run.slice(i, i + 2);
        if (!STOP.has(bi)) out.push(bi);
      }
    }
  }
  return out;
}

function extractTagsList(categoryStr, payload) {
  const set = new Set();
  const addRaw = (val) => {
    if (!val) return;
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string') addRaw(item);
        else if (item && typeof item === 'object' && item.tagName) addRaw(item.tagName);
      }
      return;
    }
    for (const part of String(val).split(/[\/,，·・|]+/)) {
      const clean = part.trim();
      if (clean && clean.length <= 24) set.add(clean);
    }
  };
  addRaw(categoryStr);
  if (payload && typeof payload === 'object') {
    if (payload.categories) {
      addRaw(payload.categories.primary);
      addRaw(payload.categories.secondary);
    }
    addRaw(payload.articlePrimaryCategory);
    addRaw(payload.articleSecondaryCategory);
    addRaw(payload.primaryHomeContentCategory);
    addRaw(payload.categoryName);
    addRaw(payload.tags);
    if (payload.circle && payload.circle.name) addRaw(payload.circle.name);
  }
  return [...set];
}

function toChinaDateStr(ms) {
  const n = Number(ms || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function splitSearchWords(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.flatMap((x) => splitSearchWords(x));
  }
  return String(input)
    .split(/[\s,，;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseInlineSearchSyntax(rawQuery) {
  const out = {
    generalWords: [],
    mustWords: [],
    anyWords: [],
    exactPhrases: [],
    excludeWords: [],
    titleWords: [],
    bodyWords: [],
    authors: [],
    tags: [],
    examYears: [],
    regions: [],
    ids: [],
    hasOrOperator: false,
  };
  let s = String(rawQuery || '').trim();
  if (!s) return out;

  // Extract quoted exact phrases ("..." or “...”)
  s = s.replace(/["“]([^"”]{1,80})["”]/g, (_, phrase) => {
    const clean = String(phrase || '').trim();
    if (clean) out.exactPhrases.push(clean);
    return ' ';
  });

  const tokens = s.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (/^(?:OR|\|)$/i.test(tok)) {
      out.hasOrOperator = true;
      continue;
    }
    if (/^AND$/i.test(tok)) continue;

    const fieldM = tok.match(/^(title|标题|body|正文|content|author|作者|tag|cat|分类|year|年份|region|地区|id)[:：](.+)$/i);
    if (fieldM) {
      const k = fieldM[1].toLowerCase();
      const v = fieldM[2].trim();
      if (!v) continue;
      if (k === 'title' || k === '标题') out.titleWords.push(v);
      else if (k === 'body' || k === '正文' || k === 'content') out.bodyWords.push(v);
      else if (k === 'author' || k === '作者') out.authors.push(v);
      else if (k === 'tag' || k === 'cat' || k === '分类') out.tags.push(v);
      else if (k === 'year' || k === '年份') out.examYears.push(v);
      else if (k === 'region' || k === '地区') out.regions.push(v);
      else if (k === 'id') out.ids.push(v);
      continue;
    }

    if ((tok.startsWith('-') || tok.startsWith('!')) && tok.length > 1) {
      out.excludeWords.push(tok.slice(1).trim());
      continue;
    }
    if (tok.startsWith('+') && tok.length > 1) {
      out.mustWords.push(tok.slice(1).trim());
      continue;
    }
    out.generalWords.push(tok);
  }
  return out;
}

function clampInt(val, def, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.trunc(n), min), max);
}

function hasUnsafeQuantifiedGroup(p) {
  let escaped = false;
  let inClass = false;
  const stack = [];
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (inClass) {
      if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '[') { inClass = true; continue; }
    if (ch === '(') {
      if (stack.length > 0) stack[stack.length - 1].hasSubGroup = true;
      stack.push({ hasAlt: false, hasQuant: false, hasSubGroup: false });
      continue;
    }
    if (ch === '|' && stack.length > 0) {
      stack[stack.length - 1].hasAlt = true;
      continue;
    }
    if (ch === ')') {
      const top = stack.pop();
      if (!top) continue;
      const next = p[i + 1] || '';
      const groupQuantified = next === '+' || next === '*' || next === '{';
      if (groupQuantified && (top.hasAlt || top.hasQuant || top.hasSubGroup)) {
        return true;
      }
      if (stack.length > 0) {
        if (top.hasQuant || groupQuantified) stack[stack.length - 1].hasQuant = true;
        if (top.hasAlt) stack[stack.length - 1].hasAlt = true;
      }
      continue;
    }
    if ((ch === '+' || ch === '*' || ch === '{') && stack.length > 0) {
      stack[stack.length - 1].hasQuant = true;
    }
  }
  return false;
}

function hasExcessiveQuantifiers(p) {
  let escaped = false;
  let inClass = false;
  let prevBroad = false;
  let broadQuants = 0;
  let totalVarQuants = 0;
  const groupStack = [];
  const markBroad = () => {
    prevBroad = true;
    if (groupStack.length > 0) groupStack[groupStack.length - 1].hasBroad = true;
  };
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (escaped) {
      escaped = false;
      if (ch === 's' || ch === 'S' || ch === 'w' || ch === 'W' || ch === 'd' || ch === 'D' || ch === 'p' || ch === 'P') {
        markBroad();
      } else {
        prevBroad = false;
      }
      continue;
    }
    if (ch === '\\') { escaped = true; continue; }
    if (inClass) {
      if (ch === ']') {
        inClass = false;
        markBroad();
      }
      continue;
    }
    if (ch === '[') { inClass = true; prevBroad = false; continue; }
    if (ch === '(') {
      groupStack.push({ hasBroad: false });
      prevBroad = false;
      // Skip non-capturing / lookaround prefix (?..., (?<=, (?<!, (?<name>
      if (p[i + 1] === '?') {
        const next2 = p[i + 2] || '';
        if (next2 === ':' || next2 === '=' || next2 === '!') {
          i += 2;
        } else if (next2 === '<' && (p[i + 3] === '=' || p[i + 3] === '!')) {
          i += 3;
        } else if (next2 === '<') {
          const endName = p.indexOf('>', i + 3);
          if (endName > i + 2) i = endName;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === ')') {
      const top = groupStack.pop();
      const hadBroad = Boolean(top && top.hasBroad);
      if (hadBroad && groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasBroad = true;
      }
      prevBroad = hadBroad;
      continue;
    }
    if (ch === '.') { markBroad(); continue; }
    if (ch === '*' || ch === '+') {
      totalVarQuants++;
      if (prevBroad) broadQuants++;
      prevBroad = false;
      continue;
    }
    if (ch === '{') {
      const close = p.indexOf('}', i + 1);
      if (close > i) {
        const body = p.slice(i + 1, close);
        const m = body.match(/^(\d+)(,(\d*))?$/);
        if (m) {
          const min = Number(m[1]);
          const hasComma = Boolean(m[2]);
          const max = m[3] ? Number(m[3]) : Infinity;
          if (hasComma && max !== min) {
            totalVarQuants++;
            if (prevBroad || max === Infinity || max - min > 8) broadQuants++;
          }
          i = close;
          prevBroad = false;
          continue;
        }
      }
    }
    if (ch !== '?') prevBroad = false;
  }
  return broadQuants > 1 || totalVarQuants > 2;
}

function buildSafeRegex(pattern) {
  const p = String(pattern || '').trim();
  if (!p) return { regex: null, error: '' };
  if (p.length > 80) return { regex: null, error: 'regex_too_long' };
  // Reject nested quantifiers, quantified alternations, backreferences, and multi-wildcard polynomial ReDoS
  if (
    /(\+|\*|\{\d+,\d*\})[\s)]*(\+|\*|\?|\{)/.test(p) ||
    /\\[1-9]/.test(p) ||
    hasUnsafeQuantifiedGroup(p) ||
    hasExcessiveQuantifiers(p)
  ) {
    return { regex: null, error: 'regex_unsafe_quantifier' };
  }
  try {
    return { regex: new RegExp(p, 'i'), error: '' };
  } catch {
    return { regex: null, error: 'regex_invalid_syntax' };
  }
}

function normalizeGradeCode(g) {
  const s = String(g || '').trim().toLowerCase();
  if (s === '2' || s === 'senior' || s === '高中' || s === '高考') return '2';
  if (s === '1' || s === 'junior' || s === '初中' || s === '中考') return '1';
  if (s === '3' || s === 'primary' || s === '小学' || s === '小升初') return '3';
  return '';
}

function matchesGradeConstraint(item, targetGrades, strictGrade = false) {
  if (!Array.isArray(targetGrades) || !targetGrades.length) return true;
  const targets = new Set(targetGrades.map(normalizeGradeCode).filter(Boolean));
  if (!targets.size) return true;

  const detected = new Set();
  const rawGrades = String(item.grades || '').trim();
  if (rawGrades) {
    if (/高中|高考|高一|高二|高三/.test(rawGrades)) detected.add('2');
    if (/初中|中考|初一|初二|初三/.test(rawGrades)) detected.add('1');
    if (/小学|小升初/.test(rawGrades)) detected.add('3');
    // Zhitiao article.grades internal numeric codes: 3/31..33 = 高中, 2/21..23 = 初中, 1/11..16 = 小学, 321/40/99 = all
    for (const part of rawGrades.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean)) {
      if (part === '321' || part === '40' || part === '99') {
        detected.add('2');
        detected.add('1');
        detected.add('3');
      } else if (part === '3' || /^3[1-3]$/.test(part)) {
        detected.add('2');
      } else if (part === '2' || /^2[1-3]$/.test(part)) {
        detected.add('1');
      } else if (part === '1' || /^1[1-6]$/.test(part)) {
        detected.add('3');
      }
    }
  }

  const metaText = `${item.title || ''} ${item.subtitle || ''} ${(item.categories || []).join(' ')}`;
  if (/高中|高考|高一|高二|高三/.test(metaText)) detected.add('2');
  if (/初中|中考|初一|初二|初三/.test(metaText)) detected.add('1');
  if (/小学|小升初|看图写话/.test(metaText)) detected.add('3');

  for (const t of targets) {
    if (detected.has(t)) return true;
  }
  if (detected.size === 0) return !strictGrade;
  return false;
}

function normalizeAdvancedSpec(raw = {}) {
  const inline = parseInlineSearchSyntax(raw.q || raw.word || '');
  const logic = raw.logic === 'or' || (raw.logic !== 'and' && inline.hasOrOperator) ? 'or' : 'and';
  const allowedFields = new Set(['title', 'subtitle', 'content', 'author', 'category', 'id']);
  const rawFields = Array.isArray(raw.fields) ? raw.fields.filter((f) => allowedFields.has(f)) : [];
  const fields = rawFields.length ? rawFields : ['title', 'subtitle', 'content', 'author', 'category', 'id'];

  const allowedKinds = new Set(['article', 'quote', 'fanwen', 'topic', 'post']);
  const kinds = Array.isArray(raw.kinds) ? raw.kinds.filter((k) => allowedKinds.has(k)) : [];
  const grades = Array.isArray(raw.grades) ? raw.grades.map(normalizeGradeCode).filter(Boolean) : [];
  const categories = [...new Set([...splitSearchWords(raw.categories), ...inline.tags])];
  const genres = [...new Set(splitSearchWords(raw.genres))];
  const exactPhrases = [...new Set([...(raw.exactPhrase ? [String(raw.exactPhrase).trim()] : []), ...inline.exactPhrases].filter(Boolean))];
  const mustWords = [...new Set([...splitSearchWords(raw.mustWords), ...inline.mustWords])];
  const anyWords = [...new Set(splitSearchWords(raw.anyWords))];
  const excludeWords = [...new Set([...splitSearchWords(raw.excludeWords), ...inline.excludeWords])];
  const authors = [...new Set([...(raw.author ? [String(raw.author).trim()] : []), ...inline.authors].filter(Boolean))];
  const examYears = [...new Set([...(raw.examYear ? [String(raw.examYear).trim()] : []), ...inline.examYears].filter(Boolean))];
  const regions = [...new Set([...(raw.region ? [String(raw.region).trim()] : []), ...inline.regions].filter(Boolean))];
  const ids = [...new Set([...(raw.id ? [String(raw.id).trim()] : []), ...inline.ids].filter(Boolean))];

  const { regex, error: regexError } = buildSafeRegex(raw.regex);
  const minWords = Math.max(0, Number(raw.minWords || 0) || 0);
  const maxWords = Math.max(0, Number(raw.maxWords || 0) || 0);
  const minHot = Math.max(0, Number(raw.minHot || 0) || 0);
  const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.dateFrom || '').trim()) ? String(raw.dateFrom).trim() : '';
  const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.dateTo || '').trim()) ? String(raw.dateTo).trim() : '';
  const validSorts = new Set(['relevance', 'newest', 'oldest', 'hot_desc', 'words_desc', 'words_asc', 'archived_desc']);
  const sort = validSorts.has(raw.sort) ? raw.sort : 'relevance';
  const source = ['hybrid', 'online', 'local'].includes(raw.source) ? raw.source : 'hybrid';
  const page = Math.max(1, Number(raw.page || 1) || 1);
  const size = Math.min(Math.max(1, Number(raw.size || 24) || 24), 60);

  return {
    rawQ: String(raw.q || raw.word || '').trim(),
    generalWords: inline.generalWords,
    logic,
    mustWords,
    anyWords,
    exactPhrases,
    excludeWords,
    titleWords: inline.titleWords,
    bodyWords: inline.bodyWords,
    authors,
    ids,
    regex,
    regexPattern: String(raw.regex || '').trim(),
    regexError,
    fields,
    source,
    kinds,
    grades,
    strictGrade: Boolean(raw.strictGrade),
    categories,
    genres,
    examYears,
    regions,
    dateFrom,
    dateTo,
    minWords,
    maxWords,
    minHot,
    hasCover: Boolean(raw.hasCover),
    hasImages: Boolean(raw.hasImages),
    hasNotes: Boolean(raw.hasNotes),
    hasAudio: Boolean(raw.hasAudio),
    archivedOnly: Boolean(raw.archivedOnly),
    quotePipeOnly: Boolean(raw.quotePipeOnly),
    sort,
    page,
    size,
  };
}

function evaluateAdvancedFilter(item, fullBodyText, spec) {
  // 1. Exact ID match
  if (spec.ids.length > 0 && !spec.ids.includes(String(item.id))) return false;

  // 2. Content kind / subKind multi-select
  if (spec.kinds.length > 0) {
    const kindMatched = spec.kinds.some((k) => {
      if (k === 'quote') return item.subKind === 'quote' || item.isQuote;
      if (k === 'fanwen') return item.subKind === 'fanwen' || item.isModelEssay;
      if (k === 'topic') return item.kind === 'topic';
      if (k === 'post') return item.kind === 'post';
      if (k === 'article') return item.kind === 'article' && !item.isQuote;
      return false;
    });
    if (!kindMatched) return false;
  }

  // 3. Feature flags
  if (spec.archivedOnly && !item.isArchived) return false;
  if (spec.hasCover && !item.hasCover) return false;
  if (spec.hasImages && !item.hasImages) return false;
  if (spec.hasNotes && !item.hasNotes) return false;
  if (spec.hasAudio && !item.hasAudio) return false;
  if (spec.quotePipeOnly && !item.isQuote) return false;

  // 4. Numeric ranges (word count & hot score)
  if (spec.minHot > 0 && Number(item.hotScore || 0) < spec.minHot) return false;
  if (spec.minWords > 0 || spec.maxWords > 0) {
    const wc = Number(item.wordCount || 0);
    if (wc <= 0) return false;
    if (spec.minWords > 0 && wc < spec.minWords) return false;
    if (spec.maxWords > 0 && wc > spec.maxWords) return false;
  }

  // 5. Date range (YYYY-MM-DD in Asia/Shanghai)
  if (spec.dateFrom || spec.dateTo) {
    const dStr = toChinaDateStr(item.dateTs || item.archivedAt);
    if (!dStr) return false;
    if (spec.dateFrom && dStr < spec.dateFrom) return false;
    if (spec.dateTo && dStr > spec.dateTo) return false;
  }

  // 6. Grade constraint
  if (spec.grades.length > 0 && !matchesGradeConstraint(item, spec.grades, spec.strictGrade)) return false;

  // Prepare lowercase field texts for keyword/metadata checks
  const titleL = String(item.title || '').toLowerCase();
  const subL = String(item.subtitle || '').toLowerCase();
  const authorL = String(item.author || '').toLowerCase();
  const catL = (item.categories || []).join(' ').toLowerCase();
  const bodyL = String(fullBodyText || item.snippet || '').toLowerCase();
  const idL = String(item.id || '').toLowerCase();
  const allL = `${titleL}\n${subL}\n${authorL}\n${catL}\n${bodyL}\n${idL}`;

  // 7. Author, Category, Genre, Exam Year, Region
  if (spec.authors.length > 0) {
    const authorOk = spec.authors.some((a) => authorL.includes(a.toLowerCase()));
    if (!authorOk) return false;
  }
  if (spec.categories.length > 0) {
    const catTarget = `${catL} ${titleL} ${subL}`;
    const catOk = spec.categories.some((c) => catTarget.includes(c.toLowerCase()));
    if (!catOk) return false;
  }
  if (spec.genres.length > 0) {
    const genreOk = spec.genres.some((g) => allL.includes(g.toLowerCase()));
    if (!genreOk) return false;
  }
  if (spec.examYears.length > 0) {
    const dateYear = toChinaDateStr(item.dateTs).slice(0, 4);
    const yrTarget = `${titleL} ${subL} ${catL} ${dateYear}`;
    const yrOk = spec.examYears.some((y) => yrTarget.includes(y.toLowerCase()));
    if (!yrOk) return false;
  }
  if (spec.regions.length > 0) {
    const regOk = spec.regions.some((r) => allL.includes(r.toLowerCase()));
    if (!regOk) return false;
  }

  // 8. Field-scoped text pool for keyword rules
  const fieldParts = [];
  for (const f of spec.fields) {
    if (f === 'title') fieldParts.push(titleL);
    else if (f === 'subtitle') fieldParts.push(subL);
    else if (f === 'content') fieldParts.push(bodyL);
    else if (f === 'author') fieldParts.push(authorL);
    else if (f === 'category') fieldParts.push(catL);
    else if (f === 'id') fieldParts.push(idL);
  }
  const scopedL = fieldParts.join('\n');

  // Exclude words (NOT across all visible fields)
  for (const ex of spec.excludeWords) {
    if (allL.includes(ex.toLowerCase())) return false;
  }
  // Exact phrases
  for (const ph of spec.exactPhrases) {
    if (!scopedL.includes(ph.toLowerCase())) return false;
  }
  // Must words (AND)
  for (const mw of spec.mustWords) {
    if (!scopedL.includes(mw.toLowerCase())) return false;
  }
  // Title / Body explicit field operators
  for (const tw of spec.titleWords) {
    if (!titleL.includes(tw.toLowerCase())) return false;
  }
  for (const bw of spec.bodyWords) {
    if (!bodyL.includes(bw.toLowerCase())) return false;
  }
  // General words (AND vs OR)
  if (spec.generalWords.length > 0) {
    if (spec.logic === 'or') {
      if (!spec.generalWords.some((w) => scopedL.includes(w.toLowerCase()))) return false;
    } else {
      for (const gw of spec.generalWords) {
        if (!scopedL.includes(gw.toLowerCase())) return false;
      }
    }
  }
  // Any words (OR)
  if (spec.anyWords.length > 0) {
    if (!spec.anyWords.some((aw) => scopedL.includes(aw.toLowerCase()))) return false;
  }
  // Optional safe regex (capped input length to prevent linear scan spikes)
  if (spec.regex && !spec.regex.test(scopedL.slice(0, 8000))) return false;

  return true;
}

function sortSearchHits(list, sortMode = 'relevance') {
  const arr = [...list];
  if (sortMode === 'newest') {
    arr.sort((a, b) => (b.dateTs || b.archivedAt || 0) - (a.dateTs || a.archivedAt || 0) || (b.score || 0) - (a.score || 0));
  } else if (sortMode === 'oldest') {
    arr.sort((a, b) => (a.dateTs || a.archivedAt || 9e15) - (b.dateTs || b.archivedAt || 9e15));
  } else if (sortMode === 'hot_desc') {
    arr.sort((a, b) => (b.hotScore || 0) - (a.hotScore || 0) || (b.score || 0) - (a.score || 0));
  } else if (sortMode === 'words_desc') {
    arr.sort((a, b) => (b.wordCount || 0) - (a.wordCount || 0) || (b.score || 0) - (a.score || 0));
  } else if (sortMode === 'words_asc') {
    arr.sort((a, b) => (a.wordCount || 999999) - (b.wordCount || 999999) || (b.score || 0) - (a.score || 0));
  } else if (sortMode === 'archived_desc') {
    arr.sort((a, b) => (b.archivedAt || 0) - (a.archivedAt || 0) || (b.score || 0) - (a.score || 0));
  } else {
    arr.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.hotScore || 0) - (a.hotScore || 0));
  }
  return arr;
}

function termWeight(t) {
  if (/^[a-z0-9]+$/.test(t)) return 1.2;
  if (t.length >= 2) return 1.0;
  return 0.35;
}

const EXPOSURE_PRESETS = {
  shared_readonly: {
    home_daily: true,
    fanwen: true,
    discover: true,
    search: true,
    collections: true,
    monthly: true,
    plans: true,
    flashcards: true,
    article_detail: true,
    post_detail: true,
    topic_detail: true,
    comments_readonly: true,
    audio_tts: true,
    single_download: true,
    batch_download: true,
    local_archive_search: true,
    owner_cloud_favorites: false,
    ai_tools: false,
  },
  self_full: {
    home_daily: true,
    fanwen: true,
    discover: true,
    search: true,
    collections: true,
    monthly: true,
    plans: true,
    flashcards: true,
    article_detail: true,
    post_detail: true,
    topic_detail: true,
    comments_readonly: true,
    audio_tts: true,
    single_download: true,
    batch_download: true,
    local_archive_search: true,
    owner_cloud_favorites: true,
    ai_tools: true,
  },
  offline_vault: {
    home_daily: true,
    fanwen: true,
    discover: true,
    search: true,
    collections: true,
    monthly: true,
    plans: true,
    flashcards: true,
    article_detail: true,
    post_detail: true,
    topic_detail: true,
    comments_readonly: false,
    audio_tts: true,
    single_download: true,
    batch_download: true,
    local_archive_search: true,
    owner_cloud_favorites: false,
    ai_tools: false,
  },
};

const DEFAULT_SETTINGS = {
  gateMode: 'open', // 'open' | 'passcode' | 'invite'
  offlineOnly: false,
  defaultGrade: '2', // 'all' | '1' | '2' | '3'
  rateLimitPerMin: 120,
  batchZipPerHour: 10,
  dailyCrawlLimit: 200,
  cacheTtlSec: 1800,
  mediaProxyDefault: false, // Route Zhitiao CDN images through /api/v1/media-proxy by default (CF Tunnel fix)
  autoCleanupEnabled: true,
  cleanupIntervalHours: 6,
  mediaCacheMaxMb: 300,
  mediaCacheMaxAgeDays: 14,
  tempZipMaxAgeMin: 30,
  auditLogMaxRows: 2000,
  siteTitle: '纸条文库',
  siteSubtitle: '离线友好 · 纯净阅读与检索',
  exposureProfile: 'shared_readonly',
  exposure: { ...EXPOSURE_PRESETS.shared_readonly },
};

class Store {
  constructor(dbFile = DB_FILE) {
    this.dbFile = dbFile || DB_FILE;
    const dbDir = path.dirname(this.dbFile);
    if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;');
    this._settingsCache = null;
    this.initSchema();

    // In-memory LRU hot cache (max 500 entries)
    this.lru = new Map();
    this.lruMax = 500;

    // In-memory inverted index hydrated from archive_docs (properly tracks DF on overwrite/delete)
    this.docs = new Map(); // doc_key -> { doc_key, kind, item_id, title, subtitle, author, cover_pic, category, grades, plain_text, has_audio, source_ts, archived_at, _tf }
    this.postings = new Map(); // term -> Map(doc_key -> tf)
    this.df = new Map();

    // Cached blacklist rules
    this._blacklist = [];
    this.reloadBlacklist();
    this.hydrateIndex();
    this.seedInitialArchiveIfEmpty();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS archive_docs (
        doc_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        item_id TEXT NOT NULL,
        title TEXT DEFAULT '',
        subtitle TEXT DEFAULT '',
        author TEXT DEFAULT '',
        cover_pic TEXT DEFAULT '',
        category TEXT DEFAULT '',
        grades TEXT DEFAULT '',
        plain_text TEXT DEFAULT '',
        payload_json TEXT NOT NULL,
        has_audio INTEGER DEFAULT 0,
        source_ts INTEGER DEFAULT 0,
        archived_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_archive_kind_id ON archive_docs(kind, item_id);
      CREATE INDEX IF NOT EXISTS idx_archive_at ON archive_docs(archived_at DESC);

      CREATE TABLE IF NOT EXISTS feed_cache (
        cache_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invite_codes (
        code TEXT PRIMARY KEY,
        note TEXT DEFAULT '',
        max_uses INTEGER DEFAULT 0,
        used_count INTEGER DEFAULT 0,
        expires_at INTEGER DEFAULT 0,
        enabled INTEGER DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS blacklist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rule_type TEXT NOT NULL,
        value TEXT NOT NULL,
        note TEXT DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS crawl_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        label TEXT DEFAULT '',
        status TEXT NOT NULL,
        total_items INTEGER DEFAULT 0,
        done_items INTEGER DEFAULT 0,
        failed_items INTEGER DEFAULT 0,
        error_msg TEXT DEFAULT '',
        items_json TEXT DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ip_bans (
        ip TEXT PRIMARY KEY,
        reason TEXT DEFAULT '',
        expires_at INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        ip TEXT DEFAULT '',
        actor TEXT DEFAULT 'visitor',
        event TEXT NOT NULL,
        path TEXT DEFAULT '',
        status INTEGER DEFAULT 200,
        detail TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(ts DESC);
    `);

    // Ensure default settings exist
    const existing = this.db.prepare('SELECT key FROM settings').all();
    const keys = new Set(existing.map((r) => r.key));
    const ins = this.db.prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)');
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      if (!keys.has(k)) ins.run(k, JSON.stringify(v));
    }
  }

  // ---------- LRU Helper ----------
  lruGet(key) {
    const hit = this.lru.get(key);
    if (!hit) return null;
    if (hit.exp && hit.exp < Date.now()) {
      this.lru.delete(key);
      return null;
    }
    this.lru.delete(key);
    this.lru.set(key, hit);
    return hit.val;
  }

  lruSet(key, val, ttlMs = 300000) {
    if (this.lru.has(key)) this.lru.delete(key);
    else if (this.lru.size >= this.lruMax) {
      const oldest = this.lru.keys().next().value;
      if (oldest !== undefined) this.lru.delete(oldest);
    }
    this.lru.set(key, { val, exp: ttlMs > 0 ? Date.now() + ttlMs : 0 });
  }

  lruClear() {
    this.lru.clear();
  }

  // ---------- Settings ----------
  getSettings() {
    if (this._settingsCache) {
      return { ...this._settingsCache, exposure: { ...this._settingsCache.exposure } };
    }
    const rows = this.db.prepare('SELECT key, value_json FROM settings').all();
    const out = { ...DEFAULT_SETTINGS, exposure: { ...DEFAULT_SETTINGS.exposure } };
    for (const r of rows) {
      try {
        const val = JSON.parse(r.value_json);
        if (r.key === 'exposure' && val && typeof val === 'object') {
          out.exposure = { ...DEFAULT_SETTINGS.exposure, ...val };
        } else {
          out[r.key] = val;
        }
      } catch {}
    }
    this._settingsCache = { ...out, exposure: { ...out.exposure } };
    return out;
  }

  updateSettings(patch) {
    const cur = this.getSettings();
    const next = { ...cur };
    const ins = this.db.prepare('INSERT OR REPLACE INTO settings (key, value_json) VALUES (?, ?)');

    if (patch.exposureProfile && EXPOSURE_PRESETS[patch.exposureProfile]) {
      next.exposureProfile = patch.exposureProfile;
      next.exposure = { ...EXPOSURE_PRESETS[patch.exposureProfile] };
      if (patch.exposureProfile === 'offline_vault') next.offlineOnly = true;
      else if (patch.offlineOnly === undefined && cur.exposureProfile === 'offline_vault') next.offlineOnly = false;
    }
    if (patch.exposure && typeof patch.exposure === 'object') {
      next.exposure = { ...next.exposure, ...patch.exposure };
      if (!patch.exposureProfile) next.exposureProfile = 'custom';
    }
    for (const k of ['gateMode', 'offlineOnly', 'defaultGrade', 'rateLimitPerMin', 'batchZipPerHour', 'dailyCrawlLimit', 'cacheTtlSec', 'siteTitle', 'siteSubtitle']) {
      if (patch[k] !== undefined) next[k] = patch[k];
    }
    if (patch.mediaProxyDefault !== undefined) next.mediaProxyDefault = Boolean(patch.mediaProxyDefault);
    if (patch.autoCleanupEnabled !== undefined) next.autoCleanupEnabled = Boolean(patch.autoCleanupEnabled);
    if (patch.cleanupIntervalHours !== undefined) {
      next.cleanupIntervalHours = Math.max(1, Math.min(720, Math.round(Number(patch.cleanupIntervalHours) || 6)));
    }
    if (patch.mediaCacheMaxMb !== undefined) {
      next.mediaCacheMaxMb = Math.max(20, Math.min(10240, Math.round(Number(patch.mediaCacheMaxMb) || 300)));
    }
    if (patch.mediaCacheMaxAgeDays !== undefined) {
      next.mediaCacheMaxAgeDays = Math.max(1, Math.min(365, Math.round(Number(patch.mediaCacheMaxAgeDays) || 14)));
    }
    if (patch.tempZipMaxAgeMin !== undefined) {
      next.tempZipMaxAgeMin = Math.max(5, Math.min(1440, Math.round(Number(patch.tempZipMaxAgeMin) || 30)));
    }
    if (patch.auditLogMaxRows !== undefined) {
      next.auditLogMaxRows = Math.max(100, Math.min(50000, Math.round(Number(patch.auditLogMaxRows) || 2000)));
    }

    for (const [k, v] of Object.entries(next)) {
      if (k in DEFAULT_SETTINGS) ins.run(k, JSON.stringify(v));
    }
    this._settingsCache = { ...next, exposure: { ...next.exposure } };
    return next;
  }

  // ---------- Feed Cache (Persistent across restarts + Offline fallback) ----------
  getFeedCache(cacheKey, allowStale = false) {
    const lruHit = this.lruGet('fc:' + cacheKey);
    if (lruHit !== null) return { hit: true, stale: false, data: lruHit };

    const row = this.db.prepare('SELECT payload_json, expires_at, updated_at FROM feed_cache WHERE cache_key = ?').get(cacheKey);
    if (!row) return { hit: false, stale: false, data: null };
    const now = Date.now();
    const isStale = row.expires_at < now;
    if (isStale && !allowStale) return { hit: false, stale: true, data: null };
    try {
      const data = JSON.parse(row.payload_json);
      if (!isStale) this.lruSet('fc:' + cacheKey, data, Math.min(row.expires_at - now, 120000));
      return { hit: true, stale: isStale, data, updatedAt: row.updated_at };
    } catch {
      return { hit: false, stale: false, data: null };
    }
  }

  setFeedCache(cacheKey, data, ttlSec = 600) {
    const now = Date.now();
    const exp = now + Math.max(10, Number(ttlSec || 600)) * 1000;
    const json = JSON.stringify(data);
    this.db
      .prepare('INSERT OR REPLACE INTO feed_cache (cache_key, payload_json, updated_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(cacheKey, json, now, exp);
    this.lruSet('fc:' + cacheKey, data, Math.min(ttlSec * 1000, 120000));
  }

  clearFeedCache() {
    this.db.exec('DELETE FROM feed_cache');
    this.lruClear();
  }

  feedCacheStats() {
    const now = Date.now();
    const total = this.db.prepare('SELECT COUNT(*) AS c FROM feed_cache').get().c;
    const expired = this.db.prepare('SELECT COUNT(*) AS c FROM feed_cache WHERE expires_at < ?').get(now).c;
    return { total: Number(total || 0), expired: Number(expired || 0) };
  }

  pruneMaintenance({ auditLogMaxRows = 2000, purgeAllFeed = false, staleGraceMs = 7 * 24 * 3600 * 1000, skipFeedPrune = false } = {}) {
    const now = Date.now();
    let prunedFeedRows = 0;
    if (purgeAllFeed) {
      const feedInfo = this.db.prepare('DELETE FROM feed_cache').run();
      prunedFeedRows = Number((feedInfo && feedInfo.changes) || 0);
    } else if (!skipFeedPrune) {
      const cutoff = now - Math.max(0, Number(staleGraceMs || 0));
      const feedInfo = this.db.prepare('DELETE FROM feed_cache WHERE expires_at < ?').run(cutoff);
      prunedFeedRows = Number((feedInfo && feedInfo.changes) || 0);
    }
    if (purgeAllFeed) {
      this.lruClear();
    } else {
      for (const [k, v] of this.lru) {
        if (v && v.exp && v.exp < now) this.lru.delete(k);
      }
    }
    try {
      this.db.prepare('DELETE FROM ip_bans WHERE expires_at > 0 AND expires_at < ?').run(now);
    } catch {}
    let prunedAuditRows = 0;
    try {
      const keep = Math.max(100, Math.min(50000, Number(auditLogMaxRows || 2000)));
      const auditInfo = this.db
        .prepare('DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT ?)')
        .run(keep);
      prunedAuditRows = Number((auditInfo && auditInfo.changes) || 0);
    } catch {}
    try {
      this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
    } catch {}
    return { prunedFeedRows, prunedAuditRows };
  }

  // ---------- Permanent Content Archive & Inverted Index ----------
  _unindex(docKey) {
    const prev = this.docs.get(docKey);
    if (!prev) return;
    for (const t of prev._tf ? prev._tf.keys() : []) {
      const p = this.postings.get(t);
      if (!p) continue;
      p.delete(docKey);
      if (p.size === 0) {
        this.postings.delete(t);
        this.df.delete(t);
      } else {
        this.df.set(t, p.size);
      }
    }
    this.docs.delete(docKey);
  }

  _indexRow(row, payloadObj = null) {
    this._unindex(row.doc_key);
    let payload = payloadObj;
    if (!payload && row.payload_json) {
      try {
        payload = JSON.parse(row.payload_json);
      } catch {
        payload = null;
      }
    }
    const p = payload && typeof payload === 'object' ? payload : {};
    const plain = String(row.plain_text || '').slice(0, 24000);
    const htmlBlob = String(p.contentHtml || p.html || '');
    const exHtml = p.aiExample && p.aiExample.example ? String(p.aiExample.example) : '';
    const wordCount = Math.max(0, Number(p.wordCount || 0) || plain.replace(/\s+/g, '').length);
    const hasCover = Boolean(row.cover_pic);
    const hasImages = Boolean(
      hasCover ||
        (Array.isArray(p.images) && p.images.length > 0) ||
        /<img\b/i.test(htmlBlob) ||
        /<img\b/i.test(exHtml)
    );
    const hasNotes = Boolean(/TextRemarks|pic_article_notes_/i.test(htmlBlob) || /TextRemarks|pic_article_notes_/i.test(exHtml));
    const parsedT = row.kind === 'article' ? parseQuoteTitle(row.title || '', { coverPic: row.cover_pic, wordCount }) : { isQuote: false };
    const isQuote = Boolean(
      row.kind === 'article' &&
        !hasCover &&
        (parsedT.isQuote || (wordCount > 0 && wordCount <= 260 && /句子|名言|金句/.test(row.category || '')))
    );
    const tagsList = extractTagsList(row.category || '', p);
    const isModelEssay = Boolean(
      p.isModelEssay ||
        (row.kind === 'article' && /范文|满分|高分|标杆|议论文|记叙文/.test(`${row.category || ''} ${tagsList.join(' ')} ${row.title || ''} ${row.subtitle || ''}`))
    );
    const praiseCount = Number(p.praiseCount || p.praise_count || p.concernCount || 0) || 0;
    const collectCount = Number(p.collectCount || p.collect_count || 0) || 0;
    const commentCount = Number(p.commentCount || p.comment_count || 0) || 0;
    const hotScore = Math.max(
      Number(p.readCount || p.readNum || 0) || 0,
      Number(p.concernCount || 0) || 0,
      praiseCount,
      collectCount
    );
    const exampleNum = Number(p.exampleNum || (Array.isArray(p.linkArticles) ? p.linkArticles.length : 0) || (p.aiExample ? 1 : 0)) || 0;

    const entry = {
      doc_key: row.doc_key,
      kind: row.kind,
      item_id: row.item_id,
      title: row.title || '',
      subtitle: row.subtitle || '',
      author: row.author || '',
      cover_pic: row.cover_pic || '',
      category: row.category || '',
      tags_list: tagsList,
      grades: row.grades || '',
      plain_text: plain,
      word_count: wordCount,
      has_cover: hasCover,
      has_images: hasImages,
      has_notes: hasNotes,
      is_quote: isQuote,
      is_model_essay: isModelEssay,
      hot_score: hotScore,
      praise_count: praiseCount,
      collect_count: collectCount,
      comment_count: commentCount,
      example_num: exampleNum,
      has_audio: Number(row.has_audio || 0),
      source_ts: Number(row.source_ts || 0),
      archived_at: Number(row.archived_at || Date.now()),
      _tf: new Map(),
    };
    const toks = tokenize(`${entry.title} ${entry.subtitle} ${entry.author} ${entry.category} ${tagsList.join(' ')} ${entry.plain_text}`);
    for (const t of toks) entry._tf.set(t, (entry._tf.get(t) || 0) + 1);
    for (const [t, tf] of entry._tf) {
      let postMap = this.postings.get(t);
      if (!postMap) {
        postMap = new Map();
        this.postings.set(t, postMap);
      }
      postMap.set(entry.doc_key, tf);
      this.df.set(t, postMap.size);
    }
    this.docs.set(entry.doc_key, entry);
  }

  hydrateIndex() {
    const rows = this.db
      .prepare('SELECT doc_key, kind, item_id, title, subtitle, author, cover_pic, category, grades, plain_text, payload_json, has_audio, source_ts, archived_at FROM archive_docs')
      .all();
    for (const r of rows) this._indexRow(r);
  }

  saveArchiveDoc({ kind, itemId, title, subtitle, author, coverPic, category, grades, plainText, payload, hasAudio, sourceTs }) {
    const docKey = `${kind}:${itemId}`;
    const now = Date.now();
    const row = {
      doc_key: docKey,
      kind: String(kind),
      item_id: String(itemId),
      title: String(title || '').slice(0, 300),
      subtitle: String(subtitle || '').slice(0, 400),
      author: String(author || '').slice(0, 120),
      cover_pic: String(coverPic || ''),
      category: String(category || ''),
      grades: String(grades || ''),
      plain_text: String(plainText || '').slice(0, 30000),
      payload_json: JSON.stringify(payload),
      has_audio: hasAudio ? 1 : 0,
      source_ts: Number(sourceTs || 0),
      archived_at: now,
    };
    this.db
      .prepare(
        `INSERT OR REPLACE INTO archive_docs
        (doc_key, kind, item_id, title, subtitle, author, cover_pic, category, grades, plain_text, payload_json, has_audio, source_ts, archived_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.doc_key,
        row.kind,
        row.item_id,
        row.title,
        row.subtitle,
        row.author,
        row.cover_pic,
        row.category,
        row.grades,
        row.plain_text,
        row.payload_json,
        row.has_audio,
        row.source_ts,
        row.archived_at
      );
    this._indexRow(row, payload);
    this.lruSet('doc:' + docKey, { ...payload, archivedAt: now }, 300000);
    return { docKey, archivedAt: now };
  }

  getArchiveDoc(kind, itemId) {
    const docKey = `${kind}:${itemId}`;
    const lruHit = this.lruGet('doc:' + docKey);
    if (lruHit) return lruHit;
    const row = this.db.prepare('SELECT payload_json, archived_at FROM archive_docs WHERE doc_key = ?').get(docKey);
    if (!row) return null;
    try {
      const data = JSON.parse(row.payload_json);
      const out = { ...data, archivedAt: row.archived_at };
      this.lruSet('doc:' + docKey, out, 300000);
      return out;
    } catch {
      return null;
    }
  }

  hasArchiveDoc(kind, itemId) {
    return this.docs.has(`${kind}:${itemId}`);
  }

  deleteArchiveDoc(docKey) {
    const info = this.db.prepare('DELETE FROM archive_docs WHERE doc_key = ?').run(docKey);
    this._unindex(docKey);
    this.lru.delete('doc:' + docKey);
    return info.changes > 0;
  }

  getAllArchiveDocs({ kind = '', q = '' } = {}) {
    let rows = [];
    if (q && q.trim()) {
      const res = this.searchArchive(q.trim(), { kind, limit: 5000, offset: 0 });
      const stmt = this.db.prepare('SELECT doc_key, kind, item_id, title, payload_json, archived_at FROM archive_docs WHERE doc_key = ?');
      for (const h of res.hits || []) {
        const r = stmt.get(h.doc_key);
        if (r) rows.push(r);
      }
    } else {
      const where = kind ? 'WHERE kind = ?' : '';
      const args = kind ? [kind] : [];
      rows = this.db
        .prepare(`SELECT doc_key, kind, item_id, title, payload_json, archived_at FROM archive_docs ${where} ORDER BY archived_at DESC`)
        .all(...args);
    }
    const out = [];
    for (const r of rows) {
      try {
        const data = JSON.parse(r.payload_json);
        out.push({
          docKey: r.doc_key,
          kind: r.kind,
          id: r.item_id,
          title: r.title || '',
          archivedAt: r.archived_at,
          data: { ...data, archivedAt: r.archived_at },
        });
      } catch {}
    }
    return out;
  }

  importLocalSources({ sanitizeFn = (x) => x } = {}) {
    let imported = 0;
    let skipped = 0;

    const saveIfNewOrFuller = (entry) => {
      const docKey = `${entry.kind}:${entry.itemId}`;
      const existing = this.getArchiveDoc(entry.kind, entry.itemId);
      const newHtmlLen = String((entry.payload && (entry.payload.contentHtml || entry.payload.html || entry.payload.aiAnalysis)) || '').length;
      const oldHtmlLen = String((existing && (existing.contentHtml || existing.html || existing.aiAnalysis)) || '').length;
      if (existing && newHtmlLen <= oldHtmlLen) {
        skipped++;
        return;
      }
      const cleanPayload = sanitizeFn(entry.payload);
      this.saveArchiveDoc({ ...entry, payload: cleanPayload });
      imported++;
    };

    // 1. Scan api/dump/*.json (zero upstream traffic)
    const dumpDir = path.join(ROOT, 'dump');
    if (fs.existsSync(dumpDir)) {
      for (const f of fs.readdirSync(dumpDir).filter((n) => n.endsWith('.json'))) {
        try {
          const d = JSON.parse(fs.readFileSync(path.join(dumpDir, f), 'utf8'));
          if (!d || typeof d !== 'object') continue;
          if ((d.contentHtml || d.content) && d.id && d.title && !d.htmlContent) {
            const html = d.contentHtml || d.content || '';
            const text = d.text || htmlToText(html, { markdown: false });
            saveIfNewOrFuller({
              kind: 'article',
              itemId: String(d.id),
              title: d.title,
              subtitle: d.subtitle || '',
              author: d.author || '纸条君',
              coverPic: d.coverPic || '',
              category: ((d.categories && d.categories.primary) || d.articlePrimaryCategory || []).join('/'),
              grades: String(d.grades || ''),
              plainText: text,
              payload: { ...d, id: String(d.id), contentHtml: html, text },
              hasAudio: false,
              sourceTs: Number(d.date || 0),
            });
          } else if (d.id && (d.htmlContent || (d.author && d.text && f.includes('post')))) {
            const html = d.html || d.htmlContent || '';
            const text = d.text || htmlToText(html, { markdown: false });
            saveIfNewOrFuller({
              kind: 'post',
              itemId: String(d.id),
              title: d.conception || `${d.author || d.showName || '练笔'} · 帖子`,
              subtitle: d.circle ? d.circle.name : '',
              author: d.author || d.showName || '匿名用户',
              coverPic: (d.images && d.images[0] && d.images[0].picPath) || '',
              category: d.circle ? d.circle.name : '练笔',
              grades: '',
              plainText: text,
              payload: { ...d, id: String(d.id), html, text },
              hasAudio: false,
              sourceTs: Number(d.createTime || 0),
            });
          } else if (d.id && d.topic) {
            const plain = [d.topic, htmlToText(d.aiAnalysis || ''), htmlToText((d.aiExample && d.aiExample.example) || '')]
              .filter(Boolean)
              .join('\n');
            saveIfNewOrFuller({
              kind: 'topic',
              itemId: String(d.id),
              title: d.tags || `作文题 ${d.id}`,
              subtitle: String(d.topic).slice(0, 120),
              author: '纸条题库',
              coverPic: '',
              category: d.tags || '作文题',
              grades: String(d.grades || ''),
              plainText: plain,
              payload: { ...d, id: String(d.id) },
              hasAudio: false,
              sourceTs: 0,
            });
          }
        } catch {}
      }
    }

    // 2. Scan legacy index-store.json (historical indexed documents, stored under data/ or legacy api/ root)
    const legacyIndexCandidates = [
      path.join(DATA_DIR, 'legacy-index-store.json'),
      path.join(ROOT, 'index-store.json'),
    ];
    const legacyIndex = legacyIndexCandidates.find((p) => fs.existsSync(p));
    if (legacyIndex) {
      try {
        const idxData = JSON.parse(fs.readFileSync(legacyIndex, 'utf8'));
        for (const doc of (idxData && idxData.docs) || []) {
          if (!doc || !doc.id || !doc.text) continue;
          const parts = String(doc.id).split(':');
          const kind = ['article', 'post', 'topic'].includes(parts[0]) ? parts[0] : 'article';
          const itemId = parts[1] || String(doc.id);
          const meta = doc.meta || {};
          const text = String(doc.text || '').trim();
          const synthHtml = text
            .split(/\n+/)
            .map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
            .join('');
          const payload =
            kind === 'post'
              ? {
                  id: itemId,
                  author: meta.author || '纸条读者',
                  conception: doc.title || '',
                  content: text,
                  html: synthHtml,
                  text,
                  praiseCount: 0,
                  commentCount: 0,
                  collectCount: 0,
                  createTime: Number(meta.date || doc.ts || 0),
                  images: [],
                }
              : {
                  id: itemId,
                  title: doc.title || `文章 ${itemId}`,
                  subtitle: meta.subtitle || '',
                  author: meta.author || '纸条君',
                  date: Number(meta.date || doc.ts || 0),
                  coverPic: meta.coverPic || '',
                  categories: { primary: meta.category ? [meta.category] : [], secondary: [] },
                  grades: '',
                  wordCount: text.length,
                  contentLength: synthHtml.length,
                  contentHtml: synthHtml,
                  text,
                };
          saveIfNewOrFuller({
            kind,
            itemId,
            title: doc.title || `${kind} ${itemId}`,
            subtitle: meta.subtitle || '',
            author: meta.author || '纸条君',
            coverPic: meta.coverPic || '',
            category: meta.category || '',
            grades: '',
            plainText: text,
            payload,
            hasAudio: false,
            sourceTs: Number(meta.date || doc.ts || 0),
          });
        }
      } catch {}
    }

    return { ok: true, imported, skipped, total: this.archiveStats().total };
  }

  importJsonl(jsonlText, { sanitizeFn = (x) => x } = {}) {
    let imported = 0;
    let skipped = 0;
    for (const line of String(jsonlText || '').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const obj = JSON.parse(trimmed);
        const kind = ['article', 'post', 'topic'].includes(obj.kind) ? obj.kind : 'article';
        const data = obj.data || obj.payload || obj;
        const itemId = String(obj.id || data.id || '').trim();
        if (!itemId) {
          skipped++;
          continue;
        }
        const clean = sanitizeFn(data);
        const plain = clean.text || htmlToText(clean.contentHtml || clean.html || clean.aiAnalysis || '') || clean.topic || '';
        this.saveArchiveDoc({
          kind,
          itemId,
          title: obj.title || clean.title || clean.conception || clean.tags || `${kind} ${itemId}`,
          subtitle: clean.subtitle || '',
          author: clean.author || '纸条君',
          coverPic: clean.coverPic || '',
          category: (clean.categories && clean.categories.primary ? clean.categories.primary.join('/') : clean.tags) || '',
          grades: String(clean.grades || ''),
          plainText: plain,
          payload: clean,
          hasAudio: false,
          sourceTs: Number(clean.date || clean.createTime || 0),
        });
        imported++;
      } catch {
        skipped++;
      }
    }
    return { ok: true, imported, skipped, total: this.archiveStats().total };
  }

  listArchive({ kind = '', q = '', limit = 30, offset = 0 } = {}) {
    const lim = clampInt(limit, 30, 1, 100);
    const off = clampInt(offset, 0, 0, 100000);
    if (q && q.trim()) {
      return this.searchArchive(q.trim(), { kind, limit: lim, offset: off });
    }
    const where = kind ? 'WHERE kind = ?' : '';
    const args = kind ? [kind] : [];
    const hasBl = this._blacklist.length > 0;
    if (!hasBl) {
      const total = this.db.prepare(`SELECT COUNT(*) AS c FROM archive_docs ${where}`).get(...args).c;
      const rows = this.db
        .prepare(
          `SELECT doc_key, kind, item_id, title, subtitle, author, cover_pic, category, grades, has_audio, source_ts, archived_at, substr(plain_text, 1, 140) AS snippet
           FROM archive_docs ${where} ORDER BY archived_at DESC LIMIT ? OFFSET ?`
        )
        .all(...args, lim, off);
      return { total, offset: off, limit: lim, hits: rows };
    }
    const allRows = this.db
      .prepare(
        `SELECT doc_key, kind, item_id, title, subtitle, author, cover_pic, category, grades, has_audio, source_ts, archived_at, substr(plain_text, 1, 140) AS snippet
         FROM archive_docs ${where} ORDER BY archived_at DESC`
      )
      .all(...args)
      .filter((r) => !this.isDocBlacklisted({ kind: r.kind, id: r.item_id, title: r.title, text: r.snippet }));
    return { total: allRows.length, offset: off, limit: lim, hits: allRows.slice(off, off + lim) };
  }

  searchArchive(query, { kind = '', limit = 20, offset = 0 } = {}) {
    const lim = clampInt(limit, 20, 1, 100);
    const off = clampInt(offset, 0, 0, 100000);
    const qs = [...new Set(tokenize(query))];
    if (!qs.length) return { total: 0, offset: off, limit: lim, query, hits: [], took: 0 };

    const t0 = Date.now();
    const N = Math.max(this.docs.size, 1);
    const scores = new Map();
    const matched = new Map();

    for (const t of qs) {
      const p = this.postings.get(t);
      if (!p) continue;
      const df = this.df.get(t) || 1;
      const idf = Math.log(1 + N / df);
      const w = termWeight(t);
      for (const [docKey, tf] of p) {
        if (kind && !docKey.startsWith(kind + ':')) continue;
        const s = (1 + Math.log(tf)) * idf * w;
        scores.set(docKey, (scores.get(docKey) || 0) + s);
        matched.set(docKey, (matched.get(docKey) || 0) + 1);
      }
    }

    const ranked = [];
    for (const [docKey, sc] of scores) {
      const doc = this.docs.get(docKey);
      if (!doc || this.isDocBlacklisted(doc)) continue;
      const cov = (matched.get(docKey) || 0) / qs.length;
      let s = sc * (0.6 + 0.8 * cov);
      const tl = doc.title.toLowerCase();
      let th = 0;
      for (const t of qs) if (tl.includes(t)) th++;
      if (th) s *= 1 + 2 * Math.min(th / qs.length, 1);
      ranked.push({ doc, score: s, coverage: cov });
    }
    ranked.sort((a, b) => b.score - a.score);

    const hits = ranked.slice(off, off + lim).map(({ doc, score, coverage }) => ({
      doc_key: doc.doc_key,
      kind: doc.kind,
      item_id: doc.item_id,
      title: doc.title,
      subtitle: doc.subtitle,
      author: doc.author,
      cover_pic: doc.cover_pic,
      category: doc.category,
      grades: doc.grades,
      has_audio: doc.has_audio,
      archived_at: doc.archived_at,
      score: Number(score.toFixed(3)),
      coverage: Number(coverage.toFixed(2)),
      snippet: this._makeSnippet(doc.plain_text, qs),
    }));

    return { total: ranked.length, offset: off, limit: lim, query, hits, took: Date.now() - t0 };
  }

  _makeSnippet(src, terms) {
    if (!src) return '';
    const lower = src.toLowerCase();
    let pos = -1;
    for (const t of terms) {
      const i = lower.indexOf(t);
      if (i >= 0 && (pos < 0 || i < pos)) pos = i;
    }
    if (pos < 0) return src.slice(0, 140);
    const start = Math.max(0, pos - 48);
    const end = Math.min(src.length, pos + 112);
    return (start > 0 ? '…' : '') + src.slice(start, end).trim() + (end < src.length ? '…' : '');
  }

  _docToUnifiedItem(doc, score = 0, snippetTerms = []) {
    const subKind =
      doc.kind === 'post'
        ? 'post'
        : doc.kind === 'topic'
        ? 'topic'
        : doc.is_quote
        ? 'quote'
        : doc.is_model_essay
        ? 'fanwen'
        : 'article';
    return {
      uid: doc.doc_key,
      kind: doc.kind,
      subKind,
      id: doc.item_id,
      title: doc.title,
      subtitle: doc.subtitle,
      author: doc.author,
      coverPic: doc.cover_pic,
      categories: doc.tags_list || [],
      grades: doc.grades || '',
      snippet: snippetTerms.length ? this._makeSnippet(doc.plain_text, snippetTerms) : String(doc.plain_text || '').slice(0, 140),
      wordCount: doc.word_count || 0,
      dateTs: doc.source_ts || 0,
      archivedAt: doc.archived_at || 0,
      isArchived: true,
      hasCover: Boolean(doc.has_cover),
      hasImages: Boolean(doc.has_images),
      hasNotes: Boolean(doc.has_notes),
      hasAudio: Boolean(doc.has_audio),
      isQuote: Boolean(doc.is_quote),
      isModelEssay: Boolean(doc.is_model_essay),
      hotScore: doc.hot_score || 0,
      praiseCount: doc.praise_count || 0,
      collectCount: doc.collect_count || 0,
      exampleNum: doc.example_num || 0,
      score: Number((score || 0).toFixed(3)),
    };
  }

  getSearchFacets() {
    const byKind = { article: 0, quote: 0, fanwen: 0, topic: 0, post: 0 };
    const catCounts = new Map();
    const authorCounts = new Map();
    const yearSet = new Set();
    let totalDocs = 0;

    for (const doc of this.docs.values()) {
      if (this.isDocBlacklisted(doc)) continue;
      totalDocs++;
      if (doc.kind === 'post') byKind.post++;
      else if (doc.kind === 'topic') byKind.topic++;
      else if (doc.is_quote) byKind.quote++;
      else if (doc.is_model_essay) byKind.fanwen++;
      else byKind.article++;

      for (const tag of doc.tags_list || []) {
        if (!tag || tag.length > 14 || /^\d{4}$/.test(tag)) continue;
        catCounts.set(tag, (catCounts.get(tag) || 0) + 1);
      }
      if (doc.author && doc.author.length <= 20 && doc.author !== '匿名用户' && doc.author !== '该用户已注销') {
        authorCounts.set(doc.author, (authorCounts.get(doc.author) || 0) + 1);
      }
      const dYear = toChinaDateStr(doc.source_ts).slice(0, 4);
      if (/^20\d{2}$/.test(dYear)) yearSet.add(dYear);
      const yrMatches = `${doc.title} ${(doc.tags_list || []).join(' ')}`.match(/20(?:1\d|2\d)/g);
      if (yrMatches) for (const y of yrMatches) yearSet.add(y);
    }

    const topCategories = [...catCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 24)
      .map(([name, count]) => ({ name, count }));
    const topAuthors = [...authorCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([name, count]) => ({ name, count }));
    const years = [...yearSet].sort((a, b) => Number(b) - Number(a)).slice(0, 12);

    return { totalDocs, byKind, topCategories, topAuthors, years };
  }

  advancedSearchArchive(rawSpec = {}) {
    const t0 = Date.now();
    const spec = rawSpec && rawSpec.fields ? rawSpec : normalizeAdvancedSpec(rawSpec);
    const queryBag = [
      ...spec.generalWords,
      ...spec.mustWords,
      ...spec.anyWords,
      ...spec.exactPhrases,
      ...spec.titleWords,
      ...spec.bodyWords,
    ].join(' ');
    const qs = [...new Set(tokenize(queryBag))];
    const N = Math.max(this.docs.size, 1);

    const hits = [];
    for (const doc of this.docs.values()) {
      if (this.isDocBlacklisted(doc)) continue;
      let sc = 0;
      if (qs.length > 0) {
        let matchedTerms = 0;
        for (const t of qs) {
          const tf = doc._tf ? doc._tf.get(t) : 0;
          if (!tf) continue;
          const df = this.df.get(t) || 1;
          sc += (1 + Math.log(tf)) * Math.log(1 + N / df) * termWeight(t);
          matchedTerms++;
        }
        const cov = matchedTerms / qs.length;
        sc *= 0.6 + 0.8 * cov;
        const tl = doc.title.toLowerCase();
        let th = 0;
        for (const t of qs) if (tl.includes(t)) th++;
        if (th) sc *= 1 + 2 * Math.min(th / qs.length, 1);
      } else {
        // Pure filter browse without keywords: favor recently archived & popular docs slightly
        sc = 1 + Math.log1p(doc.hot_score || 0) * 0.15;
      }

      const item = this._docToUnifiedItem(doc, sc, qs);
      if (!evaluateAdvancedFilter(item, doc.plain_text, spec)) continue;
      hits.push(item);
    }

    const sorted = sortSearchHits(hits, spec.sort);
    const off = (spec.page - 1) * spec.size;
    return {
      total: sorted.length,
      offset: off,
      limit: spec.size,
      took: Date.now() - t0,
      allHits: sorted,
      hits: sorted.slice(off, off + spec.size),
    };
  }

  archiveStats() {
    const byKind = {};
    const rows = this.db.prepare('SELECT kind, COUNT(*) AS c FROM archive_docs GROUP BY kind').all();
    let total = 0;
    for (const r of rows) {
      byKind[r.kind] = r.c;
      total += r.c;
    }
    const feedCount = this.db.prepare('SELECT COUNT(*) AS c FROM feed_cache').get().c;
    const dbBytes = fs.existsSync(this.dbFile) ? fs.statSync(this.dbFile).size : 0;
    return { total, byKind, terms: this.postings.size, feedCacheCount: feedCount, dbBytes };
  }

  seedInitialArchiveIfEmpty() {
    const count = this.db.prepare('SELECT COUNT(*) AS c FROM archive_docs').get().c;
    if (count > 0) return;
    const dumpDir = path.join(ROOT, 'dump');
    if (!fs.existsSync(dumpDir)) return;
    const trySeed = (file, handler) => {
      const full = path.join(dumpDir, file);
      if (!fs.existsSync(full)) return;
      try {
        handler(JSON.parse(fs.readFileSync(full, 'utf8')));
      } catch {}
    };
    for (const f of ['010_article_24793.json', '014_article_23532.json']) {
      trySeed(f, (d) => {
        if (!d || !d.id) return;
        const text = d.text || htmlToText(d.contentHtml || '');
        this.saveArchiveDoc({
          kind: 'article',
          itemId: String(d.id),
          title: d.title,
          subtitle: d.subtitle,
          author: d.author || '纸条君',
          coverPic: d.coverPic || '',
          category: (d.categories && d.categories.primary ? d.categories.primary.join('/') : '') || '',
          grades: String(d.grades || ''),
          plainText: text,
          payload: d,
          hasAudio: false,
          sourceTs: Number(d.date || 0),
        });
      });
    }
    trySeed('016_post_19575285.json', (d) => {
      if (!d || !d.id) return;
      this.saveArchiveDoc({
        kind: 'post',
        itemId: String(d.id),
        title: d.conception || `${d.author || '匿'} · 练笔`,
        subtitle: d.circle ? d.circle.name : '',
        author: d.author || '',
        coverPic: d.images && d.images[0] ? d.images[0].picPath : '',
        category: d.circle ? d.circle.name : '练笔',
        grades: '',
        plainText: d.text || d.content || '',
        payload: d,
        hasAudio: false,
        sourceTs: Number(d.createTime || 0),
      });
    });
    trySeed('024_topic_1.json', (d) => {
      if (!d || !d.id) return;
      this.saveArchiveDoc({
        kind: 'topic',
        itemId: String(d.id),
        title: d.tags || '作文真题',
        subtitle: String(d.topic || '').slice(0, 100),
        author: '纸条题库',
        coverPic: '',
        category: d.tags || '作文题',
        grades: String(d.grades || ''),
        plainText: `${d.topic || ''}\n${htmlToText(d.aiAnalysis || '')}\n${htmlToText((d.aiExample && d.aiExample.example) || '')}`,
        payload: d,
        hasAudio: false,
        sourceTs: 0,
      });
    });
  }

  // ---------- Blacklist ----------
  reloadBlacklist() {
    this._blacklist = this.db.prepare('SELECT id, rule_type, value, note, created_at FROM blacklist ORDER BY id DESC').all();
  }

  listBlacklist() {
    return this._blacklist;
  }

  addBlacklist(ruleType, value, note = '') {
    const rt = String(ruleType || '').trim();
    const val = String(value || '').trim();
    if (!['article', 'post', 'collection', 'topic', 'keyword'].includes(rt) || !val) throw new Error('bad_blacklist_rule');
    const info = this.db
      .prepare('INSERT INTO blacklist (rule_type, value, note, created_at) VALUES (?, ?, ?, ?)')
      .run(rt, val, String(note || '').slice(0, 200), Date.now());
    this.reloadBlacklist();
    return { id: Number(info.lastInsertRowid), rule_type: rt, value: val, note };
  }

  deleteBlacklist(id) {
    const info = this.db.prepare('DELETE FROM blacklist WHERE id = ?').run(Number(id));
    this.reloadBlacklist();
    return info.changes > 0;
  }

  isIdBlacklisted(ruleType, id) {
    const s = String(id || '');
    return this._blacklist.some((r) => r.rule_type === ruleType && r.value === s);
  }

  isTextBlacklisted(text) {
    if (!text) return false;
    const lower = String(text).toLowerCase();
    return this._blacklist.some((r) => r.rule_type === 'keyword' && lower.includes(r.value.toLowerCase()));
  }

  isDocBlacklisted(doc) {
    if (!doc) return false;
    if (this.isIdBlacklisted(doc.kind, doc.item_id)) return true;
    return this.isTextBlacklisted(`${doc.title || ''} ${doc.subtitle || ''} ${doc.plain_text || ''} ${doc.text || ''}`);
  }

  _inferItemKind(obj) {
    if (!obj || typeof obj !== 'object') return '';
    if (typeof obj.topic === 'string' || obj.aiAnalysis !== undefined) return 'topic';
    if (
      obj.conception !== undefined ||
      obj.htmlContent !== undefined ||
      obj.imgList !== undefined ||
      obj.paragraphId !== undefined ||
      (obj.circle && typeof obj.circle === 'object')
    ) {
      return 'post';
    }
    if (obj.name !== undefined && obj.title === undefined) return 'collection';
    if (obj.title !== undefined || obj.articleId !== undefined || obj.provenanceName !== undefined) return 'article';
    return '';
  }

  _isItemObjectBlacklisted(item) {
    if (!item || typeof item !== 'object') return false;
    if (item.article && typeof item.article === 'object') {
      const aid = item.article.id != null ? String(item.article.id) : '';
      if (aid && this.isIdBlacklisted('article', aid)) return true;
    }
    if (item.topic && typeof item.topic === 'object') {
      const tid = item.topic.id != null ? String(item.topic.id) : '';
      if (tid && this.isIdBlacklisted('topic', tid)) return true;
    }
    const a = item.article || item;
    if (!item.article && a.id != null) {
      const kind = this._inferItemKind(a);
      if (kind && this.isIdBlacklisted(kind, String(a.id))) return true;
    }
    const text = [
      a.title,
      a.name,
      a.subtitle,
      a.conception,
      a.content,
      a.text,
      typeof a.topic === 'string' ? a.topic : '',
      item.title,
      item.name,
    ]
      .filter(Boolean)
      .join(' ');
    if (text && this.isTextBlacklisted(text)) return true;
    return false;
  }

  filterBlacklisted(data) {
    if (!this._blacklist.length || data === null || data === undefined) return data;
    if (Array.isArray(data)) {
      return data
        .filter((item) => !this._isItemObjectBlacklisted(item))
        .map((item) => this.filterBlacklisted(item));
    }
    if (typeof data === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(data)) {
        if ((k === 'themeArticle' || k === 'sentenceArticle') && v && typeof v === 'object' && this._isItemObjectBlacklisted(v)) {
          out[k] = null;
        } else {
          out[k] = typeof v === 'object' && v !== null ? this.filterBlacklisted(v) : v;
        }
      }
      return out;
    }
    return data;
  }

  // ---------- Invite Codes ----------
  listInvites() {
    return this.db.prepare('SELECT * FROM invite_codes ORDER BY created_at DESC').all();
  }

  createInvite({ code, note = '', maxUses = 0, expiresAt = 0 }) {
    const clean = String(code || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,32}$/.test(clean)) throw new Error('invalid_invite_code');
    this.db
      .prepare('INSERT INTO invite_codes (code, note, max_uses, used_count, expires_at, enabled, created_at) VALUES (?, ?, ?, 0, ?, 1, ?)')
      .run(clean, String(note || '').slice(0, 200), Math.max(0, Number(maxUses || 0)), Math.max(0, Number(expiresAt || 0)), Date.now());
    return this.db.prepare('SELECT * FROM invite_codes WHERE code = ?').get(clean);
  }

  deleteInvite(code) {
    const info = this.db.prepare('DELETE FROM invite_codes WHERE code = ?').run(String(code));
    return info.changes > 0;
  }

  isInviteActive(code) {
    const row = this.db.prepare('SELECT enabled, expires_at FROM invite_codes WHERE code = ?').get(String(code || '').trim());
    if (!row || !row.enabled) return false;
    if (row.expires_at > 0 && row.expires_at < Date.now()) return false;
    return true;
  }

  consumeInvite(code) {
    const row = this.db.prepare('SELECT * FROM invite_codes WHERE code = ?').get(String(code || '').trim());
    if (!row || !row.enabled) return { ok: false, reason: 'invalid_code' };
    if (row.expires_at > 0 && row.expires_at < Date.now()) return { ok: false, reason: 'expired_code' };
    if (row.max_uses > 0 && row.used_count >= row.max_uses) return { ok: false, reason: 'quota_exceeded' };
    this.db.prepare('UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ?').run(row.code);
    return {
      ok: true,
      code: row.code,
      note: row.note,
      expiresAt: Number(row.expires_at || 0),
      maxUses: Number(row.max_uses || 0),
      usedCount: Number(row.used_count || 0) + 1,
    };
  }

  // ---------- IP Bans ----------
  _normalizeIp(ip) {
    const raw = String(ip || '').trim().replace(/^::ffff:/i, '');
    if (!raw) return '';
    if (raw.includes(':')) {
      try {
        const u = new URL(`http://[${raw}]`);
        return u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      } catch {
        return raw.toLowerCase();
      }
    }
    return raw;
  }

  listIpBans() {
    return this.db.prepare('SELECT * FROM ip_bans ORDER BY created_at DESC').all();
  }

  isIpBanned(ip) {
    const clean = this._normalizeIp(ip);
    if (!clean) return false;
    const row = this.db.prepare('SELECT * FROM ip_bans WHERE ip = ?').get(clean);
    if (!row) return false;
    if (row.expires_at > 0 && row.expires_at < Date.now()) {
      this.db.prepare('DELETE FROM ip_bans WHERE ip = ?').run(row.ip);
      return false;
    }
    return true;
  }

  banIp(ip, reason = '', durationSec = 0) {
    const clean = this._normalizeIp(ip);
    if (!clean) throw new Error('invalid_ip');
    const exp = durationSec > 0 ? Date.now() + durationSec * 1000 : 0;
    this.db
      .prepare('INSERT OR REPLACE INTO ip_bans (ip, reason, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(clean, String(reason || '').slice(0, 200), exp, Date.now());
    return { ip: clean, reason, expires_at: exp };
  }

  unbanIp(ip) {
    const clean = this._normalizeIp(ip);
    const info = this.db.prepare('DELETE FROM ip_bans WHERE ip = ?').run(clean);
    return info.changes > 0;
  }

  // ---------- Crawl Jobs ----------
  listCrawlJobs(limit = 50) {
    return this.db.prepare('SELECT id, job_type, target_id, label, status, total_items, done_items, failed_items, error_msg, created_at, updated_at FROM crawl_jobs ORDER BY id DESC LIMIT ?').all(limit);
  }

  nextPendingCrawlJob() {
    return (
      this.db
        .prepare("SELECT * FROM crawl_jobs WHERE status IN ('running', 'queued') ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END, id ASC LIMIT 1")
        .get() || null
    );
  }

  createCrawlJob({ jobType, targetId, label = '' }) {
    const now = Date.now();
    const info = this.db
      .prepare('INSERT INTO crawl_jobs (job_type, target_id, label, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(String(jobType), String(targetId), String(label || `${jobType}:${targetId}`), 'queued', now, now);
    return this.db.prepare('SELECT * FROM crawl_jobs WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  updateCrawlJob(id, patch) {
    const cur = this.db.prepare('SELECT * FROM crawl_jobs WHERE id = ?').get(Number(id));
    if (!cur) return null;
    const next = { ...cur, ...patch, updated_at: Date.now() };
    this.db
      .prepare(
        'UPDATE crawl_jobs SET status=?, total_items=?, done_items=?, failed_items=?, error_msg=?, items_json=?, updated_at=? WHERE id=?'
      )
      .run(
        next.status,
        Number(next.total_items || 0),
        Number(next.done_items || 0),
        Number(next.failed_items || 0),
        String(next.error_msg || '').slice(0, 500),
        typeof next.items_json === 'string' ? next.items_json : JSON.stringify(next.items_json || []),
        next.updated_at,
        Number(id)
      );
    return next;
  }

  // ---------- Audit Logs ----------
  logAudit({ ip = '', actor = 'visitor', event = '', path: reqPath = '', status = 200, detail = '' }) {
    try {
      this.db
        .prepare('INSERT INTO audit_logs (ts, ip, actor, event, path, status, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(Date.now(), String(ip).slice(0, 64), String(actor).slice(0, 32), String(event).slice(0, 64), String(reqPath).slice(0, 200), Number(status || 200), String(detail || '').slice(0, 300));
      // Keep latest 5000 rows periodically
      if (Math.random() < 0.02) {
        this.db.exec('DELETE FROM audit_logs WHERE id NOT IN (SELECT id FROM audit_logs ORDER BY id DESC LIMIT 5000)');
      }
    } catch {}
  }

  listAuditLogs(limit = 100) {
    return this.db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(clampInt(limit, 100, 1, 500));
  }

  close() {
    try { this.db.close(); } catch {}
  }
}

module.exports = {
  Store,
  EXPOSURE_PRESETS,
  DEFAULT_SETTINGS,
  tokenize,
  DB_FILE,
  extractTagsList,
  parseInlineSearchSyntax,
  normalizeAdvancedSpec,
  matchesGradeConstraint,
  evaluateAdvancedFilter,
  sortSearchHits,
};
