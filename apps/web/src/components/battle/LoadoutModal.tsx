'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { X, Check, AlertTriangle, Flashlight, Moon, Crosshair, Zap } from 'lucide-react'
import type { Item } from '@/types'
import { CAMPAIGN } from '@/engine/fps/campaign'
import { usePlayerStore } from '@/stores/usePlayerStore'
import { useActiveWalletClient } from '@/hooks/useActiveWalletClient'
import { authedFetch } from '@/lib/playerAuth'
import { gunIdFromItemId, GunIcon } from '@/components/marketplace/GunIcons'
import { CLASS_DEFINITIONS } from '@/lib/classes'
import {
  GUN_ITEM_ID, AMMO_ITEM_ID, ATTACHMENT_ITEM_ID,
  equippedGunId, equippedSidearmId, gunSlot, equippedAmmoId, equippedAttachments, ownedFieldKit,
} from '@/lib/guns'
import { GUN_CATALOG, gunDps, type GunId } from '@/engine/combat/GunStats'
import {
  AMMO_CATALOG, ATTACHMENT_CATALOG, resolveGunStats,
  type AmmoId, type AttachmentId, type AttachmentSlot,
} from '@/engine/combat/Loadout'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'

// Field kit — tactical gear you BUY in the Marketplace, then fit here and carry
// into the op (see fight?kit=). kit_id maps to the engine's FpsSim attachment.
type KitId = 'light' | 'laser' | 'nvg'
const KIT_META: Record<KitId, { label: string; desc: string }> = {
  light: { label: 'Tactical Flashlight', desc: 'Forward light cone for dark ops' },
  nvg:   { label: 'Night Vision', desc: 'Lifts the dark on night operations' },
  laser: { label: 'Laser Sight', desc: 'Tighter hip-fire' },
}

const SLOTS: { slot: AttachmentSlot; label: string }[] = [
  { slot: 'barrel', label: 'Barrel' },
  { slot: 'optic', label: 'Optic' },
  { slot: 'grip', label: 'Grip' },
  { slot: 'magazine', label: 'Magazine' },
]

interface Props {
  /** Campaign op this is for, if any. Endless and Seasonal waves have no op — they
   *  issue no weapon of their own, so you carry purely what you equipped. */
  opIndex?: number
  opName: string
  /** Overrides the "OP n" eyebrow, e.g. "Seasonal · Wave 7". */
  label?: string
  /** Wording on the confirm button; waves "enter" rather than "deploy". */
  cta?: string
  walletAddress?: string
  onClose: () => void
  onDeploy: (kit: KitId[]) => void
  /** Face-Off: combat stats are fixed for staked-money fairness (see
   *  arena_server.rs's module doc), so ammo/attachments/field-kit have
   *  nothing to affect there. Hides those sections — only the weapon
   *  (cosmetic there, but still equipped for real everywhere else) stays. */
  weaponOnly?: boolean
}

// ── Pictures ────────────────────────────────────────────────────────────────
/** A baked item picture, falling back to a drawn icon when a gun has no art yet. */
function Art({ src, gunId, className, style }: { src: string | null; gunId?: GunId; className?: string; style?: React.CSSProperties }) {
  const [bad, setBad] = useState(false)
  if (!src || bad) {
    return gunId
      ? <div className={`flex items-center justify-center ${className ?? ''}`} style={style}><GunIcon gunId={gunId} size={56} color="#cfe0ea" /></div>
      : <div className={className} style={style} />
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt="" draggable={false} onError={() => setBad(true)} className={`object-contain select-none ${className ?? ''}`} style={{ filter: 'drop-shadow(0 6px 10px rgba(0,0,0,.6))', ...style }} />
}
const gunSrc = (g: GunId) => `/items/gun_${g}.png`
const ammoSrc = (a: AmmoId) => (AMMO_CATALOG[a].burnDps > 0 ? '/items/ammo_incendiary.png' : '/items/ammo_standard.png')
const slotSrc = (slot: AttachmentSlot) => `/items/${slot}.png`
const KIT_ICON: Record<KitId, typeof Flashlight> = { light: Flashlight, nvg: Moon, laser: Crosshair }

/** A picker card: picture, name, one line of detail, a selected ring. */
function Card({ selected, onClick, accent, title, sub, children, tag }: {
  selected: boolean; onClick: () => void; accent: string; title: string; sub?: string; children: React.ReactNode; tag?: string
}) {
  return (
    <button onClick={onClick} aria-pressed={selected}
      className="relative flex flex-col items-stretch text-left rounded-xl border p-2 transition-all hover:-translate-y-0.5"
      style={{
        background: selected ? `linear-gradient(180deg, ${accent}22, rgba(8,10,16,.9))` : 'rgba(10,12,18,.85)',
        borderColor: selected ? accent : 'rgba(42,46,60,.9)',
        boxShadow: selected ? `0 0 0 1px ${accent}55, 0 6px 22px ${accent}22` : 'none',
      }}>
      {selected && (
        <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full flex items-center justify-center" style={{ background: accent }}>
          <Check size={11} className="text-black" strokeWidth={3} />
        </span>
      )}
      {tag && <span className="absolute top-1.5 left-1.5 text-[9px] font-black px-1.5 py-0.5 rounded" style={{ background: 'rgba(0,0,0,.55)', color: accent }}>{tag}</span>}
      <div className="h-16 flex items-center justify-center">{children}</div>
      <p className="text-[12px] font-bold text-white leading-tight truncate mt-1">{title}</p>
      {sub && <p className="text-[10px] text-slate-500 leading-snug line-clamp-2">{sub}</p>}
    </button>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="flex items-baseline justify-between mb-2">
        <p className="text-[11px] uppercase tracking-[0.2em] font-bold text-slate-400">{title}</p>
        {hint && <p className="text-[10px] text-slate-600">{hint}</p>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">{children}</div>
    </section>
  )
}

/** One stat as a bar against the best gun in the game. */
function StatBar({ label, value, max, text, color }: { label: string; value: number; max: number; text: string; color: string }) {
  const pct = Math.max(4, Math.min(100, (value / max) * 100))
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 text-[9px] font-bold tracking-widest text-slate-500">{label}</span>
      <div className="flex-1 h-1.5 rounded-full overflow-hidden" style={{ background: 'rgba(255,255,255,.08)' }}>
        <div className="h-full rounded-full" style={{ width: `${pct}%`, background: `linear-gradient(90deg, ${color}88, ${color})` }} />
      </div>
      <span className="w-10 text-right text-[10px] font-bold text-slate-200 tabular-nums">{text}</span>
    </div>
  )
}

const ALL_GUNS = Object.values(GUN_CATALOG)
const STAT_MAX = {
  dmg: Math.max(...ALL_GUNS.map((g) => g.damage * (g.pellets ?? 1))),
  rpm: Math.max(...ALL_GUNS.map((g) => g.fireRate)),
  range: Math.max(...ALL_GUNS.map((g) => g.range)),
  mag: Math.max(...ALL_GUNS.map((g) => g.magazine)),
  dps: Math.max(...ALL_GUNS.map((g) => gunDps(g))),
}

export default function LoadoutModal({ opIndex, opName, label, cta, walletAddress, onClose, onDeploy, weaponOnly }: Props) {
  const inventory = usePlayerStore((s) => s.inventory)
  const toggleEquip = usePlayerStore((s) => s.toggleEquip)
  const walletClient = useActiveWalletClient()

  const { data: items = [] } = useQuery({
    queryKey: ['items-all'],
    queryFn: async () => {
      const res = await fetch(`${API}/items`)
      if (!res.ok) return []
      // Cast alone is a lie about a network response — a non-list here would leave
      // every owned weapon out of the picker with no sign anything went wrong.
      const all = await res.json()
      return Array.isArray(all) ? (all as Item[]) : []
    },
  })

  const ownedIds = new Set(inventory.map((i) => i.item_id))
  const owned = items.filter((i) => ownedIds.has(i.id))
  const ownedAll = owned.map((i) => gunIdFromItemId(i.id)).filter((g): g is GunId => !!g)
  // Two slots: a primary, and the pistol you swap to.
  const ownedGuns = ownedAll.filter((g) => gunSlot(g) === 'primary')
  const ownedPistols = ownedAll.filter((g) => gunSlot(g) === 'pistol')
  const ownedAmmo = owned.filter((i) => i.category === 'ammo')
  const ownedAttach = owned.filter((i) => i.category === 'attachment')
  const ownedKit = ownedFieldKit(inventory) // field-kit gear you've bought

  // Selection starts from what's currently equipped (engine ids).
  const [gun, setGun] = useState<GunId>(() => equippedGunId(inventory))
  const [pistol, setPistol] = useState<GunId>(() => equippedSidearmId(inventory))
  const [ammo, setAmmo] = useState<AmmoId>(() => equippedAmmoId(inventory))
  const [attach, setAttach] = useState<Partial<Record<AttachmentSlot, AttachmentId>>>(() => equippedAttachments(inventory))
  const [kit, setKit] = useState<Set<KitId>>(new Set())
  const [deploying, setDeploying] = useState(false)

  function patch(itemId: string, equipped: boolean) {
    if (!walletAddress) return Promise.resolve()
    return authedFetch(`/players/${walletAddress}/inventory/${itemId}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ equipped }),
    }, walletAddress, walletClient).catch(() => {})
  }

  /** Make the inventory's equipped flags match `wantEquipped` across `candidates`. */
  async function reconcile(candidateItemIds: string[], wantEquipped: Set<string>) {
    for (const id of candidateItemIds) {
      const cur = inventory.find((i) => i.item_id === id)?.equipped ?? false
      const want = wantEquipped.has(id)
      if (cur !== want) { toggleEquip(id); await patch(id, want) }
    }
  }

  async function handleDeploy() {
    setDeploying(true)
    // Guns: exactly the chosen one equipped (sidearm = none owned equipped).
    const gunItemIds = ownedGuns.map((g) => GUN_ITEM_ID[g as Exclude<GunId, 'sidearm'>]).filter(Boolean)
    const wantGun = new Set(gun !== 'sidearm' ? [GUN_ITEM_ID[gun as Exclude<GunId, 'sidearm'>]] : [])
    // Ammo: the chosen one (standard = none owned equipped).
    const ammoItemIds = ownedAmmo.map((i) => i.id)
    const wantAmmo = new Set(ammo !== 'standard' ? [AMMO_ITEM_ID[ammo as Exclude<AmmoId, 'standard'>]] : [])
    // Attachments: one per slot.
    const attachItemIds = ownedAttach.map((i) => i.id)
    const wantAttach = new Set(
      Object.values(attach).filter(Boolean).map((a) => ATTACHMENT_ITEM_ID[a as AttachmentId]),
    )
    await reconcile(gunItemIds, wantGun)
    // Pistol slot: the chosen one (the service sidearm = no bought pistol equipped).
    const pistolItemIds = ownedPistols.map((g) => GUN_ITEM_ID[g as Exclude<GunId, 'sidearm'>]).filter(Boolean)
    const wantPistol = new Set(pistol !== 'sidearm' ? [GUN_ITEM_ID[pistol as Exclude<GunId, 'sidearm'>]] : [])
    await reconcile(pistolItemIds, wantPistol)
    await reconcile(ammoItemIds, wantAmmo)
    await reconcile(attachItemIds, wantAttach)
    onDeploy([...kit])
  }

  const chosenGun = GUN_CATALOG[gun]
  // The weapon this op hands you if you bring nothing better. Your equipped gun is now
  // ALWAYS the one you deploy with (a bought gun is never silently overridden) — so if
  // it's a lower tier than what the op would issue, say so plainly here. That's the fix
  // for "I bought a gun and nothing changed": now it changes, and you're told when the
  // op's issued weapon would have been the stronger pick. The starter sidearm is the one
  // exception — picking it deploys the issued weapon (the floor), so no warning there.
  const issuedGun = opIndex !== undefined && CAMPAIGN[opIndex]?.gun ? GUN_CATALOG[CAMPAIGN[opIndex].gun] : null
  const underGunned = gun !== 'sidearm' && issuedGun != null && chosenGun.tier < issuedGun.tier

  // ── The showcase: who you are and what you're carrying ──
  const player = usePlayerStore((st) => st.player)
  const cls = player?.character_class ?? 'Sentinel'
  const classDef = CLASS_DEFINITIONS[cls] ?? CLASS_DEFINITIONS.Sentinel
  const accent = classDef.accentColor
  const portrait = (player?.character_customization as { avatar_url?: string } | null)?.avatar_url ?? `/characters/classes/${cls.toLowerCase()}.webp`
  // What the gun actually does with this ammo and these attachments.
  const eff = resolveGunStats(chosenGun, weaponOnly ? 'standard' : ammo, weaponOnly ? {} : attach)
  const boosters = owned.filter((i) => i.category === 'booster' && inventory.some((v) => v.item_id === i.id && v.equipped))
  const pistolDef = GUN_CATALOG[pistol]

  return (
    <motion.div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4"
      style={{ background: 'rgba(2,3,8,0.88)' }}
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      onClick={(e) => { if (e.target === e.currentTarget && !deploying) onClose() }}
    >
      <motion.div
        className="w-full max-w-5xl max-h-[92vh] rounded-2xl border overflow-y-auto md:overflow-hidden flex flex-col md:flex-row"
        style={{ background: '#07080d', borderColor: '#262a38' }}
        initial={{ opacity: 0, y: 18, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
      >
        {/* ── SHOWCASE: your soldier behind, your kit in front ── */}
        <div className="relative md:w-[44%] shrink-0 overflow-hidden">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={portrait} alt="" draggable={false}
            className="absolute inset-y-0 right-0 h-full w-[78%] object-cover object-top select-none pointer-events-none"
            style={{ opacity: 0.78, filter: `saturate(1.15) drop-shadow(0 0 30px ${classDef.glowColor})` }} />
          {/* Faded into black from the left and the bottom, with the class's colour glowing through */}
          <div className="absolute inset-0 pointer-events-none" style={{ background: `radial-gradient(ellipse 70% 60% at 75% 35%, ${accent}33, transparent 70%)` }} />
          <div className="absolute inset-0 pointer-events-none" style={{ background: 'linear-gradient(90deg, #07080d 14%, rgba(7,8,13,.6) 48%, rgba(7,8,13,.12) 100%)' }} />
          <div className="absolute inset-x-0 bottom-0 h-1/2 pointer-events-none" style={{ background: 'linear-gradient(0deg, #07080d 8%, transparent)' }} />

          <div className="relative flex flex-col gap-3 p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[10px] uppercase tracking-[0.3em] font-bold" style={{ color: '#37d0e0' }}>{label ?? `Loadout · OP ${(opIndex ?? 0) + 1}`}</p>
                <h2 className="font-display font-black text-white text-xl leading-tight">{opName}</h2>
                <span className="inline-block mt-1.5 text-[9px] font-black uppercase tracking-[0.18em] px-2 py-0.5 rounded-sm"
                  style={{ background: classDef.accentColorDim, color: accent, border: `1px solid ${accent}55` }}>
                  {player?.character_name ? `${player.character_name} · ` : ''}{cls}
                </span>
              </div>
              {!deploying && (
                <button onClick={onClose} className="md:hidden text-slate-400 hover:text-white transition-colors shrink-0"><X size={18} /></button>
              )}
            </div>

            {/* Primary — big, with what it does right now */}
            <div className="rounded-xl p-3 border backdrop-blur-sm" style={{ background: 'rgba(8,10,16,.55)', borderColor: `${accent}40` }}>
              <div className="flex items-center justify-between">
                <p className="text-[9px] uppercase tracking-[0.25em] font-bold text-slate-400">Primary</p>
                <span className="text-[9px] font-black px-1.5 py-0.5 rounded" style={{ background: `${accent}22`, color: accent }}>TIER {chosenGun.tier}</span>
              </div>
              <Art src={gunSrc(gun)} gunId={gun} className="w-full h-24 sm:h-28 my-1" />
              <p className="font-display font-black text-white text-lg leading-none">{chosenGun.name}</p>
              <div className="flex flex-col gap-1 mt-2.5">
                <StatBar label="DMG" value={eff.damage * (eff.pellets ?? 1)} max={STAT_MAX.dmg} text={`${Math.round(eff.damage)}${(eff.pellets ?? 1) > 1 ? `×${eff.pellets}` : ''}`} color="#ef4444" />
                <StatBar label="RATE" value={eff.fireRate} max={STAT_MAX.rpm} text={`${Math.round(eff.fireRate)}`} color="#f59e0b" />
                <StatBar label="ACC" value={eff.accuracy} max={1} text={`${Math.round(eff.accuracy * 100)}%`} color="#22c55e" />
                <StatBar label="RANGE" value={eff.range} max={STAT_MAX.range} text={`${eff.range}m`} color="#37d0e0" />
                <StatBar label="MAG" value={eff.magazine} max={STAT_MAX.mag} text={`${eff.magazine}`} color="#a78bfa" />
              </div>
              <p className="text-[10px] text-slate-500 mt-1.5">{Math.round(gunDps(eff))} DPS with this loadout</p>
            </div>

            {/* Pistol + everything else as pictures */}
            <div className="grid grid-cols-4 gap-2">
              <Chip title="Pistol" name={pistolDef.name} accent="#a78bfa" wide>
                <Art src={gunSrc(pistol)} gunId={pistol} className="h-9 w-full" />
              </Chip>
              {!weaponOnly && (
                <Chip title="Ammo" name={AMMO_CATALOG[ammo].name} accent="#f59e0b">
                  <Art src={ammoSrc(ammo)} className="h-9 w-full" />
                </Chip>
              )}
              {!weaponOnly && SLOTS.map(({ slot, label: sl }) => {
                const a = attach[slot]
                return (
                  <Chip key={slot} title={sl} name={a ? ATTACHMENT_CATALOG[a].name : 'Empty'} accent="#22c55e" empty={!a}>
                    <Art src={slotSrc(slot)} className="h-9 w-full" style={a ? undefined : { opacity: 0.18, filter: 'grayscale(1)' }} />
                  </Chip>
                )
              })}
              {!weaponOnly && [...kit].map((k) => {
                const Icon = KIT_ICON[k]
                return (
                  <Chip key={k} title="Field kit" name={KIT_META[k].label} accent="#a855f7">
                    <div className="h-9 flex items-center justify-center"><Icon size={22} style={{ color: '#c4a1ff' }} /></div>
                  </Chip>
                )
              })}
              {boosters.map((b) => (
                <Chip key={b.id} title="Boost" name={b.name} accent="#eab308">
                  <div className="h-9 flex items-center justify-center"><Zap size={22} style={{ color: '#facc15' }} /></div>
                </Chip>
              ))}
            </div>

            {underGunned && issuedGun && (
              <div className="flex items-start gap-2 rounded-lg px-3 py-2 border" style={{ background: 'rgba(245,158,11,0.10)', borderColor: 'rgba(245,158,11,0.45)' }}>
                <AlertTriangle size={14} className="shrink-0 mt-0.5" style={{ color: '#f59e0b' }} />
                <p className="text-[11px] leading-snug" style={{ color: '#f8d38a' }}>
                  This op issues the <span className="font-bold">{issuedGun.name}</span> (Tier {issuedGun.tier}), stronger than your <span className="font-bold">{chosenGun.name}</span>. You&apos;ll still deploy with yours.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* ── PICKER: pictures, not a list ── */}
        {/* On a phone the whole card scrolls as one page (DEPLOY stays pinned);
            side by side, only this column scrolls. */}
        <div className="flex-1 flex flex-col md:min-h-0 border-t md:border-t-0 md:border-l" style={{ borderColor: '#1c1f28' }}>
          <div className="hidden md:flex items-center justify-between px-5 pt-4 pb-2">
            <p className="text-[11px] uppercase tracking-[0.25em] font-bold text-slate-400">Choose your kit</p>
            {!deploying && (
              <button onClick={onClose} className="text-slate-500 hover:text-white transition-colors"><X size={18} /></button>
            )}
          </div>

          <div className="flex-1 md:overflow-y-auto px-5 pb-4 pt-4 md:pt-0 flex flex-col gap-5">
            <Section title="Primary weapon" hint={ownedGuns.length === 0 ? 'Buy guns in the Armoury' : undefined}>
              <Card accent="#37d0e0" selected={gun === 'sidearm'} onClick={() => setGun('sidearm')} title="Standard Sidearm" sub="Free starter · Tier 1" tag="T1">
                <Art src={gunSrc('sidearm')} gunId="sidearm" className="h-14 w-full" />
              </Card>
              {ownedGuns.map((g) => (
                <Card key={g} accent="#37d0e0" selected={gun === g} onClick={() => setGun(g)}
                  title={GUN_CATALOG[g].name} sub={`${Math.round(gunDps(GUN_CATALOG[g]))} DPS · ${GUN_CATALOG[g].magazine} mag`} tag={`T${GUN_CATALOG[g].tier}`}>
                  <Art src={gunSrc(g)} gunId={g} className="h-14 w-full" />
                </Card>
              ))}
            </Section>

            <Section title="Pistol · your swap">
              <Card accent="#a78bfa" selected={pistol === 'sidearm'} onClick={() => setPistol('sidearm')} title="Standard Sidearm" sub="Service pistol">
                <Art src={gunSrc('sidearm')} gunId="sidearm" className="h-14 w-full" />
              </Card>
              {ownedPistols.map((g) => (
                <Card key={g} accent="#a78bfa" selected={pistol === g} onClick={() => setPistol(g)}
                  title={GUN_CATALOG[g].name} sub={`${Math.round(gunDps(GUN_CATALOG[g]))} DPS`} tag={`T${GUN_CATALOG[g].tier}`}>
                  <Art src={gunSrc(g)} gunId={g} className="h-14 w-full" />
                </Card>
              ))}
            </Section>

            {weaponOnly && (
              <p className="text-[11px] text-slate-500 -mt-2">
                Face-Off stakes real G$, so combat stats are the same for both fighters. Your weapon shows up cosmetically; ammo, attachments and field kit don&apos;t apply here.
              </p>
            )}

            {!weaponOnly && (
              <Section title="Ammunition">
                <Card accent="#f59e0b" selected={ammo === 'standard'} onClick={() => setAmmo('standard')} title="Standard FMJ" sub="Free · factory rounds">
                  <Art src={ammoSrc('standard')} className="h-14 w-full" />
                </Card>
                {ownedAmmo.map((i) => {
                  const aid = (i.weapon_stats as { ammo_id?: AmmoId } | null)?.ammo_id
                  if (!aid) return null
                  return (
                    <Card key={i.id} accent="#f59e0b" selected={ammo === aid} onClick={() => setAmmo(aid)} title={AMMO_CATALOG[aid].name} sub={i.description}>
                      <Art src={ammoSrc(aid)} className="h-14 w-full" />
                    </Card>
                  )
                })}
              </Section>
            )}

            {!weaponOnly && ownedAttach.length > 0 && SLOTS.map(({ slot, label: sl }) => {
              const inSlot = ownedAttach.filter((i) => (i.weapon_stats as { slot?: string } | null)?.slot === slot)
              if (inSlot.length === 0) return null
              return (
                <Section key={slot} title={`Attachment · ${sl}`}>
                  <Card accent="#22c55e" selected={!attach[slot]} onClick={() => setAttach((p) => ({ ...p, [slot]: undefined }))} title="None">
                    <Art src={slotSrc(slot)} className="h-14 w-full" style={{ opacity: 0.2, filter: 'grayscale(1)' }} />
                  </Card>
                  {inSlot.map((i) => {
                    const aid = (i.weapon_stats as { attachment_id?: AttachmentId } | null)?.attachment_id
                    if (!aid) return null
                    return (
                      <Card key={i.id} accent="#22c55e" selected={attach[slot] === aid}
                        onClick={() => setAttach((p) => ({ ...p, [slot]: aid }))} title={ATTACHMENT_CATALOG[aid].name} sub={i.description}>
                        <Art src={slotSrc(slot)} className="h-14 w-full" />
                      </Card>
                    )
                  })}
                </Section>
              )
            })}

            {!weaponOnly && (
              ownedKit.length === 0 ? (
                <section>
                  <p className="text-[11px] uppercase tracking-[0.2em] font-bold text-slate-400 mb-2">Field kit</p>
                  <p className="text-[11px] text-slate-600">Buy field kit (flashlight, night vision, laser) in the Armoury to bring it into an op.</p>
                </section>
              ) : (
                <Section title="Field kit" hint="tap to bring">
                  {ownedKit.map((id) => {
                    const on = kit.has(id)
                    const Icon = KIT_ICON[id]
                    return (
                      <Card key={id} accent="#a855f7" selected={on} title={KIT_META[id].label} sub={KIT_META[id].desc}
                        onClick={() => setKit((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })}>
                        <Icon size={30} style={{ color: on ? '#c4a1ff' : '#5b5470' }} />
                      </Card>
                    )
                  })}
                </Section>
              )
            )}
          </div>

          {/* Deploy */}
          <div className="sticky bottom-0 p-4 sm:p-5 pt-3" style={{ borderTop: '1px solid #1c1f28', background: '#07080d' }}>
            <motion.button
              onClick={handleDeploy} disabled={deploying}
              whileTap={{ scale: 0.98 }}
              className="w-full py-3 rounded-xl font-display font-black text-black text-sm tracking-wide disabled:opacity-60"
              style={{ background: '#37d0e0', boxShadow: '0 0 24px rgba(55,208,224,.25)' }}
            >
              {deploying ? 'LOADING OUT…' : (cta ?? 'DEPLOY')}
            </motion.button>
          </div>
        </div>
      </motion.div>
    </motion.div>
  )
}

/** A small picture tile in the showcase: what's in that slot right now. */
function Chip({ title, name, accent, empty, wide, children }: { title: string; name: string; accent: string; empty?: boolean; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={`rounded-lg p-1.5 border flex flex-col ${wide ? 'col-span-2' : ''}`}
      style={{ background: 'rgba(8,10,16,.6)', borderColor: empty ? 'rgba(255,255,255,.06)' : `${accent}40`, borderStyle: empty ? 'dashed' : 'solid' }}>
      <p className="text-[8px] uppercase tracking-[0.18em] font-bold" style={{ color: empty ? '#4a5260' : accent }}>{title}</p>
      {children}
      <p className={`text-[9px] font-bold truncate ${empty ? 'text-slate-600' : 'text-slate-200'}`}>{name}</p>
    </div>
  )
}
