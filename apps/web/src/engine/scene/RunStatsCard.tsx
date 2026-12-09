'use client';
/**
 * The run's stat card — on the death screen and at the top of the pause menu.
 * Pure presentation: FpsWorld builds the RunCard (engine/fps/runCard.ts).
 */
import { RANK_COLORS } from '../../lib/constants';
import { fmtTime, type BestKey, type RunCard } from '../fps/runCard';

const ACCENT = '#37d0e0';

/**
 * A landscape phone is ~360px tall: the full card plus the pause header and its
 * buttons would push the buttons off the bottom. Under 480px tall the tiles go
 * compact and the pause header shrinks (it opts in with the vrs-p* classes).
 */
const COMPACT_CSS = `@media (max-height: 480px){
.vrs-tile{padding:5px 8px 4px!important}
.vrs-val{font-size:15px!important;margin-top:0!important}
.vrs-sub{display:none!important}
.vrs-grid{gap:5px!important}
.vrs-ptitle{font-size:20px!important;margin:4px 0 0!important}
.vrs-pgap{margin-top:10px!important}
.vrs-hide-short{display:none!important}
.vrs-dtitle{font-size:20px!important}
}`;
const BEST = '#ffc857';

function Tile({ label, value, sub, best }: { label: string; value: string; sub?: string; best?: boolean }) {
  return (
    <div className="vrs-tile" style={{
      position: 'relative', padding: '8px 10px 7px', borderRadius: 8, minWidth: 0,
      background: best ? 'rgba(255,200,87,.08)' : 'rgba(255,255,255,.035)',
      border: `1px solid ${best ? 'rgba(255,200,87,.45)' : 'rgba(255,255,255,.08)'}`,
    }}>
      <div style={{ fontSize: 9.5, letterSpacing: 1.6, color: '#7d8b99', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</div>
      <div className="vrs-val" style={{ fontSize: 19, fontWeight: 800, color: '#e9edf2', marginTop: 2, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{value}</div>
      {sub && <div className="vrs-sub" style={{ fontSize: 10, color: '#6f7d8c', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</div>}
      {best && <div style={{ position: 'absolute', top: 6, right: 7, fontSize: 8.5, fontWeight: 800, letterSpacing: 1, color: BEST }}>BEST</div>}
    </div>
  );
}

export function RunStatsCard({ card, title, titleColor = ACCENT, hideXp = false }: { card: RunCard; title?: string; titleColor?: string; /** The op debrief shows the server's real XP instead. */ hideXp?: boolean }) {
  const s = card.stats;
  const best = (k: BestKey) => card.newBests.includes(k);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const hsPct = s.kills > 0 ? pct(s.headshotKills / s.kills) : '—';
  const rankColor = RANK_COLORS[card.rank] ?? ACCENT;
  const barPct = card.xpBar > 0 ? Math.min(100, Math.round((card.xpInto / card.xpBar) * 100)) : 0;

  return (
    <div style={{ width: 'min(560px, calc(100vw - 32px))', boxSizing: 'border-box', textAlign: 'left' }}>
      {/* Header: what this was, how far you got, how long you lasted */}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, minWidth: 0 }}>
          {title && <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: 5, color: titleColor }}>{title}</div>}
          {card.progress && (
            <div style={{ fontSize: 12, letterSpacing: 2, color: best('wave') ? BEST : '#9fb4c8', whiteSpace: 'nowrap' }}>
              {card.progress}{best('wave') ? '  · BEST' : ''}
            </div>
          )}
        </div>
        <div style={{ fontSize: 11, letterSpacing: 1.5, color: '#6f7d8c', whiteSpace: 'nowrap' }}>
          TIME ALIVE <span style={{ color: '#cfd8e0', fontWeight: 700 }}>{fmtTime(s.timeAlive)}</span>
        </div>
      </div>

      <style>{COMPACT_CSS}</style>
      {/* Combat */}
      <div className="vrs-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(118px, 1fr))', gap: 6 }}>
        <Tile label="KILLS" value={String(s.kills)} best={best('kills')} />
        <Tile label="ACCURACY" value={s.shotsFired > 0 ? pct(s.accuracy) : '—'} sub={`${s.hits} / ${s.shotsFired} hit`} best={best('accuracy')} />
        <Tile label="HEADSHOTS" value={String(s.headshotKills)} sub={`${hsPct} of kills`} best={best('headshotKills')} />
        <Tile label="DAMAGE DEALT" value={s.damageDealt.toLocaleString()} best={best('damageDealt')} />
        <Tile label="DAMAGE TAKEN" value={s.damageTaken.toLocaleString()} sub={s.armorAbsorbed > 0 ? `${s.armorAbsorbed} by armor` : undefined} />
        <Tile label="BEST STREAK" value={String(s.bestStreak)} best={best('bestStreak')} />
        <Tile label="LONGEST KILL" value={s.longestKill > 0 ? `${s.longestKill.toFixed(1)} m` : '—'} best={best('longestKill')} />
        <Tile label="PLATES · NADES" value={`${s.platesFitted} · ${s.grenadesThrown}`} sub={[s.grenadeKills > 0 ? `${s.grenadeKills} nade kill${s.grenadeKills === 1 ? '' : 's'}` : '', s.pickups > 0 ? `${s.pickups} picked up` : ''].filter(Boolean).join(' · ') || undefined} />
      </div>

      {/* XP */}
      {!hideXp && <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ fontSize: 11, letterSpacing: 1.5, color: rankColor, fontWeight: 700, whiteSpace: 'nowrap' }}>{card.rank.toUpperCase()}</div>
        <div style={{ flex: 1, height: 5, borderRadius: 3, background: 'rgba(255,255,255,.08)', overflow: 'hidden' }}>
          <div style={{ width: `${barPct}%`, height: '100%', background: rankColor }} />
        </div>
        <div style={{ fontSize: 11, color: '#9fb4c8', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
          <span style={{ color: '#5fe0a8', fontWeight: 700 }}>+{card.xpEarned} XP</span> this run
        </div>
      </div>}
    </div>
  );
}
