'use client'

/** A round's final table: kills, then fewest deaths. */
export function FfaStandings({ rows, me }: { rows: { id: string; name: string; kills: number; deaths: number }[]; me?: string | null }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-[10px] uppercase tracking-wider text-slate-500">
          <th className="text-left font-bold pb-1">#</th><th className="text-left font-bold pb-1">Player</th>
          <th className="text-right font-bold pb-1">K</th><th className="text-right font-bold pb-1">D</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.id} className={r.id === me ? 'text-amber-400 font-bold' : 'text-slate-200'}>
            <td className="py-0.5">{i + 1}</td><td>{r.name}</td><td className="text-right">{r.kills}</td><td className="text-right">{r.deaths}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
