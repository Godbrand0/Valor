'use client';

import dynamic from 'next/dynamic';
import { Suspense, useCallback, useMemo, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Rajdhani } from 'next/font/google';
import { useFightRewards } from '@/hooks/useFightRewards';
import { usePlayerStore } from '@/stores/usePlayerStore';
import { equippedGunId, equippedSidearmId, equippedAmmoId, equippedAttachments } from '@/lib/guns';
import { retryImport } from '@/lib/retryImport';
import { useFightSupplies } from '@/hooks/useSupplies';
import { GameLoader } from '@/components/game/GameLoader';
import { CAMPAIGN } from '@/engine/fps/campaign';
import { zoneShot } from '@/lib/loadingShots';

// The tactical HUD face (see /dev/verb) — exposed as a CSS var for the scene.
const tactical = Rajdhani({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-tactical',
  display: 'swap',
});

// The live game is now the Valor first-person build. The previous turn-based /
// melee campaign is preserved, fully playable, at /fight-legacy (its engine code
// is untouched) in case any of it is reused.
const ValorScene = dynamic(
  () => retryImport(() => import('@/engine/scene/ValorScene')).then((m) => m.ValorScene),
  {
    ssr: false,
    // The page's GameLoader covers the download and the build; this is only
    // what sits under it.
    loading: () => <div className="fixed inset-0 bg-black" />,
  },
);

function FightInner() {
  const router = useRouter();
  const { startFight, submitResult, reportLoss } = useFightRewards();
  const walletAddress = usePlayerStore((s) => s.player?.wallet_address);
  const fightSupplies = useFightSupplies(walletAddress);
  // C1: the real account rank + XP so the in-game HUD reflects true server standing.
  const accountRank = usePlayerStore((s) => s.player?.rank);
  const accountXp = usePlayerStore((s) => s.player?.xp);
  // The server-authoritative campaign progress — used to RESUME at the right op when
  // no specific op was chosen, even after a sign-out cleared local storage.
  const pveLevel = usePlayerStore((s) => s.player?.pve_level);

  // A: the gun the player bought + equipped in the marketplace. The scene carries it
  // as the op primary whenever it out-tiers the op's issued weapon, so buying a
  // better gun actually shows up in the fight.
  const inventory = usePlayerStore((s) => s.inventory);
  const equippedGun = useMemo(() => equippedGunId(inventory), [inventory]);
  const equippedSidearm = useMemo(() => equippedSidearmId(inventory), [inventory]);
  // B: equipped ammo + attachments modify the carried gun's stats (and drive the
  // incendiary burn) inside the sim.
  const equippedAmmo = useMemo(() => equippedAmmoId(inventory), [inventory]);
  const equippedMods = useMemo(() => equippedAttachments(inventory), [inventory]);

  // The operation is chosen OUTSIDE the game (Campaign → Operations list), which
  // routes here as /fight?op=N. Read it via useSearchParams (NOT window.location,
  // which reads stale on client-side navigation — that made a clicked op boot op 1).
  const searchParams = useSearchParams();
  const opParam = searchParams.get('op');
  const startMission =
    opParam !== null && opParam !== '' && Number.isFinite(Number(opParam)) && Number(opParam) >= 0
      ? Number(opParam)
      : undefined;

  // Field kit chosen on the Loadout screen (/fight?kit=light,nvg) — standard-issue
  // tactical gear fitted on top of whatever the op issues.
  const KIT = ['light', 'laser', 'nvg', 'optic'] as const;
  const fieldKit = useMemo(
    () => (searchParams.get('kit') ?? '').split(',').filter((k): k is (typeof KIT)[number] => (KIT as readonly string[]).includes(k)),
    [searchParams],
  );

  // Each op opens a server-authoritative fight session as it BEGINS (the token that
  // fixes wallet + level + start time server-side), then records the win on CLEAR.
  // The backend applies the real XP → rank → G$ and advances the PvE level. If the
  // player isn't signed in, both are graceful no-ops (the game still plays).
  // Returns a promise that resolves TRUE once a server session is confirmed for this op
  // (or the player is signed out). The scene gates the fight on it — a FALSE shows a
  // Retry screen instead of dropping you into a run the server won't count.
  const onOpStart = useCallback(
    (level: number) => startFight(level).catch(() => false),
    [startFight],
  );
  // Returns the SERVER-authoritative reward (real XP / rank-up / G$) so the scene can
  // show the truth on the debrief. The per-run kills/headshots feed the capped skill
  // bonus (the server bounds them, so an inflated count can't mint XP).
  const onOpCleared = useCallback(
    (_level: number, stats?: { kills: number; headshots: number }) => submitResult(true, stats).catch(() => null),
    [submitResult],
  );
  // Killed in action: record the loss (on-chain via the server) without touching the
  // op token, so the in-place retry still clears for full reward. Fire-and-forget.
  const onOpFailed = useCallback(
    (stats?: { kills: number; headshots: number }) => { void reportLoss(stats); },
    [reportLoss],
  );

  // The loading screen: the op's own zone first, held until the scene has drawn.
  const [ready, setReady] = useState(false);
  const [loaderDone, setLoaderDone] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  const op = startMission !== undefined ? CAMPAIGN[startMission] : undefined;

  return (
    <div className={tactical.variable} style={{ position: 'fixed', inset: 0 }}>
      <ValorScene
        onReady={onReady}
        onOpStart={onOpStart}
        onOpCleared={onOpCleared}
        onOpFailed={onOpFailed}
        startMission={startMission}
        resumeLevel={pveLevel}
        walletAddress={walletAddress}
        supplies={fightSupplies.supplies}
        onSupplyUsed={fightSupplies.onSupplyUsed}
        accountRank={accountRank}
        accountXp={accountXp}
        equippedGun={equippedGun}
        equippedSidearm={equippedSidearm}
        equippedAmmo={equippedAmmo}
        equippedMods={equippedMods}
        fieldKit={fieldKit}
        onExit={() => router.push('/battle')}
      />
      {!loaderDone && (
        <GameLoader
          mode="campaign"
          title={op?.name ?? 'Campaign'}
          subtitle={op ? `${op.op} · ${op.zone}` : 'Operation briefing'}
          first={zoneShot(op?.zone)}
          ready={ready}
          onDone={() => setLoaderDone(true)}
        />
      )}
    </div>
  );
}

export default function FightPage() {
  // useSearchParams needs a Suspense boundary.
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-black" />}>
      <FightInner />
    </Suspense>
  );
}
