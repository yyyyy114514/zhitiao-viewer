export type GradeCode = 'all' | '1' | '2' | '3';

export const GRADE_META: Record<
  GradeCode,
  { label: string; desc: string; examKw: string; searchKw: string; quickWords: string[] }
> = {
  '2': {
    label: '高中',
    desc: '聚焦高考议论文、思辨素材与模考真题',
    examKw: '高考',
    searchKw: '高考作文',
    quickWords: ['2026高考', '高中议论文', '思辨素材', '高考模板'],
  },
  '1': {
    label: '初中',
    desc: '聚焦中考记叙文、高分模板与成长主题',
    examKw: '中考',
    searchKw: '中考作文',
    quickWords: ['2026中考', '初中记叙文', '成长模板', '中考满分'],
  },
  '3': {
    label: '小学',
    desc: '聚焦小学作文起步、写景叙事与好词好句',
    examKw: '小学',
    searchKw: '小学作文',
    quickWords: ['小学满分', '小升初', '写景好句', '童话想象'],
  },
  all: {
    label: '全部',
    desc: '不区分学段，完整展示全站内容',
    examKw: '',
    searchKw: '',
    quickWords: ['2026高考', '2026中考', '人民日报', '人物素材'],
  },
};

export function normalizeGrade(g?: string): GradeCode {
  if (g === '1' || g === '2' || g === '3' || g === 'all') return g;
  return '2';
}

// Convert epoch ms (or Date) to Asia/Shanghai (UTC+8) YYYY-MM-DD so midnight CST dates never shift by -1 day
export function toChinaDateString(ms: number | string | Date): string {
  const n = ms instanceof Date ? ms.getTime() : Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// Parse YYYY-MM-DD safely to { year, month (1..12), day (1..31), weekday (0..6) }
export function parseChinaDateParts(dateStr: string) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return { year: y, month: m, day: d, weekday: dt.getUTCDay() };
}

// Filter Zhitiao stage plans using their authentic 2-digit grade codes:
// 11..16 = 小学, 21..23 = 初中, 31..33 = 高中, 40/99 = 通用素养
export function filterPlansByGrade<T extends { grades?: string; name?: string }>(plans: T[], grade: string): T[] {
  const g = normalizeGrade(grade);
  if (g === 'all') return plans;
  const filtered = plans.filter((p) => {
    const codes = String(p.grades || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const name = String(p.name || '');
    if (g === '2') {
      return codes.some((c) => c.startsWith('3') || c === '40' || c === '99') || /高中|高考|议论文/.test(name);
    }
    if (g === '1') {
      return codes.some((c) => c.startsWith('2') || c === '40' || c === '99') || /初中|中考|初一|记叙文/.test(name);
    }
    if (g === '3') {
      return codes.some((c) => c.startsWith('1') || c === '40' || c === '99') || /小学|多彩世界/.test(name);
    }
    return true;
  });
  return filtered.length ? filtered : plans;
}

// Stateless filter + relevance boost for feeds/collections/search results based on active grade
export function filterAndRankByGrade<T>(items: T[], grade: string, getText: (item: T) => string): T[] {
  const g = normalizeGrade(grade);
  if (g === 'all' || !items.length) return items;

  const isSenior = (t: string) => /高考|高中|高一|高二|高三|联考|议论文/.test(t);
  const isJunior = (t: string) => /中考|初中|初一|初二|初三/.test(t);
  const isPrimary = (t: string) => /小学|小升初|看图写话/.test(t);

  const scored = items.map((item, idx) => {
    const t = getText(item) || '';
    const s = isSenior(t);
    const j = isJunior(t);
    const p = isPrimary(t);
    let drop = false;
    let boost = 0;

    if (g === '2') {
      if ((j || p) && !s) drop = true;
      if (s) boost = 2;
    } else if (g === '1') {
      if ((s || p) && !j) drop = true;
      if (j) boost = 2;
      else if (/记叙文/.test(t)) boost = 1;
    } else if (g === '3') {
      if (s && !p) drop = true;
      if (p) boost = 2;
      else if (/写景|童话|记叙|好词好句/.test(t)) boost = 1;
    }
    return { item, idx, drop, boost };
  });

  const kept = scored.filter((x) => !x.drop);
  const pool = kept.length >= Math.min(2, items.length) ? kept : scored;
  pool.sort((a, b) => b.boost - a.boost || a.idx - b.idx);
  return pool.map((x) => x.item);
}
