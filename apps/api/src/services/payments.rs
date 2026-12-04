//! G$ payments a player makes from their own wallet, through ValorRewardPool.
//!
//! Duel stakes, survival re-arms, debt repayments and withdrawals used to be the
//! relay calling G$ `transferFrom` on the token contract, so they were the relay's
//! transactions and on a contract GoodData doesn't track. Now the player's wallet
//! calls `payWithPermit` / `pay` on the main pool (a Valor contract), naming the
//! payment by a one-time ref the backend derives from `pay:{purpose}:{wallet}:{key}`.
//!
//! `take` settles one payment: it verifies the player's own transaction if they
//! sent one; if their send never landed it has the relay make the same payment with
//! the same signature (`payFor`); and if it did land but the app never reported the
//! hash, it finds it on-chain. A ref is credited to the game exactly once.

use ethers::types::{Address, H256, U256};
use std::str::FromStr;

use crate::services::chain::ChainWriter;

/// The signature a payment can fall back on. `deadline` 0 = the payer's existing
/// allowance to the pool (a re-arm session), no permit.
pub struct Permit<'a> {
    pub value: U256,
    pub deadline: u64,
    pub v: u8,
    pub r: &'a str,
    pub s: &'a str,
}

pub fn payment_ref(purpose: &str, wallet: &str, key: &str) -> [u8; 32] {
    ethers::utils::keccak256(format!("pay:{}:{}:{}", purpose, wallet.to_lowercase(), key).as_bytes())
}

/// A key the client picked for this payment: short, and nothing that could make
/// two different payments share a ref.
pub fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= 64 && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Settle one payment. Returns the tx hash that took it.
#[allow(clippy::too_many_arguments)]
pub async fn take(
    db: &sqlx::PgPool,
    chain: &ChainWriter,
    purpose: &str,
    wallet: &str,
    key: &str,
    to: Address,
    amount: U256,
    fee_to: Address,
    fee: U256,
    player_tx: Option<&str>,
    permit: &Permit<'_>,
) -> Result<String, String> {
    let payer: Address = wallet.parse().map_err(|_| "Invalid wallet address".to_string())?;
    let reference = payment_ref(purpose, wallet, key);
    let ref_hex = format!("0x{}", hex::encode(reference));

    // Already credited (a retried request): same answer again.
    if let Ok(Some(tx)) = sqlx::query_scalar::<_, String>("SELECT tx_hash FROM player_payments WHERE ref = $1")
        .bind(&ref_hex).fetch_optional(db).await
    {
        return Ok(tx);
    }

    let (tx, sent_by) = if let Some(h) = player_tx {
        let hash = H256::from_str(h.trim()).map_err(|_| "Invalid transaction hash".to_string())?;
        if !chain.verify_player_payment(hash, payer, to, amount, fee_to, fee, reference).await? {
            return Err("That transaction is not this payment".to_string());
        }
        (format!("{:?}", hash), "player")
    } else if chain.payment_ref_used(reference).await? {
        // The player's own send landed but its hash never reached us.
        match chain.find_payment_tx(reference).await? {
            Some(h) => (h, "player"),
            None => return Err("Payment already taken but its transaction wasn't found yet — try again shortly".to_string()),
        }
    } else {
        let h = chain.pay_for(payer, to, amount, fee_to, fee, reference, permit.value, permit.deadline, permit.v, permit.r, permit.s).await?;
        (h, "relay")
    };

    let inserted = sqlx::query(
        "INSERT INTO player_payments (ref, wallet, purpose, tx_hash, sent_by, amount_wei, fee_wei)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
    )
    .bind(&ref_hex).bind(wallet).bind(purpose).bind(&tx).bind(sent_by)
    .bind(rust_decimal::Decimal::from_str(&amount.to_string()).unwrap_or_default())
    .bind(rust_decimal::Decimal::from_str(&fee.to_string()).unwrap_or_default())
    .execute(db).await
    .map(|r| r.rows_affected() == 1)
    .unwrap_or(false);
    if !inserted {
        // Lost a race with the same payment (or the tx was already used for another ref).
        if let Ok(Some(existing)) = sqlx::query_scalar::<_, String>("SELECT tx_hash FROM player_payments WHERE ref = $1")
            .bind(&ref_hex).fetch_optional(db).await
        {
            return Ok(existing);
        }
        return Err("That transaction was already used for another payment".to_string());
    }
    if sent_by == "player" {
        crate::services::outbox::note_player_gas(db, chain, wallet, &tx).await;
    }
    Ok(tx)
}

/// Against a local Celo fork whose main pool runs the player-payment code (see the
/// outbox e2e notes), with real G$. Skipped unless OUTBOX_E2E=1 with TEST_DATABASE_URL
/// and the ChainWriter env set.
#[cfg(test)]
mod e2e {
    use super::*;
    use ethers::middleware::SignerMiddleware;
    use ethers::providers::{Http, Middleware, Provider};
    use ethers::signers::{LocalWallet, Signer};
    use ethers::types::TransactionRequest;

    ethers::contract::abigen!(
        ValorRewardPoolPay,
        r#"[
            function payWithPermit(address to, uint256 amount, address feeTo, uint256 fee, bytes32 ref, uint256 permitValue, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external
        ]"#
    );

    fn player() -> LocalWallet {
        LocalWallet::from_bytes(&ethers::utils::keccak256("valor-pay-e2e-player")).unwrap().with_chain_id(42220u64)
    }

    async fn g_call(provider: &Provider<Http>, data: Vec<u8>) -> Vec<u8> {
        let g: Address = crate::services::chain::DEFAULT_G_TOKEN.parse().unwrap();
        let tx: ethers::types::transaction::eip2718::TypedTransaction = TransactionRequest::new().to(g).data(data).into();
        provider.call(&tx, None).await.unwrap().to_vec()
    }

    /// Sign a real G$ EIP-2612 permit for the pool.
    async fn permit(provider: &Provider<Http>, w: &LocalWallet, spender: Address, value: U256, deadline: u64) -> (u8, String, String) {
        use ethers::abi::{encode, Token};
        let ds = g_call(provider, ethers::utils::id("DOMAIN_SEPARATOR()").to_vec()).await;
        let mut nonce_call = ethers::utils::id("nonces(address)").to_vec();
        nonce_call.extend(encode(&[Token::Address(w.address())]));
        let nonce = U256::from_big_endian(&g_call(provider, nonce_call).await);
        let sh = ethers::utils::keccak256(encode(&[
            Token::FixedBytes(ethers::utils::keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)").to_vec()),
            Token::Address(w.address()), Token::Address(spender), Token::Uint(value), Token::Uint(nonce), Token::Uint(U256::from(deadline)),
        ]));
        let mut buf = vec![0x19, 0x01]; buf.extend(&ds); buf.extend(sh);
        let sig = w.sign_hash(H256::from(ethers::utils::keccak256(buf))).unwrap();
        let mut r = [0u8; 32]; sig.r.to_big_endian(&mut r);
        let mut s = [0u8; 32]; sig.s.to_big_endian(&mut s);
        (sig.v as u8, format!("0x{}", hex::encode(r)), format!("0x{}", hex::encode(s)))
    }

    #[tokio::test]
    async fn stake_player_sent_relay_fallback_unreported_and_rearm() {
        if std::env::var("OUTBOX_E2E").ok().as_deref() != Some("1") { return; }
        let db = sqlx::PgPool::connect(&std::env::var("TEST_DATABASE_URL").unwrap()).await.unwrap();
        let chain = ChainWriter::from_env().expect("chain env");
        chain.refresh_signed_records_live().await;
        assert!(chain.payments_live(), "the forked main pool should have the payment functions");
        let pool = chain.reward_pool_address().unwrap();
        assert_eq!(chain.payment_spender(), pool);
        let w = player();
        let addr = w.address();
        let wallet = format!("{:?}", addr);
        let provider = Provider::<Http>::try_from(std::env::var("CELO_RPC_URL").unwrap()).unwrap();
        let client = SignerMiddleware::new(provider.clone(), w.clone());
        let dl = 4_000_000_000u64;
        let hundred = U256::from(100u64) * U256::exp10(18);
        let pool_contract = ValorRewardPoolPay::new(pool, std::sync::Arc::new(client.clone()));

        // 1. The player's own wallet pays a duel stake; the server verifies it.
        let before = chain.g_balance(addr).await.unwrap();
        let (v, r, s) = permit(&provider, &w, pool, hundred, dl).await;
        let key = format!("k{}", uuid::Uuid::new_v4().simple());
        let rref = payment_ref("duel_stake", &wallet, &key);
        let rcpt = pool_contract.pay_with_permit(pool, hundred, Address::zero(), U256::zero(), rref, hundred, U256::from(dl), v,
            H256::from_str(&r).unwrap().0, H256::from_str(&s).unwrap().0)
            .gas(700_000u64).send().await.unwrap().await.unwrap().unwrap();
        assert_eq!(rcpt.status.map(|s| s.as_u64()), Some(1), "the player's own payment succeeded");
        assert_eq!(rcpt.from, addr, "the player is the transaction sender");
        let h = format!("{:?}", rcpt.transaction_hash);
        let p = Permit { value: hundred, deadline: dl, v, r: &r, s: &s };
        let got = take(&db, &chain, "duel_stake", &wallet, &key, pool, hundred, Address::zero(), U256::zero(), Some(&h), &p).await.unwrap();
        assert_eq!(got, h);
        assert_eq!(take(&db, &chain, "duel_stake", &wallet, &key, pool, hundred, Address::zero(), U256::zero(), Some(&h), &p).await.unwrap(), h, "idempotent");
        assert_eq!(before - chain.g_balance(addr).await.unwrap(), hundred, "taken once");
        // A wrong amount is not this payment.
        assert!(take(&db, &chain, "duel_stake", &wallet, "other", pool, hundred / 2, Address::zero(), U256::zero(), Some(&h), &p).await.is_err());

        // 2. The player's send never happened: the relay takes it with the same permit.
        let (v, r, s) = permit(&provider, &w, pool, hundred, dl).await;
        let key2 = format!("k{}", uuid::Uuid::new_v4().simple());
        let before = chain.g_balance(addr).await.unwrap();
        let p2 = Permit { value: hundred, deadline: dl, v, r: &r, s: &s };
        let h2 = take(&db, &chain, "duel_stake", &wallet, &key2, pool, hundred, Address::zero(), U256::zero(), None, &p2).await.unwrap();
        assert_eq!(before - chain.g_balance(addr).await.unwrap(), hundred);
        let by: String = sqlx::query_scalar("SELECT sent_by FROM player_payments WHERE tx_hash = $1").bind(&h2).fetch_one(&db).await.unwrap();
        assert_eq!(by, "relay");

        // 3. The player paid but the app never reported the hash: found on-chain, not charged twice.
        let (v, r, s) = permit(&provider, &w, pool, hundred, dl).await;
        let key3 = format!("k{}", uuid::Uuid::new_v4().simple());
        let rref3 = payment_ref("withdraw", &wallet, &key3);
        let dest: Address = "0x000000000000000000000000000000000000dEaD".parse().unwrap();
        let treasury: Address = "0x00000000000000000000000000000000000000Ab".parse().unwrap();
        let net = U256::from(80u64) * U256::exp10(18);
        let fee = U256::from(20u64) * U256::exp10(18);
        let rcpt = pool_contract.pay_with_permit(dest, net, treasury, fee, rref3, hundred, U256::from(dl), v,
            H256::from_str(&r).unwrap().0, H256::from_str(&s).unwrap().0)
            .gas(700_000u64).send().await.unwrap().await.unwrap().unwrap();
        assert_eq!(rcpt.status.map(|s| s.as_u64()), Some(1));
        let p3 = Permit { value: hundred, deadline: dl, v, r: &r, s: &s };
        let before = chain.g_balance(addr).await.unwrap();
        let h3 = take(&db, &chain, "withdraw", &wallet, &key3, dest, net, treasury, fee, None, &p3).await.unwrap();
        assert_eq!(h3, format!("{:?}", rcpt.transaction_hash));
        assert_eq!(chain.g_balance(addr).await.unwrap(), before, "not charged twice");

        // 4. A re-arm granted from the armed allowance that the player never pays:
        //    the outbox worker has the relay take it from that same allowance.
        let cap = U256::from(50u64) * U256::exp10(18);
        let (v, r, s) = permit(&provider, &w, pool, cap, dl).await;
        chain.set_rearm_allowance(addr, cap, dl, v, &r, &s).await.unwrap();
        sqlx::query("INSERT INTO players (wallet_address, character_name, play_style) VALUES ($1, 'PAY', 'Fighter') ON CONFLICT DO NOTHING")
            .bind(&wallet).execute(&db).await.unwrap();
        let ref_id = format!("r{}", uuid::Uuid::new_v4().simple());
        sqlx::query("INSERT INTO survival_rearms (wallet_address, ref, action, amount, wave) VALUES ($1, $2, 'revive', 5, 3)")
            .bind(&wallet).bind(&ref_id).execute(&db).await.unwrap();
        let five = U256::from(5u64) * U256::exp10(18);
        let reference = payment_ref("rearm", &wallet, &ref_id);
        let (tx, relay_data) = chain.payment_from_allowance(addr, pool, five, reference).unwrap();
        crate::services::outbox::issue_after(&db, &tx, &wallet, serde_json::json!({
            "purpose": "rearm", "ref_id": ref_id, "amount": 5, "relay_data": format!("0x{}", hex::encode(&relay_data)),
        }), 0).await;
        let before = chain.g_balance(addr).await.unwrap();
        sqlx::query("UPDATE onchain_outbox SET relay_after = now() - interval '1 second' WHERE record_id = $1")
            .bind(format!("0x{}", hex::encode(reference))).execute(&db).await.unwrap();
        crate::services::outbox::sweep(&db, &chain).await;
        let (st, rtx): (String, Option<String>) = sqlx::query_as("SELECT status, tx_hash FROM survival_rearms WHERE wallet_address = $1 AND ref = $2")
            .bind(&wallet).bind(&ref_id).fetch_one(&db).await.unwrap();
        assert_eq!(st, "paid");
        assert!(rtx.is_some());
        assert_eq!(before - chain.g_balance(addr).await.unwrap(), five, "re-arm taken once from the allowance");
        let n: i64 = sqlx::query_scalar("SELECT count(*) FROM g_ledger WHERE wallet_address = $1 AND category = 'survival_rearm' AND tx_hash = $2")
            .bind(&wallet).bind(&rtx).fetch_one(&db).await.unwrap();
        assert_eq!(n, 1);
    }
}
