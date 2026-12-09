/**
 * @module fps/runCard
 * @description The stat card shown when you go down and on the pause screen:
 * what goes on it, and the personal bests it's compared against.
 *
 * Bests live in localStorage, one record per scope (an op, Endless, Seasonal,
 * Survival…). The card compares against the bests as they stood when the fight
 * STARTED, so pausing mid-run (which saves) never steals a "new best" from the
 * death card that follows.
 */
import type { RunStats } from './FpsSim';
import type { Rank } from '../../lib/constants';

/** The stats a personal best is kept for. */
export const BEST_KEYS = ['kills', 'accuracy', 'headshotKills', 'damageDealt', 'bestStreak', 'longestKill', 'wave'] as const;
export type BestKey = (typeof BEST_KEYS)[number];
export type Bests = Partial<Record<BestKey, number>>;

/** Accuracy off a handful of shots isn't a record — 3 for 3 would stand forever. */
export const MIN_SHOTS_FOR_ACCURACY = 20;

export interface RunCard {
  stats: RunStats;
  /** "WAVE 4 · ROOM 2", "OBJECTIVE 2 / 3"… null where there's nothing to say. */
  progress: string | null;
  /** The wave reached (Endless / Survival) — kept as a best. */
  wave: number | null;
  xpEarned: number;
  rank: Rank;
  xpInto: number;
  xpBar: number;
  /** Which stats beat the best you had coming in. */
  newBests: BestKey[];
}

const storageKey = (scope: string) => `valor_bests:${scope}`;

/** The value a run scores for each best (undefined = doesn't count this run). */
export function bestValues(s: RunStats, wave: number | null): Bests {
  return {
    kills: s.kills,
    accuracy: s.shotsFired >= MIN_SHOTS_FOR_ACCURACY ? s.accuracy : undefined,
    headshotKills: s.headshotKills,
    damageDealt: s.damageDealt,
    bestStreak: s.bestStreak,
    longestKill: Math.round(s.longestKill * 10) / 10,
    wave: wave ?? undefined,
  };
}

/**
 * Stats that beat a best. Only where a best EXISTS: on your first run everything
 * would be a "record", and a card that is all badges says nothing.
 */
export function beaten(prev: Bests, s: RunStats, wave: number | null): BestKey[] {
  const now = bestValues(s, wave);
  return BEST_KEYS.filter((k) => {
    const p = prev[k], v = now[k];
    return p !== undefined && v !== undefined && v > 0 && v > p;
  });
}

/** The higher of each. */
export function mergeBests(prev: Bests, s: RunStats, wave: number | null): Bests {
  const now = bestValues(s, wave);
  const out: Bests = { ...prev };
  for (const k of BEST_KEYS) {
    const v = now[k];
    if (v !== undefined && v > 0 && (out[k] === undefined || v > out[k]!)) out[k] = v;
  }
  return out;
}

export function loadBests(scope: string): Bests {
  try {
    const raw = window.localStorage.getItem(storageKey(scope));
    const v = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' ? (v as Bests) : {};
  } catch {
    return {};
  }
}

export function saveBests(scope: string, s: RunStats, wave: number | null): void {
  try {
    const merged = mergeBests(loadBests(scope), s, wave);
    window.localStorage.setItem(storageKey(scope), JSON.stringify(merged));
  } catch { /* private mode / storage full: bests just don't persist */ }
}

/** 75 → "1:15". */
export function fmtTime(secs: number): string {
  const t = Math.max(0, Math.floor(secs));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
