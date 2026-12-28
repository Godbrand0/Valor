'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { useResolvedAuth } from '@/hooks/useResolvedAuth';
import { useSeasonalRun } from '@/hooks/useSeasonalRun';
import { useEndlessProgress } from '@/hooks/useEndlessProgress';
import WaveBoard from '@/components/battle/WaveBoard';
import BattleScoreboard from '@/components/battle/BattleScoreboard';
import BattleSignup from '@/components/battle/BattleSignup';
import { useMyGroup } from '@/hooks/useGroups';
import IdentityVerification from '@/components/onboarding/IdentityVerification';
import { equippedGunId, equippedSidearmId, equippedAmmoId, equippedAttachments } from '@/lib/guns';
import { retryImport } from '@/lib/retryImport';
import { AnimatePresence } from 'framer-motion';
import LoadoutModal from '@/components/battle/LoadoutModal';
import { Rajdhani } from 'next/font/google';
import LoadingScreen from '@/components/ui/LoadingScreen';
import Redirect from '@/components/ui/Redirect';
import { useFightSupplies } from '@/hooks/useSupplies';
import { GameLoader } from '@/components/game/GameLoader';

// The tactical HUD face, same as /fight — exposed as a CSS var for the scene.
const tactical = Rajdhani({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-tactical',
  display: 'swap',
});

const ValorScene = dynamic(
  () => retryImport(() => import('@/engine/scene/ValorScene')).then((m) => m.ValorScene),
  {
    ssr: false,
    // The run's GameLoader covers the download and the build.
    loading: () => <div className="fixed inset-0 bg-black" />,
  }
);

/** Countdown text for a future timestamp. */
function untilText(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return 'now';
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export default function SeasonalPage() {
  const player = usePlayerStore((s) => s.player);
  const inventory = usePlayerStore((s) => s.inventory);
  const playerSynced = usePlayerStore((s) => s.playerSynced);
  const { status, address } = useResolvedAuth();
  const fightSupplies = useFightSupplies(address);
  const router = useRouter();
  const { season, board, loading, refresh } = useSeasonalRun(address);
  const progress = useEndlessProgress(address, season?.id);
  const myGroup = useMyGroup(address);
  // The server refused a run because this wallet is not GoodDollar verified.
  const [needsVerify, setNeedsVerify] = useState(false);

  // 'lobby' → the season card + board. 'run' → the fight. There is no result screen:
  // dying no longer ends anything, it puts you back at the start of your wave.
  const [phase, setPhase] = useState<'lobby' | 'run'>('lobby');
  const [seed, setSeed] = useState<number | null>(null);
  const [startWave, setStartWave] = useState(1);
  // The loadout picker stands between the lobby and the fight, exactly as it does
  // for a campaign op — you choose the weapon you carry in, not whatever happened
  // to be equipped last.
  const [pickingLoadout, setPickingLoadout] = useState(false);
  const [fieldKit, setFieldKit] = useState<('light' | 'laser' | 'nvg')[]>([]);
  const [, setTick] = useState(0); // drives the once-a-second countdown re-render

  const equippedGun = useMemo(() => equippedGunId(inventory), [inventory]);
  const equippedSidearm = useMemo(() => equippedSidearmId(inventory), [inventory]);
  const equippedAmmo = useMemo(() => equippedAmmoId(inventory), [inventory]);
  const equippedMods = useMemo(() => equippedAttachments(inventory), [inventory]);

  // Re-render once a second so the countdown moves and the season flips live on time
  // without anyone reloading the page.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  // Enter the season. The server hands back the shared layout seed and the wave this
  // player resumes on — quitting never costs progress, so this is usually not 1.
  // Open the picker first; entering happens once a loadout is confirmed.
  const begin = useCallback(() => {
    if (!season?.active || season.seed == null) return;
    setPickingLoadout(true);
  }, [season]);

  const enterWithLoadout = useCallback(async (kit: ('light' | 'laser' | 'nvg')[]) => {
    if (!season || season.seed == null) return;
    setPickingLoadout(false);
    setFieldKit(kit);
    const resume = await progress.start();
    if (progress.wasRefusedForVerification()) { setNeedsVerify(true); return; }
    setSeed(season.seed);
    setStartWave(resume);
    setPhase('run');
  }, [season, progress]);

  // A wave was cleared: the server credits it, pays the G$ and records the win.
  const onWaveCleared = useCallback(() => { void progress.clearWave(); }, [progress]);

  // Death records the loss on chain. It does NOT end the run — the scene puts the
  // player back at the start of the wave they were on.
  const onDeath = useCallback((wave: number) => { void progress.reportDeath(wave); }, [progress]);

  // Leaving banks nothing extra: every cleared wave was already saved as it happened,
  // so the board is up to date the moment they walk away.
  // The loading screen, once per entry into a run (each entry mounts a fresh scene).
  const [entry, setEntry] = useState(0);
  useEffect(() => { if (phase === 'run') setEntry((n) => n + 1); }, [phase]);
  const [readyEntry, setReadyEntry] = useState(0);
  const [loadedEntry, setLoadedEntry] = useState(0);
  const onSceneReady = useCallback(() => setReadyEntry(entry), [entry]);

  const leave = useCallback(() => { progress.exit(); setPhase('lobby'); void refresh(); }, [refresh, progress]);

  // Wait for auth status and playerSynced before redirecting — otherwise a hard
  // reload whose wallet-reconnect or player-sync hasn't landed yet gets mistaken
  // for "logged out" and bounces the player to the landing page. Same guard as
  // BattlePage/FriendsPage/DuelsPage/ChatThreadPage/EndlessPage.
  if (status === 'loading') return <LoadingScreen />;
  if (status === 'unauthenticated') return <Redirect to="/" />
  if (!player && !playerSynced) return <LoadingScreen />;
  if (!player) {
    router.replace('/');
    return null;
  }

  if (phase === 'run' && seed !== null) {
    return (
      <div className={tactical.variable} style={{ position: 'fixed', inset: 0 }}>
        <ValorScene
          seasonal
          onReady={onSceneReady}
          endless={{ seed, startWave, onWaveCleared, onDeath }}
          walletAddress={address}
          supplies={fightSupplies.supplies}
          onSupplyUsed={fightSupplies.onSupplyUsed}
          accountRank={player.rank}
          accountXp={player.xp}
          equippedGun={equippedGun}
          equippedSidearm={equippedSidearm}
          equippedAmmo={equippedAmmo}
          equippedMods={equippedMods}
          fieldKit={fieldKit}
          onExit={leave}
        />
        {loadedEntry !== entry && (
          <GameLoader
            key={entry}
            mode="seasonal"
            title={season?.name ?? 'Seasonal Campaign'}
            subtitle={startWave > 1 ? `Wave ${startWave} · the climb continues` : 'Wave 1 · every wave harder than the last'}
            ready={readyEntry === entry && entry > 0}
            onDone={() => setLoadedEntry(entry)}
          />
        )}
      </div>
    );
  }

  // Refused at the door: show the same GoodDollar screen onboarding uses, then let
  // them straight back in once the whitelist check passes.
  if (needsVerify && address) {
    return <IdentityVerification walletAddress={address as `0x${string}`} onVerified={() => setNeedsVerify(false)} />;
  }

  const live = !!season?.active;
  const battle = season?.battle?.groups ?? null;
  // In a battle only the two schools' members can play, so everyone else is sent to
  // join one first. The server refuses them either way.
  const needsSchool = !!battle && !myGroup.loading && !battle.some((g) => g.slug === myGroup.group?.slug);
  const mySchool = battle?.find((g) => g.slug === myGroup.group?.slug);
  // Your own school's board first.
  const battleBoards = battle ? [...battle].sort((a, b) => Number(b.slug === myGroup.group?.slug) - Number(a.slug === myGroup.group?.slug)) : [];
  const you = board.find((b) => b.wallet_address.toLowerCase() === (address ?? '').toLowerCase());

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto flex flex-col items-center px-6 py-10" style={{ background: '#04030c' }}>
      <AnimatePresence>
        {pickingLoadout && (
          <LoadoutModal
            opName={season?.name ?? 'Seasonal Campaign'}
            label={`Loadout · Wave ${progress.wave}`}
            cta="ENTER THE SEASON"
            walletAddress={address}
            onClose={() => setPickingLoadout(false)}
            onDeploy={enterWithLoadout}
          />
        )}
      </AnimatePresence>

      <div className="w-full max-w-2xl">
        <button onClick={() => router.push('/battle')} className="text-slate-400 hover:text-white text-sm mb-6">
          ← Fight
        </button>

        {/* Where this player stands. Progress persists, so this is their live
            position in the season rather than the score of a finished run. */}
        {progress.wave > 1 && (
          <motion.div
            initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
            className="mb-8 p-5 rounded-2xl border text-center"
            style={{ background: 'rgba(234,179,8,0.06)', borderColor: 'rgba(234,179,8,0.3)' }}
          >
            <p className="text-[10px] uppercase tracking-[0.3em] font-bold text-amber-500 mb-1">Your progress</p>
            <h2 className="font-display font-black text-white" style={{ fontSize: 'clamp(2.5rem, 10vw, 4rem)' }}>
              {progress.wave - 1}
            </h2>
            <p className="text-slate-400 text-sm">waves completed · resuming on wave {progress.wave}</p>
          </motion.div>
        )}

        <p className="text-[10px] uppercase tracking-[0.3em] font-bold text-amber-500 mb-1">Seasonal Campaign</p>
        <h1 className="font-display font-black text-white text-3xl tracking-wide mb-1">
          {season?.name ?? 'No season scheduled'}
        </h1>

        {loading ? (
          <p className="text-slate-500 text-sm">loading…</p>
        ) : !season ? (
          <p className="text-slate-500 text-sm">No season is scheduled yet. Check back soon.</p>
        ) : (
          <>
            <p className="text-slate-500 text-sm mb-5">
              {season.upcoming
                ? `opens in ${untilText(season.starts_at)}`
                : season.ended
                ? 'season closed · payouts settling'
                : season.ends_at
                ? `closes in ${untilText(season.ends_at)}`
                : 'live now'}
            </p>

            <div className="flex flex-wrap gap-3 mb-6">
              <div className="px-4 py-2 rounded-xl border" style={{ borderColor: 'rgba(234,179,8,0.3)', background: 'rgba(234,179,8,0.06)' }}>
                <p className="text-[10px] uppercase tracking-widest text-amber-500/70 font-bold">Prize pool</p>
                <p className="font-display font-black text-amber-400 text-lg">{season.prize_pool_g.toLocaleString()} G$</p>
                {battle && (
                  <p className="text-[10px] text-amber-500/70 mt-0.5">Winning school takes it all</p>
                )}
                {season.payout_group && (
                  <p className="text-[10px] text-amber-500/70 mt-0.5">Paid to {season.payout_group.name} members only</p>
                )}
              </div>
              <div className="px-4 py-2 rounded-xl border" style={{ borderColor: 'rgba(42,42,58,0.8)' }}>
                <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Your best</p>
                <p className="font-display font-black text-white text-lg">{you?.best ?? 0} waves</p>
              </div>
              {season.payout_tiers.length > 0 && (
                <div className="px-4 py-2 rounded-xl border" style={{ borderColor: 'rgba(42,42,58,0.8)' }}>
                  <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">Payout split</p>
                  {season.payout_tiers.map((t) => (
                    <p key={t.rank_from} className="text-xs text-slate-300 leading-tight">
                      {t.rank_from === t.rank_to ? `Rank ${t.rank_from}` : `Ranks ${t.rank_from}-${t.rank_to}`}
                      {': '}
                      <span className="text-amber-400 font-bold">{t.amount_g.toLocaleString()} G$</span> each
                    </p>
                  ))}
                </div>
              )}
            </div>

            {battle && (
              <div className="mb-6">
                <BattleScoreboard battle={season.battle!} mySlug={myGroup.group?.slug} upcoming={season.upcoming} ended={season.ended} />
                {mySchool && !season.ended && address && (
                  <div className="mt-3">
                    <BattleSignup seasonId={season.id} wallet={address} schoolName={mySchool.name} onSignedUp={() => void refresh()} />
                  </div>
                )}
              </div>
            )}

            {/* One shared seed means everyone walks the same compound — worth saying,
                because "why did they get an easier run" is the first thing a
                competitive player asks. */}
            <p className="text-slate-600 text-xs mb-6 leading-relaxed">
              Every player runs the same generated compound. Leave whenever you like and
              come back on the wave you left — dying only sends you to the start of your
              current wave, never back to the beginning. The board ranks WAVES COMPLETED.
              {battle
                ? ` Every wave you clear adds to your school's total. A school needs at least ${season.battle!.min_players} players to win. The one with the most waves when the season closes takes the pool, and its best players split it as shown above.`
                : ' Top ranks split the prize pool above when the season closes.'}
            </p>

            {needsSchool && !season.ended ? (
              <div className="flex flex-col gap-2">
                {myGroup.group ? (
                  <p className="text-center text-sm text-slate-400">
                    This battle is between {battle!.map((g) => g.name).join(' and ')}. You are in {myGroup.group.name}.
                  </p>
                ) : (
                  <>
                    <p className="text-center text-sm text-slate-400 mb-1">{season.upcoming ? 'Pick your school to sign up.' : 'Pick your school to play.'}</p>
                    {battle!.map((g) => (
                      <button
                        key={g.slug}
                        onClick={() => router.push(`/join/${g.slug}`)}
                        className="w-full px-6 py-4 rounded-xl font-display font-black text-black"
                        style={{ background: '#eab308' }}
                      >
                        Join {g.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            ) : (
            <button
              onClick={begin}
              disabled={!live}
              className="w-full px-6 py-4 rounded-xl font-display font-black text-black disabled:opacity-30 disabled:cursor-not-allowed transition-opacity"
              style={{ background: '#eab308' }}
            >
              {live ? (progress.wave > 1 ? `Continue — Wave ${progress.wave}` : 'Enter the Season') : season.upcoming ? 'Locked until it opens' : 'Season closed'}
            </button>
            )}
          </>
        )}
      </div>

      {/* The ladder. When the season pays one group only, that group's board IS the
          board: everyone else could not win anyway, so a second general ladder
          would only show players who are not in the race. Otherwise the open
          ladder, same component and ranking as Campaign Endless.
          A school battle gets a wider row so both schools sit side by side on desktop
          instead of stacking one under the other — that stacking was the whole
          complaint: scrolling past one school to find the other. */}
      <div className={battle ? 'w-full max-w-5xl mt-10' : 'w-full max-w-2xl mt-10'}>
        {battle && season ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {battleBoards.map((g) => (
              <WaveBoard key={g.slug} seasonId={season.id} groupSlug={g.slug} highlightWallet={address} podium title={`${g.name} · Waves Completed`} />
            ))}
          </div>
        ) : season?.payout_group ? (
          <>
            <WaveBoard
              seasonId={season.id}
              groupSlug={season.payout_group.slug}
              highlightWallet={address}
              podium
              title={`${season.payout_group.name} · Waves Completed`}
            />
            {myGroup.group?.slug !== season.payout_group.slug && (
              <button
                onClick={() => router.push(`/join/${season.payout_group!.slug}`)}
                className="mt-4 w-full px-4 py-3 rounded-xl text-sm font-bold text-amber-400 border border-amber-500/30"
              >
                Join {season.payout_group.name} to get on this board
              </button>
            )}
          </>
        ) : (
          <>
            <WaveBoard seasonId={season?.id} highlightWallet={address} podium title="Season · Waves Completed" />
            {myGroup.group && (
              <div className="mt-10">
                <WaveBoard seasonId={season?.id} groupSlug={myGroup.group.slug} highlightWallet={address} title={`${myGroup.group.name} · Waves Completed`} />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
