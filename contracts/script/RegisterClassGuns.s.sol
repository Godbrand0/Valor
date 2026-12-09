// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/ValorItems.sol";
import "../src/ValorMarketplace.sol";

/// @notice Registers the Breacher 12 (item 35) and Longhorn .44 (item 36) on-chain
///         so they can actually be bought. A purchase builds a G$ permit against
///         the ON-CHAIN listing, so an item that exists only in the database
///         reverts at checkout. Until this runs, both sell through the off-chain
///         "charges_offchain" path (handlers/items.rs) — see
///         apps/api/migrations/add_class_guns.sql.
///
/// @dev    OWNERSHIP IS THE SAFE, NOT AN EOA.
///         ValorItems and ValorMarketplace were handed to the 3-of-3 Safe
///         (HandOverCeloToSafe.s.sol). `owner()` on both contracts resolves to
///         that Safe's address, confirmed on-chain before writing this. Running
///         this with `--broadcast` and a plain EOA key reverts with
///         "caller is not owner" unless that key happens to BE a Safe signer
///         running through the Safe's own execTransaction — a plain forge
///         broadcast is not that.
///
///         The reliable path is Safe{Wallet}'s Transaction Builder
///         (app.safe.global → New transaction → Transaction Builder), adding
///         FOUR contract-interaction calls in one batch, in this order:
///           1. ValorItems.registerItem(35, 0, "")   — Breacher 12
///           2. ValorMarketplace.listItem(35, 300 * 1e18)
///           3. ValorItems.registerItem(36, 0, "")   — Longhorn .44
///           4. ValorMarketplace.listItem(36, 400 * 1e18)
///         Batching all four means either none of it lands or all of it does —
///         no gun half-registered.
///
///         This script still runs fine against a LOCAL FORK (no --broadcast,
///         or `vm.prank` the Safe in a test) to sanity-check the calls before
///         building the Safe batch by hand, and gives the exact calldata via
///         `forge script ... -vvvv` if the Transaction Builder's raw-data entry
///         is easier than wiring up each function in its UI.
///
/// ⚠️ PRICES MUST MATCH the DB exactly (300 / 400 G$). `items.price_g` and the
///    on-chain listing are two halves of the same permit — if they disagree,
///    every purchase reverts. Mirrors
///    apps/api/migrations/add_class_guns_onchain.sql.
contract RegisterClassGuns is Script {
    uint256 constant D = 1e18; // G$ decimals

    uint256 constant BREACHER_ID = 35;
    uint256 constant BREACHER_PRICE_G = 300;

    uint256 constant LONGHORN_ID = 36;
    uint256 constant LONGHORN_PRICE_G = 400;

    function run() external {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address itemsAddr = vm.envAddress("ITEMS_CONTRACT");
        address marketAddr = vm.envAddress("MARKETPLACE_CONTRACT");

        ValorItems valorItems = ValorItems(itemsAddr);
        ValorMarketplace marketplace = ValorMarketplace(marketAddr);

        vm.startBroadcast(deployerKey);
        valorItems.registerItem(BREACHER_ID, 0, ""); // maxSupply 0 = unlimited
        marketplace.listItem(BREACHER_ID, BREACHER_PRICE_G * D);
        valorItems.registerItem(LONGHORN_ID, 0, "");
        marketplace.listItem(LONGHORN_ID, LONGHORN_PRICE_G * D);
        vm.stopBroadcast();

        console.log("Registered + listed: Breacher 12 (id=%d, %d G$)", BREACHER_ID, BREACHER_PRICE_G);
        console.log("Registered + listed: Longhorn .44 (id=%d, %d G$)", LONGHORN_ID, LONGHORN_PRICE_G);
    }
}
