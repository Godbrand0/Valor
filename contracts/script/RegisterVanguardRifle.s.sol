// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Script.sol";
import "../src/ValorItems.sol";
import "../src/ValorMarketplace.sol";

/// @notice Registers the Vanguard Rifle (item 34) on-chain so it can actually be
///         bought. A purchase builds a G$ permit against the ON-CHAIN listing, so
///         an item that exists only in the database reverts at checkout.
///
/// @dev    forge script script/RegisterVanguardRifle.s.sol \
///           --rpc-url $CELO_RPC_URL --broadcast
///         Env: DEPLOYER_PRIVATE_KEY (must be the contracts' owner), ITEMS_CONTRACT,
///         MARKETPLACE_CONTRACT.
///
/// ⚠️ PRICE MUST MATCH the DB exactly. `items.price_g` and the on-chain listing are
///    two halves of the same permit — if they disagree, the signature is built for a
///    different amount than the contract expects and every purchase reverts. This
///    value mirrors apps/api/migrations/add_vanguard_rifle.sql (1,000 G$).
contract RegisterVanguardRifle is Script {
    uint256 constant D = 1e18; // G$ decimals
    uint256 constant ITEM_ID = 34;
    uint256 constant PRICE_G = 1000;

    function run() external {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address itemsAddr   = vm.envAddress("ITEMS_CONTRACT");
        address marketAddr  = vm.envAddress("MARKETPLACE_CONTRACT");

        ValorItems       valorItems  = ValorItems(itemsAddr);
        ValorMarketplace marketplace = ValorMarketplace(marketAddr);

        vm.startBroadcast(deployerKey);
        valorItems.registerItem(ITEM_ID, 0, ""); // maxSupply 0 = unlimited
        marketplace.listItem(ITEM_ID, PRICE_G * D);
        vm.stopBroadcast();

        console.log("Registered + listed: Vanguard Rifle (id=%d, %d G$)", ITEM_ID, PRICE_G);
    }
}
