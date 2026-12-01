// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {TestBase} from "../utils/TestBase.sol";
import {vmx} from "../utils/VmExt.sol";
import {AgentRegistry} from "../../src/AgentRegistry.sol";
import {AgentVault} from "../../src/AgentVault.sol";
import {AgentVaultFactory} from "../../src/AgentVaultFactory.sol";
import {SubscriptionRouter} from "../../src/SubscriptionRouter.sol";
import {Policy, Asset} from "../../src/libraries/AgentTypes.sol";
import {IERC20} from "../../src/interfaces/IERC20.sol";
import {UniswapV3Adapter} from "../../src/adapters/UniswapV3Adapter.sol";
import {ISwapRouter02} from "../../src/adapters/interfaces/ISwapRouter02.sol";
import {MockPriceSource} from "../../src/mocks/MockPriceSource.sol";

interface IPermitToken {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address) external view returns (uint256);
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)
        external;
}

/// @notice The whole W1 vault path against Elysium mainnet state (bridged USDC, 6 decimals): a vault funded at its
///         predicted address and opened by the owner's signature through a relayer, deposit, owner withdraw, HyperCore
///         bind by signature, relayed full exit, and a subscription paid with the token's own permit.
///         Skips when ELYSIUM_RPC_URL is unset. Run on an anvil fork:
///         anvil --fork-url https://rpc.elysium.kinetiq.xyz --port 48145, then ELYSIUM_RPC_URL=http://127.0.0.1:48145.
contract ElysiumForkTest is TestBase {
    address internal constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65; // elysium-facts.md 3.1
    address internal safe = address(0x5AFE);
    address internal agent = address(0xA6E7);
    address internal relayer = address(0x7E1A);
    uint256 internal ownerPk = 0x0B0E;
    address internal owner;
    bool internal forked;

    AgentRegistry internal registry;
    AgentVaultFactory internal factory;

    function setUp() public {
        string memory url = vmx.envOr("ELYSIUM_RPC_URL", string(""));
        if (bytes(url).length == 0) return;
        vmx.createSelectFork(url);
        forked = true;
        owner = vm.addr(ownerPk);
        registry = new AgentRegistry(safe, 1 days);
        vm.prank(safe);
        registry.queueAsset(USDC, Asset(true, true, 6, address(0)));
        vm.warp(block.timestamp + 1 days);
        registry.applyAsset(USDC);
        factory = new AgentVaultFactory(registry);
    }

    function _skip() internal returns (bool) {
        if (!forked) vmx.skip(true);
        return !forked;
    }

    /// Writes `amount` into `who`'s USDC balance by finding the balance slot (OpenZeppelin layouts differ by version).
    function _give(address who, uint256 amount) internal {
        for (uint256 i; i < 200; i++) {
            bytes32 slot = keccak256(abi.encode(who, i));
            bytes32 old = vmx.load(USDC, slot);
            vmx.store(USDC, slot, bytes32(amount));
            if (IERC20(USDC).balanceOf(who) == amount) return;
            vmx.store(USDC, slot, old);
        }
        fail("USDC balance slot not found");
    }

    function _sig(bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0x0B0E, digest);
        return abi.encodePacked(r, s, v);
    }

    function test_fork_usdc_is_the_bridged_token() public {
        if (_skip()) return;
        assertEq(block.chainid, 99901, "Elysium mainnet");
        assertTrue(USDC.code.length > 0, "USDC has code");
        IPermitToken t = IPermitToken(USDC);
        assertEq(uint256(t.decimals()), 6, "6 decimals");
        assertEq(keccak256(bytes(t.symbol())), keccak256("USDC"), "symbol");
        bytes32 dom = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("USDC"),
                keccak256("1"),
                uint256(99901),
                USDC
            )
        );
        assertEq(uint256(t.DOMAIN_SEPARATOR()), uint256(dom), "permit domain USDC / 1 / 99901");
        assertEq(registry.valueUsd6(USDC, 123e6), 123e6, "listed at a fixed 1 USD");
    }

    function _open(bytes32 salt, Policy memory p) internal returns (address v) {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(factory.OPEN_TYPEHASH(), owner, salt, factory.policyHash(p), factory.nonces(owner), deadline)
        );
        vm.prank(relayer);
        v = factory.openBySig(owner, salt, p, deadline, _sig(factory.digest(sh)));
    }

    function _bindBySig(address v, address hl, address keeper) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(abi.encode(factory.BIND_TYPEHASH(), v, hl, keeper, factory.nonces(owner), deadline));
        vm.prank(relayer);
        factory.bindHyperCoreAccountBySig(v, hl, keeper, deadline, _sig(factory.digest(sh)));
    }

    function _exitBySig(address v, address to) internal {
        uint256 deadline = block.timestamp + 1 hours;
        uint256 all = type(uint256).max;
        bytes32 sh =
            keccak256(abi.encode(factory.WITHDRAW_TYPEHASH(), v, USDC, to, all, factory.nonces(owner), deadline));
        vm.prank(relayer);
        factory.withdrawBySig(v, USDC, to, all, deadline, _sig(factory.digest(sh)));
    }

    function test_fork_vault_lifecycle() public {
        if (_skip()) return;
        bytes32 salt = keccak256("fork-strategy");
        Policy memory p = Policy(agent, uint64(block.timestamp + 30 days), 1_000e6, 500e6, 100);
        address predicted = factory.vaultOf(owner, salt);

        // deposit before the vault exists (counterfactual funding), then a gasless open by the owner's signature
        _give(predicted, 2_000e6);
        address v = _open(salt, p);
        assertEq(v, predicted, "opened at the predicted address");
        assertEq(owner.balance, 0, "the owner never needed gas");
        AgentVault vault = AgentVault(v);
        assertEq(IERC20(USDC).balanceOf(v), 2_000e6, "deposit kept");

        // owner withdraw
        vm.prank(owner);
        vault.withdraw(USDC, owner, 300e6);
        assertEq(IERC20(USDC).balanceOf(owner), 300e6, "owner withdrew");

        // HyperCore bind by signature
        _bindBySig(v, address(0x41C0), address(0x4EE9));
        (address a, address r) = vault.hyperCoreBinding();
        assertEq(a, address(0x41C0), "bound account");
        assertEq(r, address(0x4EE9), "bound registrar");
        assertEq(IERC20(USDC).balanceOf(v), 1_700e6, "bind moved nothing");

        // relayed full exit
        _exitBySig(v, address(0xE717));
        assertEq(IERC20(USDC).balanceOf(v), 0, "vault empty");
        assertEq(IERC20(USDC).balanceOf(address(0xE717)), 1_700e6, "everything reached the owner's address");
    }

    function _permit(address payer, address spender, uint256 value) internal {
        IPermitToken t = IPermitToken(USDC);
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 sh = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                payer,
                spender,
                value,
                t.nonces(payer),
                deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(ownerPk, keccak256(abi.encodePacked("\x19\x01", t.DOMAIN_SEPARATOR(), sh)));
        t.permit(payer, spender, value, deadline, v, r, s);
    }

    function test_fork_subscription_with_permit() public {
        if (_skip()) return;
        address ops = address(0x0905);
        address treasury = address(0x7EA5);
        address perks = address(0x9E85);
        address burnTo = address(0xB024);
        SubscriptionRouter router = new SubscriptionRouter(safe, IERC20(USDC), ops, treasury, perks, burnTo);
        vm.prank(safe);
        router.queuePlan(1, SubscriptionRouter.Plan(19e6, 30 days, true));
        vm.warp(block.timestamp + router.DELAY());
        router.applyPlan(1);

        address payer = owner;
        _give(payer, 100e6);
        _permit(payer, address(router), 57e6); // anyone may submit the permit
        vm.prank(payer);
        router.pay(keccak256("fork-account"), 1, 3, 57e6);
        assertEq(IERC20(USDC).balanceOf(payer), 43e6, "payer charged 3 periods");
        assertEq(IERC20(USDC).balanceOf(treasury), 5_700_000, "treasury 10%");
        assertEq(IERC20(USDC).balanceOf(ops), 57e6 - 11_400_000, "ops rest");
        assertEq(IERC20(USDC).balanceOf(address(router)), 0, "router empty");
    }

    event log_named_uint(string key, uint256 val);
    event log_named_int(string key, int256 val);

    // ── claim 3: the first Elysium spot token (D79), measured on live pool state ──
    address internal constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81; // chain-facts.md, router.WETH()
    address internal constant SWAP_ROUTER02 = 0x2d01411773c8C24805306E89A41F7855C3c4Fe65; // elysium-facts.md 6.2
    address internal constant POOL_500 = 0xDa1D723b149736fD1D33373D5596612070c9eFBc; // WHYPE/USDC 0.05%

    /// One agent swap USDC -> WHYPE through the v3 adapter on the user's own vault, priced by a stand-in source set
    /// to the pool's own price (Elysium has no on-chain oracle yet, D45): the gas the agent key pays per swap.
    function test_fork_spot_swap_whype_gas() public {
        if (_skip()) return;
        (uint160 sqrtP,,,,,,) = IUniV3Pool(POOL_500).slot0();
        uint256 s = uint256(sqrtP);
        int256 px8 = int256(1e20 / ((s * s) >> 192)); // token0 USDC, token1 WHYPE: USD per HYPE, 8 decimals
        MockPriceSource src = new MockPriceSource("WHYPE / USD", 1 hours);
        src.pushNow(px8);
        UniswapV3Adapter ad = new UniswapV3Adapter(ISwapRouter02(SWAP_ROUTER02));
        vm.startPrank(safe);
        registry.queueAsset(WHYPE, Asset(true, false, 18, address(src)));
        registry.queueAdapter(address(ad));
        vm.stopPrank();
        vm.warp(block.timestamp + 1 days);
        src.pushNow(px8);
        registry.applyAsset(WHYPE);
        registry.applyAdapter(address(ad));

        Policy memory p = Policy(agent, uint64(block.timestamp + 30 days), 100e6, 10e6, 2000);
        address v = factory.vaultOf(owner, keccak256("fork-spot"));
        _give(v, 50e6);
        v = _open(keccak256("fork-spot"), p);
        vm.prank(agent);
        uint256 g = gasleft();
        uint256 got = AgentVault(v).swap(address(ad), USDC, WHYPE, 1e6, abi.encode(uint256(500)));
        uint256 used = g - gasleft();
        emit log_named_uint("spot swap gas (execution, 1 USDC -> WHYPE, fee 500)", used);
        emit log_named_int("pool price USD per HYPE (8 dp)", px8);
        assertGt(got, 0, "bought WHYPE");
        assertEq(IERC20(WHYPE).balanceOf(v), got, "WHYPE stays in the vault");
        assertTrue(used < 400_000, "one swap fits a small gas budget");
        // the exit stays the owner's, ungated: withdraw the bought WHYPE at once
        vm.prank(owner);
        AgentVault(v).withdraw(WHYPE, owner, got);
        assertEq(IERC20(WHYPE).balanceOf(owner), got, "owner withdrew the spot token");
    }
}

interface IUniV3Pool {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
}
