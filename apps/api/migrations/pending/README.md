Migrations staged here are NOT part of the applied set (`migrate.rs`'s
`MIGRATIONS` list only covers `migrations/*.sql`, not this subfolder, and its
own test enforces that 1:1 correspondence).

A file lands here when it depends on something outside this repo's control —
most often a Safe transaction that hasn't been executed yet. Moving it back up
into `migrations/` and adding it to `MIGRATIONS` is itself the "turn this on"
step; do that only after the real-world precondition the file's header
describes is actually confirmed, not before.

- `add_class_guns_onchain.sql` — waits on the Safe batch in
  `contracts/script/RegisterClassGuns.s.sol` (registers Breacher 12 / Longhorn
  .44 on ValorItems + ValorMarketplace). Move it up and wire it into
  `migrate.rs` once that batch is confirmed on-chain.
