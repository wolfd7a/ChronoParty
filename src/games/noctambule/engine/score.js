/**
 * Noctambule — end-of-run grading.
 *
 * The quota gets you out; the grade is what makes a second run worth doing.
 * Every term pulls against another: greed (more pieces, the contract piece)
 * slows you down and keeps you inside longer, speed costs you stealth, and
 * stealth costs you time. DOM-free so it can be tested on its own.
 */

const DIFF_MUL = { rookie: 0.8, pro: 1, legend: 1.3 };

/** Thresholds on the final score; checked top-down. */
export const GRADES = [
  { grade: 'S', min: 480 },
  { grade: 'A', min: 360 },
  { grade: 'B', min: 270 },
  { grade: 'C', min: 180 },
  { grade: 'D', min: 0 },
];

/**
 * @param {object} r  run summary from Game.finish()
 * @returns {{score:number, grade:string, parts:{label:string, pts:number}[]}}
 */
export function gradeRun(r) {
  if (r.result !== 'extracted') return { score: 0, grade: '—', parts: [] };
  const stats = r.stats || {};
  const parts = [];

  parts.push({ label: 'The take', pts: Math.round(r.bag.value / 1000) });

  // Quiet: full marks for a ghost run, docked for every time something got a
  // proper look at you.
  const spotted = stats.spotted || 0;
  const alerts = stats.alerts || 0;
  parts.push({ label: 'Unseen', pts: Math.max(0, 120 - spotted * 35 - alerts * 20) });

  // Fast: eight minutes is a comfortable run; under that earns points.
  parts.push({ label: 'Clock', pts: Math.max(0, Math.round((480 - r.time) / 4)) });

  const strikesUsed = (r.strikesMax || 0) - (r.strikesLeft || 0);
  if (strikesUsed > 0) parts.push({ label: 'Caught', pts: -60 * strikesUsed });

  if (stats.wrenLost) parts.push({ label: 'Left Wren', pts: -50 });

  const raw = parts.reduce((a, p) => a + p.pts, 0);
  const mul = DIFF_MUL[r.difficulty] ?? 1;
  if (mul !== 1) parts.push({ label: `Contract ×${mul}`, pts: Math.round(raw * mul - raw) });
  const score = Math.max(0, Math.round(raw * mul));
  const grade = GRADES.find((g) => score >= g.min).grade;
  return { score, grade, parts };
}

const KEY = 'noctambule.best.v1';

/** Best score per difficulty, kept in the viewer's browser. Never throws. */
export function recordBest(difficulty, score) {
  let best = {};
  try {
    best = JSON.parse(localStorage.getItem(KEY) || '{}') || {};
  } catch {
    best = {};
  }
  const prev = best[difficulty] || 0;
  const isNew = score > prev;
  if (isNew) {
    best[difficulty] = score;
    try {
      localStorage.setItem(KEY, JSON.stringify(best));
    } catch {
      /* storage blocked: the grade still shows, it just is not remembered */
    }
  }
  return { best: Math.max(prev, score), isNew };
}
