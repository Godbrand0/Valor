'use client';

import type { Battle, BattleGroup } from '@/hooks/useSeasonalRun';

const GOLD = '#eab308';

/** What the line under the numbers says, once the battle is open or over. Only a side
 *  with enough players can win, so "ahead on waves" and "winning" are not the same. */
function verdict(battle: Battle, ended: boolean): string {
  const { groups, min_players } = battle;
  const [first, second] = groups; // most waves first
  const qualified = groups.filter((g) => g.qualified);
  const needs = (g: BattleGroup) => `${g.name} needs ${min_players - g.playing} more`;

  if (qualified.length === 0) {
    return ended
      ? `Neither school reached ${min_players} players, so there is no prize this time.`
      : `A school needs ${min_players} players to win. ${groups.map(needs).join(', ')}.`;
  }
  const winner = qualified[0];
  if (!first.qualified) {
    return ended
      ? `${winner.name} wins. ${first.name} had more waves but not ${min_players} players.`
      : `${first.name} has more waves, but ${needs(first).replace(`${first.name} `, '')} players to count. ${winner.name} wins as it stands.`;
  }
  if (!second) return `${winner.name} is winning.`;
  if (!second.qualified) {
    return ended ? `${winner.name} wins.` : `${winner.name} is winning. ${needs(second)} players to compete.`;
  }
  const gap = first.score - second.score;
  if (gap === 0) return `Level on waves. ${first.name} got there first.`;
  return ended
    ? `${first.name} wins by ${gap.toLocaleString()} waves.`
    : `${first.name} leads by ${gap.toLocaleString()} waves.`;
}

/** A school battle at a glance. Before it opens it counts sign-ups toward the target;
 *  once open, each side's total waves and whether it has enough players to win. */
export default function BattleScoreboard({ battle, mySlug, upcoming, ended }: {
  battle: Battle;
  mySlug?: string;
  upcoming?: boolean;
  ended?: boolean;
}) {
  const { groups, min_players, min_signups } = battle;
  const total = groups.reduce((sum, g) => sum + g.score, 0);
  // Before it opens neither side is ahead, so keep a steady order rather than ranking.
  const shown = upcoming ? [...groups].sort((a, b) => a.name.localeCompare(b.name)) : groups; // open: most waves first, as the bar
  const winnerSlug = upcoming ? undefined : groups.find((g) => g.qualified && g.score > 0)?.slug;

  return (
    <div className="rounded-2xl border p-4" style={{ background: 'rgba(234,179,8,0.05)', borderColor: 'rgba(234,179,8,0.3)' }}>
      {upcoming && (
        <p className="text-center text-[10px] uppercase tracking-[0.3em] font-bold text-amber-500 mb-3">Sign-ups are open</p>
      )}
      <div className="flex items-stretch gap-3">
        {shown.map((g) => {
          const lit = upcoming ? g.signups >= min_signups : g.slug === winnerSlug;
          const players = upcoming ? g.signups : g.playing;
          const target = upcoming ? min_signups : min_players;
          return (
            <div key={g.slug} className="flex-1 min-w-0 text-center">
              <p className="text-[10px] uppercase tracking-[0.2em] font-bold truncate" style={{ color: lit ? GOLD : '#64748b' }}>
                {g.name}{g.slug === mySlug ? ' · you' : ''}
              </p>
              <p className="font-display font-black tabular-nums" style={{ color: lit ? '#fbbf24' : '#e2e8f0', fontSize: 'clamp(2rem, 9vw, 3rem)' }}>
                {(upcoming ? g.signups : g.score).toLocaleString()}
              </p>
              <p className="text-[11px] text-slate-500">
                {upcoming ? `signed up · target ${target}` : players >= target ? `waves · ${players} playing ✓` : `waves · ${players} of ${target} players`}
              </p>
              {upcoming && target > 0 && (
                <div className="mt-2 mx-auto h-1.5 max-w-[120px] rounded-full overflow-hidden bg-white/5">
                  <div style={{ width: `${Math.min(100, (players / target) * 100)}%`, height: '100%', background: GOLD }} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!upcoming && total > 0 && (
        <div className="mt-3 flex h-2 rounded-full overflow-hidden bg-white/5">
          {groups.map((g) => (
            <div key={g.slug} style={{ width: `${(g.score / total) * 100}%`, background: g.slug === winnerSlug ? GOLD : '#475569' }} />
          ))}
        </div>
      )}
      <p className="mt-3 text-center text-xs text-slate-400">
        {upcoming
          ? `Bring your people. Each school needs at least ${min_players} players in the battle to win.`
          : verdict(battle, !!ended)}
      </p>
    </div>
  );
}
