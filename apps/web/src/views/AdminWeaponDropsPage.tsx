'use client'

import { useCallback, useEffect, useState } from 'react'
import { BTN_DANGER, BTN_GHOST, BTN_GOLD, INPUT, LABEL, PANEL, PageBanner, SectionTitle, SignInCard, Badge } from '@/components/admin/ui'

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080'
// Same key AdminPage writes, so signing in there signs you in here (same tab).
const SESSION_KEY = 'valor-admin-session'

interface MarketItem { id: string; name: string; category: string; price_g: number; on_chain_id: number | null }
interface WeaponDropAdmin { id: string; item_id: string; item_name: string; starts_at: string; ends_at: string }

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

function statusOf(d: WeaponDropAdmin): { label: string; tone: 'gold' | 'slate' | 'green' } {
  const now = Date.now()
  const starts = new Date(d.starts_at).getTime()
  const ends = new Date(d.ends_at).getTime()
  if (now < starts) return { label: 'upcoming', tone: 'slate' }
  if (now > ends) return { label: 'ended', tone: 'slate' }
  return { label: 'live', tone: 'gold' }
}

export default function AdminWeaponDropsPage() {
  const [token, setToken] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [items, setItems] = useState<MarketItem[]>([])
  const [drops, setDrops] = useState<WeaponDropAdmin[]>([])
  const [pickItem, setPickItem] = useState('')
  const [startsAt, setStartsAt] = useState('')
  const [endsAt, setEndsAt] = useState('')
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
    if (!window.confirm(`Schedule "${item?.name}" as the weapon drop from ${new Date(startsIso).toLocaleString()} to ${new Date(endsIso).toLocaleString()}?`)) return
    setMsg(null)
    const res = await authed('/admin/weapon-drops', {
      method: 'POST',
      body: JSON.stringify({ item_id: pickItem, starts_at: startsIso, ends_at: endsIso }),
    })
    const j = await res.json().catch(() => ({}))
    setMsg(res.ok ? 'Drop scheduled.' : (j as { error?: string }).error ?? 'Could not schedule drop')
    if (res.ok) { setStartsAt(''); setEndsAt(''); await loadDrops() }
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
                    </p>
                    <p className="text-slate-500 text-xs mt-0.5">
                      {new Date(d.starts_at).toLocaleString()} → {new Date(d.ends_at).toLocaleString()}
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
                <select value={pickItem} onChange={(e) => setPickItem(e.target.value)} className={INPUT}>
                  {items.length === 0 && <option value="" className="bg-black">No weapons in the catalog</option>}
                  {items.map((i) => (
                    <option key={i.id} value={i.id} className="bg-black">
                      {i.name} · {i.price_g.toLocaleString()} G$ {i.on_chain_id === null ? '(not on-chain)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Starts</span>
                <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} className={INPUT} />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className={LABEL}>Ends</span>
                <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} className={INPUT} />
              </label>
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
