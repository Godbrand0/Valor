'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import { Shield, Bomb, Loader2, Check } from 'lucide-react'
import { useSupplies, useBuySupplyPack, type SupplyPack } from '@/hooks/useSupplies'

function isUserRejection(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return msg.includes('rejected') || msg.includes('denied') || msg.includes('user cancel') || msg.includes('user declin')
}

/**
 * Supplies — armor plates and grenades, bought in packs and used up in fights
 * (campaign, Seasonal, Endless). One permit per pack; counts live on the server.
 */
export default function SuppliesShop({ walletAddress }: { walletAddress: string | undefined }) {
  const { data } = useSupplies(walletAddress)
  const { buy, pendingPack } = useBuySupplyPack(walletAddress)
  const [msg, setMsg] = useState<{ pack: string; text: string; ok: boolean } | null>(null)

  const packs = data?.packs ?? []
  const onBuy = async (p: SupplyPack) => {
    setMsg(null)
    try {
      await buy(p)
      setMsg({ pack: p.id, text: `+1 ${p.plates > 0 ? 'plate' : 'grenade'} added`, ok: true })
    } catch (e) {
      if (isUserRejection(e)) return
      setMsg({ pack: p.id, text: (e as Error).message, ok: false })
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {/* What you have */}
      <div className="grid grid-cols-2 gap-3">
        <Stock Icon={Shield} label="Armor Plates" n={data?.plates ?? 0} color="#7fd6ff" />
        <Stock Icon={Bomb} label="Frag Grenades" n={data?.grenades ?? 0} color="#ffb347" />
      </div>
      <div className="rounded-xl border border-valor-border bg-valor-surface p-4 text-xs text-slate-400 leading-relaxed">
        <p><span className="text-sky-300 font-bold">Armor plates</span> sit on top of your health and take damage first. One plate fills half the armor bar; two fill it. Press <b className="text-white">H</b> (or PLATE on mobile) to fit one.</p>
        <p className="mt-2"><span className="text-amber-300 font-bold">Frag grenades</span> arc, bounce and go off after a moment — walls block the blast. Press <b className="text-white">G</b> (or NADE on mobile) to throw.</p>
        <p className="mt-2">You carry up to 3 of each into a fight and can hold 10 in stock. Enemies rarely drop one, and those are free.</p>
      </div>

      {/* One of each: every tap buys exactly one */}
      <div className="grid sm:grid-cols-2 gap-3">
        {packs.map((p) => {
          const plate = p.plates > 0
          const color = plate ? '#7fd6ff' : '#ffb347'
          const owned = plate ? (data?.plates ?? 0) : (data?.grenades ?? 0)
          const full = owned >= (data?.max_stock ?? 10)
          const busy = pendingPack === p.id
          return (
            <motion.div key={p.id} className="rounded-xl p-4 flex flex-col gap-3"
              style={{ background: 'rgba(10,12,18,0.95)', border: `1px solid ${color}33` }}
              initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
              <div className="flex items-center gap-3">
                <span className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: `${color}18`, color }}>
                  {plate ? <Shield size={22} /> : <Bomb size={22} />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-white font-bold text-sm truncate">{p.name}</p>
                  <p className="text-[11px] text-slate-500">You have {owned}{full ? ' (max)' : ''}</p>
                </div>
                <span className="font-black text-lg whitespace-nowrap" style={{ color }}>{p.price_g} G$</span>
              </div>
              <button onClick={() => void onBuy(p)} disabled={!walletAddress || !!pendingPack || full}
                className="min-h-11 rounded-lg font-bold text-sm text-black disabled:opacity-40 flex items-center justify-center gap-2"
                style={{ background: color }}>
                {busy ? <><Loader2 size={15} className="animate-spin" /> Confirm in wallet…</> : !walletAddress ? 'Sign in to buy' : full ? `Holding the max (${data?.max_stock ?? 10})` : `Buy 1 · ${p.price_g} G$`}
              </button>
              {msg?.pack === p.id && (
                <p className={`text-xs flex items-center gap-1 ${msg.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                  {msg.ok && <Check size={13} />} {msg.text}
                </p>
              )}
            </motion.div>
          )
        })}
        {packs.length === 0 && <p className="text-slate-500 text-sm">Loading supplies…</p>}
      </div>
    </div>
  )
}

function Stock({ Icon, label, n, color }: { Icon: typeof Shield; label: string; n: number; color: string }) {
  return (
    <div className="rounded-xl p-3 flex items-center gap-3" style={{ background: 'rgba(10,12,18,0.95)', border: `1px solid ${color}2a` }}>
      <Icon size={20} style={{ color }} />
      <div>
        <p className="text-[10px] uppercase tracking-widest text-slate-500 font-bold">{label}</p>
        <p className="font-black text-xl" style={{ color }}>{n}</p>
      </div>
    </div>
  )
}
