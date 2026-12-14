'use client'

import { useState, useEffect } from 'react'
import { getReferrer, clearReferrer } from '@/lib/referral'
import { useRouter } from 'next/navigation'
import { motion } from 'framer-motion'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useResolvedAuth } from '@/hooks/useResolvedAuth'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { authedFetch } from '@/lib/playerAuth'
import LoadingScreen from '@/components/ui/LoadingScreen'

import IdentityVerification from '@/components/onboarding/IdentityVerification'
import CharacterSelectScreen from '@/components/onboarding/CharacterSelectScreen'
import TutorialArena from '@/components/onboarding/TutorialArena'
import RegisterOnChain from '@/components/onboarding/RegisterOnChain'
import { CLASS_DEFINITIONS, CHARACTER_GLB, statVarianceFromWallet } from '@/lib/classes'
import type { CharacterClass } from '@/lib/classes'
import CharacterViewer from '@/components/warrior/CharacterViewer'
import { ConnectButton } from '@/components/ui/ConnectButton'
import { getPendingGroup } from '@/hooks/useGroups'
import { useAuthedFetch } from '@/hooks/useAuthedFetch'

/** A player who arrived through a group join link lands on Profile, where the join prompt is; everyone else goes home. */
function afterSignupPath(): string {
  return getPendingGroup() ? '/profile' : '/'
}

type Step = 'verify' | 'covenant' | 'select' | 'confirm' | 'register' | 'tutorial'

const PREFIXES = ['Iron','Dark','Storm','Ash','Void','Flame','Shadow','Silver','Crimson','Frost','Thunder','Ember','Blood','Death','War']
const SUFFIXES = ['Blade','Fist','Heart','Walker','Strike','Guard','Born','Wolf','Hawk','Bane','Forge','Rift','Claw','Rage','Fire']

function deterministicName(wallet: string) {
  const seed = wallet.replace('0x', '').slice(0, 8)
  const hash = seed.split('').reduce((acc, ch) => ((acc * 31 + ch.charCodeAt(0)) >>> 0), 7)
  return `${PREFIXES[hash % PREFIXES.length]}${SUFFIXES[(hash >>> 4) % SUFFIXES.length]}`
}

export default function OnboardingPage() {
  const { send: authed } = useAuthedFetch()
  const { status, address, source, magicEmail, magicIssuer } = useResolvedAuth()
  const walletClient    = useActiveWalletClient()
  const router          = useRouter()
  const setPlayer    = usePlayerStore(s => s.setPlayer)
  const player       = usePlayerStore(s => s.player)
  const playerSynced = usePlayerStore(s => s.playerSynced)

  const [step,           setStep]           = useState<Step>('verify')
  const [createdPlayer,  setCreatedPlayer]  = useState<null | Parameters<typeof TutorialArena>[0]['player']>(null)
  const [selectedClass, setSelectedClass] = useState<CharacterClass>('Berserker')
  const [nameInput,     setNameInput]     = useState('')
  const [username,      setUsername]      = useState('')
  const [pending,       setPending]       = useState(false)
  const [error,         setError]         = useState<string | null>(null)
  // Referral attribution. Layers 1-3 (URL, server cookie, localStorage) run in
  // getReferrer(); this field is layer 4 — the one that recovers a click on a
  // phone followed by a signup on a laptop, which no storage can bridge.
  const [referrer,      setReferrer]      = useState<string>('')
  const [referrerName,  setReferrerName]  = useState<string | null>(null)
  const [inviterInput,  setInviterInput]  = useState('')
  const [lookingUp,     setLookingUp]     = useState(false)

  // A player rebuilt from chain after the migration hasn't CONFIRMED their class
  // yet (it may be wrong). They're already a recognized user, so skip verify and
  // drop them straight onto the confirm screen, pre-filled with what we recovered.
  const confirming = !!player && player.character_confirmed === false
  // Pick up whatever attribution survived, and put a NAME to it so the new
  // player can see who they are crediting rather than a hex string.
  useEffect(() => {
    const found = getReferrer()
    if (!found) return
    setReferrer(found)
    const isCode = !found.startsWith('0x')
    fetch(`${process.env.NEXT_PUBLIC_API_URL}/${isCode ? 'ambassadors' : 'players'}/${found}`)
      .then(r => (r.ok ? r.json() : null))
      .then(p => { if (p) setReferrerName(isCode ? p.name : (p.username || p.character_name)) })
      .catch(() => {})
  }, [])

  /** Resolve a typed name to a wallet — the fallback when nothing survived. */
  async function lookupInviter(q: string) {
    const name = q.trim()
    if (!name) return
    setLookingUp(true)
    try {
      // An ambassador code typed in person ("sign up with code TOBI-UI").
      const amb = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/ambassadors/${encodeURIComponent(name.toLowerCase())}`)
      if (amb.ok) {
        const a = await amb.json()
        setReferrer(a.code)
        setReferrerName(a.name)
        return
      }
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/players/search?q=${encodeURIComponent(name)}&exclude=${address}`,
      )
      const rows = res.ok ? await res.json() : []
      if (rows.length) {
        setReferrer(rows[0].wallet_address)
        setReferrerName(rows[0].username || rows[0].character_name)
      } else {
        setReferrerName(null)
      }
    } catch { /* leave it unset — a missing referral is not worth blocking on */ }
    finally { setLookingUp(false) }
  }

  useEffect(() => {
    if (confirming && player) {
      setSelectedClass((player.character_class as CharacterClass) || 'Berserker')
      setNameInput(player.character_name || '')
      setUsername(player.username || '')
      setStep('confirm')
    }
  }, [confirming, player])

  // Auth session still resolving — wait; don't flash the sign-in screen.
  if (status === 'loading') return <LoadingScreen />

  // Player sync in progress — wait; don't flash the verify screen.
  if (address && !playerSynced) return <LoadingScreen />

  // Returning CONFIRMED user → home. An unconfirmed (reconstructed) player STAYS
  // here to run the confirm-your-class flow above.
  if (player && !confirming) { router.replace(afterSignupPath()); return null }

  if (status === 'unauthenticated' || !address) {
    return (
      <div className="fixed inset-0 flex flex-col items-center justify-center gap-6 px-6 text-center" style={{ background: '#04030c' }}>
        <p className="font-display font-black text-white text-2xl">Sign In to Play</p>
        <p className="text-slate-400 text-sm leading-relaxed max-w-xs">
          Connect your wallet to enter Valor and forge your warrior.
        </p>
        <ConnectButton />
      </div>
    )
  }

  // ── Step: VERIFY — GoodDollar identity gate ───────────────────────────────────
  if (step === 'verify') {
    return (
      <IdentityVerification
        walletAddress={address as `0x${string}`}
        onVerified={() => setStep('covenant')}
      />
    )
  }

  // ── Step: COVENANT — permanent identity intro (auto-advance to 'select') ──────
  if (step === 'covenant') {
    return <CovenantIntro onComplete={() => setStep('select')} />
  }

  // ── Step: SELECT ──────────────────────────────────────────────────────────────

  if (step === 'select') {
    return (
      <CharacterSelectScreen
        onSelect={(cls) => {
          setSelectedClass(cls)
          setNameInput(deterministicName(address))
          setStep('confirm')
        }}
      />
    )
  }

  // ── Step: CONFIRM ─────────────────────────────────────────────────────────────

  if (step === 'confirm') {
    const def           = CLASS_DEFINITIONS[selectedClass]
    const variance      = statVarianceFromWallet(address)
    const characterName = nameInput || deterministicName(address)
    const stats         = {
      attack:  def.stats.attack  + variance,
      defense: def.stats.defense + variance,
      speed:   def.stats.speed   + variance,
    }

    async function handleCreate() {
      if (!address) return
      setPending(true); setError(null)
      const uname = username.trim() ? username.trim() : null

      // ── Reconstructed player confirming: PATCH class/name/username + mark done ──
      if (confirming) {
        const res = await authedFetch(`/players/${address.toLowerCase()}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            character_class:     selectedClass,
            character_name:      characterName,
            username:            uname,
            character_confirmed: true,
          }),
        }, address, walletClient)
        if (res.status === 409) { setError('That username is already taken.'); setPending(false); return }
        if (!res.ok) { setError('Could not save. Please try again.'); setPending(false); return }
        setPlayer(await res.json())
        router.replace(afterSignupPath())          // returning user → straight to their dashboard
        return
      }

      // ── Brand-new player: create the row ──
      const now = new Date().toISOString()
      const newPlayer = {
        wallet_address:          address,
        play_style:              'Fighter' as const,
        avatar:                  '',
        character_name:          characterName,
        username:                uname,
        display_name:            null,
        character_class:         selectedClass,
        character_customization: {},
        rank:                    'Bronze' as const,
        xp:                      0,
        attack_stat:             stats.attack,
        defense_stat:            stats.defense,
        speed_stat:              stats.speed,
        g_earned_lifetime:       0,
        last_active:             now,
        decay_status:            'none' as const,
        decay_frozen_until:      null,
        wins:                    0,
        losses:                  0,
        magic_email:             magicEmail ?? null,
        magic_issuer:            magicIssuer ?? null,
        // Best-effort attribution. The server re-validates it and pays at most
        // once per new player, so a wrong or stale value costs nothing.
        // A code typed but not yet checked (they tapped Create without leaving the
        // field) still counts: the server resolves ambassador codes itself.
        referred_by:             referrer || inviterInput.trim().toLowerCase() || null,
      }
      const res = await authed(`/players`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newPlayer),
      }, address)
      if (res.status === 409) { setError('That username is already taken.'); setPending(false); return }
      if (!res.ok) {
        const e = await res.json().catch(() => ({})) as { error?: string }
        setError(e.error ?? 'Failed to create player. Please try again.'); setPending(false); return
      }
      // Attribution is spent — a second character on this device must not credit
      // the same referrer again.
      clearReferrer()
      const created = await res.json()
      setPlayer(created)
      setCreatedPlayer(created)
      // External wallets register the character on-chain themselves, from a tap
      // (their first own transaction is what counts them as active and onboarded).
      // Magic wallets send it silently in the background.
      setStep(source === 'magic' ? 'tutorial' : 'register')
    }

    return (
      <div className="fixed inset-0 z-60 overflow-hidden" style={{ background: '#04030c' }}>

        {/* Atmosphere */}
        <div className="absolute inset-0 pointer-events-none">
          <div className="absolute bottom-0 left-1/2 -translate-x-1/2" style={{
            width: '90%', height: '60%',
            background: `radial-gradient(ellipse at 50% 100%, ${def.accentColor}22 0%, transparent 65%)`,
          }} />
          <div className="absolute inset-x-0 top-0" style={{
            height: '30%',
            background: 'linear-gradient(180deg, rgba(4,3,12,0.9) 0%, transparent 100%)',
          }} />
          <div className="absolute inset-x-0 bottom-0" style={{
            height: '48%',
            background: 'linear-gradient(0deg, rgba(4,3,12,0.99) 0%, rgba(4,3,12,0.85) 55%, transparent 100%)',
          }} />
        </div>

        {/* Back button */}
        <button
          onClick={() => setStep('select')}
          className="absolute top-5 left-5 z-20 flex items-center gap-2 text-slate-500 hover:text-white transition-colors"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
            <path d="M15 18l-6-6 6-6" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-[10px] font-bold uppercase tracking-widest">Change Class</span>
        </button>

        {/* 3D character fills the screen */}
        <CharacterViewer
          glbPath={CHARACTER_GLB[selectedClass]}
          accentColor={def.accentColor}
          animationName="idle"
          modelKey={`confirm-${selectedClass}`}
          className="absolute inset-0"
        />

        {/* Bottom panel */}
        <div className="absolute inset-x-0 bottom-0 z-20 flex flex-col px-5 gap-4"
          style={{ paddingBottom: 'max(32px, env(safe-area-inset-bottom, 32px))' }}>

          {/* Name + class */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35 }}
          >
            <input
              type="text"
              value={nameInput}
              onChange={e => setNameInput(e.target.value.replace(/[^a-zA-Z0-9 _-]/g, '').slice(0, 24))}
              placeholder={deterministicName(address)}
              className="w-full bg-transparent border-b-2 font-display font-black leading-none focus:outline-none placeholder:opacity-30"
              style={{
                fontSize: 'clamp(2.2rem, 7vw, 3.5rem)',
                color: def.accentColor,
                textShadow: `0 0 32px ${def.accentColor}60`,
                borderColor: `${def.accentColor}40`,
                caretColor: def.accentColor,
              }}
            />
            <p className="font-display font-bold uppercase mt-1" style={{
              fontSize: '10px', letterSpacing: '0.28em', color: 'rgba(255,255,255,0.35)',
            }}>
              {def.name} · {def.tagline}
            </p>
            <p className="font-display font-bold uppercase mt-2" style={{
              fontSize: '8px', letterSpacing: '0.28em', color: 'rgba(255,255,255,0.18)',
            }}>
              ⬡ Warrior name · tap to edit
            </p>

            {/* Username — your unique @handle (optional; must be free) */}
            <div className="mt-3 flex items-center gap-2">
              <span className="font-display font-black text-lg" style={{ color: `${def.accentColor}99` }}>@</span>
              <input
                type="text"
                value={username}
                onChange={e => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20))}
                placeholder="username (optional)"
                className="flex-1 bg-transparent border-b font-display font-bold text-lg leading-none focus:outline-none placeholder:opacity-25 text-white"
                style={{ borderColor: 'rgba(255,255,255,0.15)', caretColor: def.accentColor }}
              />
            </div>

            {/* Who invited you. Pre-filled when attribution survived, typed when
                it did not — the only route that recovers a link opened on one
                device and acted on days later somewhere else. */}
            <div className="mt-4">
              {referrer && referrerName ? (
                <p className="text-xs text-slate-400">
                  Invited by <span className="font-bold text-white">{referrerName}</span>
                  {' '}·{' '}
                  <button
                    type="button"
                    onClick={() => { setReferrer(''); setReferrerName(null) }}
                    className="underline underline-offset-2 hover:text-white transition-colors"
                  >
                    not them?
                  </button>
                </p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] font-black uppercase tracking-[0.18em] text-slate-400">
                    Have an ambassador code or friend&apos;s name?
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={inviterInput}
                      onChange={e => setInviterInput(e.target.value)}
                      onBlur={() => void lookupInviter(inviterInput)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void lookupInviter(inviterInput) } }}
                      placeholder="e.g. tobi-ui (optional)"
                      autoCapitalize="none"
                      autoCorrect="off"
                      className="flex-1 rounded-lg px-3 py-2 text-sm text-white focus:outline-none placeholder:text-slate-600"
                      style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.14)' }}
                    />
                    {lookingUp && <span className="text-[10px] text-slate-500">checking…</span>}
                  </div>
                </div>
              )}
            </div>
          </motion.div>

          {/* Stats row */}
          <motion.div
            className="flex gap-2"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.08 }}
          >
            {[
              { l: 'ATK', v: stats.attack,  c: '#ef4444' },
              { l: 'DEF', v: stats.defense, c: '#3b82f6' },
              { l: 'SPD', v: stats.speed,   c: '#22c55e' },
            ].map(({ l, v, c }) => (
              <div
                key={l}
                className="flex-1 rounded-xl px-3 py-2.5 border flex flex-col items-center gap-0.5"
                style={{ background: 'rgba(255,255,255,0.03)', borderColor: `${c}22` }}
              >
                <span className="font-black text-white text-xl leading-none">{v}</span>
                <span className="font-bold uppercase text-[9px] tracking-widest" style={{ color: c }}>{l}</span>
              </div>
            ))}
          </motion.div>

          {/* Special ability teaser */}
          <motion.div
            className="rounded-xl px-4 py-2.5 border"
            style={{ background: def.accentColorDim, borderColor: `${def.accentColor}25` }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.3, delay: 0.14 }}
          >
            <p style={{ fontSize: '8px', letterSpacing: '0.2em', color: 'rgba(255,255,255,0.3)' }}
              className="uppercase font-bold mb-0.5">
              Special Ability
            </p>
            <p className="font-display font-black text-sm" style={{ color: def.accentColor }}>
              {def.special}
            </p>
            <p className="text-slate-500 text-xs mt-0.5">{def.specialDesc}</p>
          </motion.div>

          {error && (
            <p className="text-red-400 text-xs text-center">{error}</p>
          )}

          {/* CTA */}
          <motion.button
            onClick={handleCreate}
            disabled={pending}
            whileHover={{ scale: 1.02, filter: 'brightness(1.12)' }}
            whileTap={{ scale: 0.97 }}
            className="relative overflow-hidden font-display font-black uppercase w-full disabled:opacity-50 mb-2"
            style={{
              fontSize: 'clamp(13px, 2.6vw, 16px)',
              letterSpacing: '0.24em',
              color: '#080610',
              padding: 'clamp(16px, 3vw, 20px) 0',
              background: `linear-gradient(135deg, ${def.accentColor}ee, ${def.accentColor})`,
              clipPath: 'polygon(12px 0%, 100% 0%, calc(100% - 12px) 100%, 0% 100%)',
              boxShadow: `0 0 36px ${def.accentColor}55, 0 6px 24px rgba(0,0,0,0.9)`,
            }}
          >
            {/* Shimmer */}
            <motion.div
              className="absolute inset-0 pointer-events-none"
              style={{ background: 'linear-gradient(108deg, transparent 28%, rgba(255,255,255,0.25) 50%, transparent 72%)' }}
              animate={{ x: ['-140%', '220%'] }}
              transition={{ duration: 2.4, repeat: Infinity, ease: 'linear', repeatDelay: 2.5 }}
            />
            {pending
              ? (confirming ? 'Saving...' : 'Forging Your Legacy...')
              : (confirming ? 'Confirm Character' : 'Forge Your Legacy')}
          </motion.button>
        </div>
      </div>
    )
  }

  // ── Step: REGISTER ON-CHAIN (external wallets) ───────────────────────────────
  if (step === 'register' && createdPlayer && address) {
    return <RegisterOnChain wallet={address} walletClient={walletClient} onDone={() => setStep('tutorial')} />
  }

  // ── Step: TUTORIAL ───────────────────────────────────────────────────────────
  if (step === 'tutorial' && createdPlayer) {
    return (
      <TutorialArena
        player={createdPlayer}
        onComplete={() => router.replace(afterSignupPath())}
      />
    )
  }

  return null
}

// ── Covenant intro — "One human. One warrior." ────────────────────────────────

const LINES = [
  { text: 'ONE HUMAN',   delay: 0    },
  { text: 'ONE WARRIOR', delay: 0.45 },
]

function CovenantIntro({ onComplete }: { onComplete: () => void }) {
  const [phase, setPhase] = useState<'in' | 'hold' | 'out'>('in')

  useEffect(() => {
    const t1 = setTimeout(() => setPhase('hold'), 1200)
    const t2 = setTimeout(() => setPhase('out'),  2200)
    const t3 = setTimeout(onComplete,             2900)
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3) }
  }, [onComplete])

  return (
    <motion.div
      className="fixed inset-0 z-70 flex flex-col items-center justify-center gap-3"
      style={{ background: '#04030c' }}
      animate={phase === 'out' ? { opacity: 0 } : { opacity: 1 }}
      transition={{ duration: 0.6 }}
    >
      {/* Background bloom */}
      <motion.div
        className="absolute inset-0 pointer-events-none"
        style={{ background: 'radial-gradient(ellipse 60% 50% at 50% 50%, rgba(234,179,8,0.12), transparent)' }}
        animate={phase === 'hold' ? { opacity: [0.6, 1, 0.6] } : { opacity: 0.6 }}
        transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
      />

      {LINES.map(({ text, delay }) => (
        <motion.p
          key={text}
          className="font-display font-black text-center"
          style={{
            fontSize: 'clamp(1.4rem, 5vw, 2.6rem)',
            letterSpacing: '0.18em',
            color: text === 'FOREVER' ? '#eab308' : 'rgba(255,255,255,0.85)',
            textShadow: text === 'FOREVER' ? '0 0 40px rgba(234,179,8,0.5)' : undefined,
          }}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        >
          {text}
        </motion.p>
      ))}

      {/* Horizontal rule */}
      <motion.div
        className="h-px w-32 mt-2"
        style={{ background: 'linear-gradient(90deg, transparent, rgba(234,179,8,0.6), transparent)' }}
        initial={{ scaleX: 0 }} animate={{ scaleX: 1 }}
        transition={{ delay: 1.0, duration: 0.5 }}
      />
    </motion.div>
  )
}
