// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentFixture} from "./utils/AgentFixture.sol";
import {AgentVault} from "../src/AgentVault.sol";
import {Policy} from "../src/libraries/AgentTypes.sol";

/// @notice crypto-security-review hunt items 7, 8 and 12 on the real system fixture (registry, factory, vault clone).
///         The vault has no shares: its only metric over time is the rolling day cap (dayUsedUsd6, headroomUsd6),
///         counted from what the agent moves at the registry's oracle value. Items 9, 10, 11 cite their tests in
///         docs/reports/burndown (hunt-7-12 table).
contract HuntItemsTest is AgentFixture {
    /// Item 7: a donation, then tiny and large deposits, move no metric; a real agent trade still moves it by its
    /// oracle value. (A metric read from balances would move here.)
    function test_hunt7_donation_and_deposits_move_no_metric_a_trade_does() public {
        uint256 cap = vault.headroomUsd6();
        assertEq(cap, 10_000e6, "fresh headroom = day cap");
        nvda.mint(address(vault), 3e18); // donation of a priced token
        usdc.mint(address(vault), 1); // tiny deposit
        usdc.mint(address(vault), 1_000_000e6); // large deposit
        assertEq(vault.dayUsedUsd6(), 0, "deposits counted as use");
        assertEq(vault.headroomUsd6(), cap, "deposits moved headroom");
        vm.prank(agent);
        vault.swap(address(adapter), address(usdc), address(nvda), 1_234e6, "");
        assertEq(vault.dayUsedUsd6(), 1_234e6, "trade not counted at its value");
        assertEq(vault.headroomUsd6(), cap - 1_234e6, "headroom after trade");
    }

    /// Item 8: first money. Funds sent to the predicted address before the vault exists; at open the metrics read
    /// zero use and full headroom, a zero-balance vault reads the same, a deposit cannot lower headroom, and the
    /// pre-open money comes out in full.
    function test_hunt8_first_money_before_open_and_at_zero_balance() public {
        bytes32 salt = keccak256("first-money");
        address predicted = factory.vaultOf(owner, salt);
        usdc.mint(predicted, 777e6);
        vm.prank(owner);
        AgentVault v = AgentVault(factory.open(salt, _policy()));
        assertEq(address(v), predicted, "predicted address");
        assertEq(v.dayUsedUsd6(), 0, "use at open");
        assertEq(v.headroomUsd6(), 10_000e6, "headroom at open");
        vm.prank(owner);
        v.withdraw(address(usdc), owner, type(uint256).max);
        assertEq(usdc.balanceOf(owner), 777e6, "pre-open money out");
        assertEq(v.headroomUsd6(), 10_000e6, "zero balance changes headroom");
        usdc.mint(address(v), 5e6);
        assertEq(v.headroomUsd6(), 10_000e6, "a deposit lowered headroom");
    }

    /// Item 12: nothing resets the stored use. A policy change by the owner (same cap, a raised cap, a new agent)
    /// keeps what was used in the window; the brand Safe has no function on the vault; init cannot run again.
    function test_hunt12_no_path_resets_the_day_cap_ring() public {
        vm.prank(agent);
        vault.swap(address(adapter), address(usdc), address(nvda), 4_000e6, "");
        assertEq(vault.dayUsedUsd6(), 4_000e6, "used");
        Policy memory p = _policy();
        vm.prank(owner);
        vault.setPolicy(p);
        assertEq(vault.dayUsedUsd6(), 4_000e6, "same policy reset the ring");
        p.dayCapUsd6 = 20_000e6;
        p.agent = address(0xA6E8);
        vm.prank(owner);
        vault.setPolicy(p);
        assertEq(vault.dayUsedUsd6(), 4_000e6, "raised cap or new agent reset the ring");
        assertEq(vault.headroomUsd6(), 16_000e6, "headroom under the raised cap");
        vm.prank(owner);
        vault.revoke();
        assertEq(vault.dayUsedUsd6(), 4_000e6, "revoke reset the ring");
        vm.prank(safe);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setPolicy(p);
        vm.expectRevert(AgentVault.AlreadyInit.selector);
        vault.init(attacker, registry, p);
    }
}
