'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { BTN_DANGER, BTN_GHOST, BTN_GOLD, INPUT, LABEL, PANEL, PageBanner, SectionTitle, SignInCard, Badge } from '@/components/admin/ui'
import { gunFromItemId } from '@/lib/guns'
import { GUN_CATALOG } from '@/engine/combat/GunStats'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'
// Same key AdminPage writes, so signing in there signs you in here (same tab).
const SESSION_KEY = 'valor-admin-session'

interface MarketItem { id: string; name: string; category: string; price_g: number; on_chain_id: number | null }
interface WeaponDropAdmin { id: string; item_id: string; item_name: string; starts_at: string; ends_at: string; exclusive: boolean; teaser_hours: number; edition: number | null }

function loadToken(): string | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY)
    if (!raw) return null
    const s = JSON.parse(raw) as { token: string; expires_at: number }
    return s.expires_at * 1000 > Date.now() ? s.token : null
  } catch {
    return null
  }
}

/** Tier of a weapon item, for the picker — null if it isn't a recognised gun. */
function tierOf(itemId: string): number | null {
  const gid = gunFromItemId(itemId)
  return gid ? GUN_CATALOG[gid].tier : null
}

function statusOf(d: WeaponDropAdmin): { label: string; tone: 'gold' | 'slate' | 'green' } {
  const now = Date.now()
  const starts = new Date(d.starts_at).getTime()
  const ends = new Date(d.ends_at).getTime()
  if (now < starts) return { label: 'upcoming', tone: 'slate' }
  if (now > ends) return { label: 'ended', tone: 'slate' }
  return { label: 'live', tone: 'gold' }
}

/**
 * A native `<select>` can't style its own option rows — on most browsers the
 * dropdown list is OS-rendered, ignoring padding/hover/selected styling beyond
 * background-color. That's why the old picker read as a flat, hard-to-scan
 * list with no tier shown. This renders every row itself.
 */
function WeaponPicker({ items, value, onChange }: { items: MarketItem[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDocClick)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDocClick); document.removeEventListener('keydown', onKey) }
  }, [open])

  const current = items.find((i) => i.id === value)

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={items.length === 0}
        className={`${INPUT} flex items-center justify-between gap-2 text-left disabled:opacity-50`}
      >
        {current ? (
          <span className="flex items-center gap-2 min-w-0">
            {tierOf(current.id) !== null && <Badge tone="cyan">T{tierOf(current.id)}</Badge>}
            <span className="text-white font-semibold truncate">{current.name}</span>
            <span className="text-slate-500 shrink-0">· {current.price_g.toLocaleString()} G$</span>
            {current.on_chain_id === null && <Badge tone="red">not on-chain</Badge>}
          </span>
        ) : (
          <span className="text-slate-600">No weapons in the catalog</span>
        )}
        <span className={`text-slate-500 transition-transform shrink-0 ${open ? 'rotate-180' : ''}`}>⌄</span>
      </button>

      {open && items.length > 0 && (
        <ul role="listbox" className="absolute z-20 mt-1.5 w-full max-h-72 overflow-y-auto rounded-xl border border-valor-border/80 bg-[#0b0e14] shadow-xl shadow-black/50 p-1">
          {items.map((i) => {
            const tier = tierOf(i.id)
            const selected = i.id === value
            return (
              <li key={i.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => { onChange(i.id); setOpen(false) }}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition-colors ${
                    selected ? 'bg-amber-500/15 border border-amber-500/40' : 'border border-transparent hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="w-5 shrink-0 text-amber-300">{selected ? '✓' : ''}</span>
                  {tier !== null && <Badge tone="cyan">T{tier}</Badge>}
                  <span className="text-white font-semibold truncate flex-1 min-w-0">{i.name}</span>
                  <span className="text-slate-400 text-sm shrink-0">{i.price_g.toLocaleString()} G$</span>
                  {i.on_chain_id === null && <Badge tone="red">not on-chain</Badge>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default function AdminWeaponDropsPage() {
  const [token, setToken] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [items, setItems] = useState<MarketItem[]>([])
  const [drops, setDrops] = useState<WeaponDropAdmin[]>([])
  const [pickItem, setPickItem] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
  const [exclusive, setExclusive] = useState(false)
  const [teaserHours, setTeaserHours] = useState(24)
  const [msg, setMsg] = useState<string | null>(null)

  useEffect(() => { setToken(loadToken()); setReady(true) }, [])

  const authed = useCallback(
    (path: string, init?: RequestInit) =>
      fetch(`${API}${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}), Authorization: `Bearer ${token}` } }),
    [token],
  )

  const loadItems = useCallback(async () => {
    const res = await fetch(`${API}/items`)
    if (res.ok) {
      const list: MarketItem[] = (await res.json()).filter((i: MarketItem) => i.category === 'weapon')
      setItems(list)
      setPickItem((cur) => cur || list[0]?.id || '')
    }
  }, [])

  const loadDrops = useCallback(async () => {
    const res = await authed('/admin/weapon-drops')
    if (res.ok) setDrops(await res.json())
    else if (res.status === 401) setToken(null)
  }, [authed])

  useEffect(() => { void loadItems() }, [loadItems])
  useEffect(() => { if (token) void loadDrops() }, [token, loadDrops])

  async function schedule() {
    if (!pickItem || !startsAt || !endsAt) return
    // datetime-local is in the BROWSER's timezone; toISOString converts to the
    // UTC the server stores, same convention as the season scheduler on /admin.
    const startsIso = new Date(startsAt).toISOString()
    const endsIso = new Date(endsAt).toISOString()
    if (endsIso <= startsIso) { setMsg('The drop must end after it starts.'); return }
    const item = items.find((i) => i.id === pickItem)
    const confirmMsg = exclusive
      ? `Schedule "${item?.name}" as an EXCLUSIVE drop from ${new Date(startsIso).toLocaleString()} to ${new Date(endsIso).toLocaleString()}? It can only be bought in this window — after it ends it's vaulted until you schedule a new one.`
      : `Schedule "${item?.name}" as the weapon drop from ${new Date(startsIso).toLocaleString()} to ${new Date(endsIso).toLocaleString()}?`
    if (!window.confirm(confirmMsg)) return
    setMsg(null)
    const res = await authed('/admin/weapon-drops', {
      method: 'POST',
      body: JSON.stringify({ item_id: pickItem, starts_at: startsIso, ends_at: endsIso, exclusive, teaser_hours: teaserHours }),
    })
    const j = await res.json().catch(() => ({}))
    setMsg(res.ok ? 'Drop scheduled.' : (j as { error?: string }).error ?? 'Could not schedule drop')
    if (res.ok) { setStartsAt(''); setEndsAt(''); setExclusive(false); setTeaserHours(24); await loadDrops() }
  }

  async function cancel(d: WeaponDropAdmin) {
    if (!window.confirm(`Cancel the "${d.item_name}" drop? This only removes the spotlight — nobody who already bought it loses it.`)) return
    setMsg(null)
    const res = await authed(`/admin/weapon-drops/${d.id}`, { method: 'DELETE' })
    const j = await res.json().catch(() => ({}))
    setMsg(res.ok ? 'Drop cancelled.' : (j as { error?: string }).error ?? 'Could not cancel drop')
    if (res.ok) await loadDrops()
  }

  if (!ready) return null
  if (!token) {
    return <SignInCard title="Weapon drops admin" body="Sign in on the Season ops page first, then come back here in the same tab." href="/admin" cta="Go to Season ops" />
  }

  const live = drops.find((d) => statusOf(d).label === 'live')

  return (
    <div className="w-full flex flex-col gap-8">
      <PageBanner
        kicker="Armoury"
        title="Weapon Drops"
        sub="One weapon is spotlighted in the shop each week. The weapon itself must already be registered on-chain and in the catalog — this only picks which one gets the banner, and when."
        aside={<>
          <div className="rounded-xl border border-valor-border/80 bg-black/45 backdrop-blur px-4 py-3">
            <p className="text-[9px] uppercase tracking-[0.22em] font-bold text-slate-500">This week</p>
            <p className="font-[family-name:var(--font-family-display)] font-black text-lg leading-tight mt-1.5 text-amber-300">{live ? live.item_name : 'None live'}</p>
          </div>
        </>}
      />

      {msg && (
        <div role="status" className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-200 flex items-center justify-between gap-3">
          <span>{msg}</span>
          <button onClick={() => setMsg(null)} aria-label="Dismiss" className="text-amber-400/70 hover:text-amber-300 text-lg leading-none">×</button>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-7 flex flex-col gap-3 min-w-0">
          <SectionTitle>Scheduled drops</SectionTitle>
          {drops.length === 0 && <p className="text-slate-600 text-sm">No drops scheduled yet. Schedule the first one on the right.</p>}
          {drops.map((d) => {
            const s = statusOf(d)
            return (
              <div key={d.id} className={PANEL}>
                <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
                  <div className="flex-1 min-w-0">
                    <p className="text-white font-bold flex items-center gap-2 flex-wrap">
                      {d.item_name}
                      <Badge tone={s.tone}>{s.label}</Badge>
                      {d.exclusive && <Badge tone="red">exclusive{d.edition ? ` #${d.edition}` : ''}</Badge>}
                    </p>
                    <p className="text-slate-500 text-xs mt-0.5">
                      {new Date(d.starts_at).toLocaleString()} → {new Date(d.ends_at).toLocaleString()}
                      {d.exclusive && s.label === 'ended' && ' · vaulted until rescheduled'}
                    </p>
                  </div>
                  <button onClick={() => void cancel(d)} className={BTN_DANGER}>Cancel</button>
                </div>
              </div>
            )
          })}
        </section>

        <div className="lg:col-span-5 flex flex-col gap-6 min-w-0 lg:sticky lg:top-24">
          <section className="flex flex-col gap-3">
            <SectionTitle>Schedule a drop</SectionTitle>
            <div className={`${PANEL} flex flex-col gap-3`}>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Weapon</span>
                <WeaponPicker items={items} value={pickItem} onChange={setPickItem} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Starts</span>
                <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Ends</span>
                <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
              </label>
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input type="checkbox" checked={exclusive} onChange={(e) => setExclusive(e.target.checked)} className="mt-0.5" />
                <span className="text-xs text-slate-300 leading-snug">
                  <span className="font-bold text-white">Exclusive drop</span> — only buyable in this window. After it ends it's vaulted (existing owners keep it) until you schedule a new window for it here.
                </span>
              </label>
              {exclusive && (
                <label className="flex flex-col gap-1.5">
                  <span className={LABEL}>Teaser (hours before it goes live)</span>
                  <input type="number" min={0} max={168} value={teaserHours} onChange={(e) => setTeaserHours(Math.max(0, Math.min(168, Number(e.target.value) || 0)))} className={INPUT} />
                </label>
              )}
              <button onClick={() => void schedule()} disabled={!pickItem || !startsAt || !endsAt} className={`${BTN_GOLD} py-2.5 mt-1`}>
                Schedule drop
              </button>
              <p className="text-slate-600 text-[11px]">New weapon not in the list? Register it on-chain and add it to the catalog first (migration + forge script), same as any other item — then it'll show up here.</p>
            </div>
          </section>
          <section className="flex flex-col gap-2">
            <button onClick={() => void loadDrops()} className={BTN_GHOST}>Refresh</button>
          </section>
        </div>
      </div>
    </div>
  )
}
