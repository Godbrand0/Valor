'use client';

import { useState } from 'react';
import { useBattleSignup } from '@/hooks/useBattleSignup';
import IdentityVerification from '@/components/onboarding/IdentityVerification';

/** The "I'm in" button for a school battle, for a player already in one of the schools. */
export default function BattleSignup({ seasonId, wallet, schoolName, onSignedUp }: {
  seasonId: string;
  wallet: string;
  schoolName: string;
  onSignedUp?: () => void;
}) {
  const { signedUp, loading, signUp } = useBattleSignup(seasonId, wallet);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsVerify, setNeedsVerify] = useState(false);

  async function go() {
    setBusy(true); setError(null);
    try {
      if ((await signUp()) === 'verify') setNeedsVerify(true);
      else onSignedUp?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign you up');
    } finally {
      setBusy(false);
    }
  }

  if (needsVerify) {
    return <IdentityVerification walletAddress={wallet as `0x${string}`} onVerified={() => { setNeedsVerify(false); void go(); }} />;
  }

  if (signedUp) {
    return (
      <p className="text-center text-sm font-bold text-emerald-400 py-2">
        ✓ You are signed up for {schoolName}. Tell your people.
      </p>
    );
  }

  return (
    <div>
      <button
        onClick={() => void go()}
        disabled={busy || loading}
        className="w-full px-6 py-4 rounded-xl font-display font-black text-black disabled:opacity-40"
        style={{ background: '#eab308' }}
      >
        {busy ? 'Signing you up…' : `I'm in for ${schoolName}`}
      </button>
      {error && <p className="text-red-400 text-sm mt-2 text-center">{error}</p>}
    </div>
  );
}
