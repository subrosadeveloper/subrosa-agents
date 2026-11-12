// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {AgentRegistry} from "../src/AgentRegistry.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {ReceiptBoard} from "../src/ReceiptBoard.sol";
import {SubscriptionRouter} from "../src/SubscriptionRouter.sol";
import {UniswapV4Adapter} from "../src/adapters/UniswapV4Adapter.sol";
import {UniswapV3Adapter} from "../src/adapters/UniswapV3Adapter.sol";
import {ZeroExAdapter} from "../src/adapters/ZeroExAdapter.sol";
import {LifiAdapter} from "../src/adapters/LifiAdapter.sol";
import {LighterGateway} from "../src/gateways/LighterGateway.sol";
import {ArcusGateway} from "../src/gateways/ArcusGateway.sol";
import {IPoolManager} from "../src/adapters/interfaces/IUniswapV4.sol";
import {ISwapRouter02} from "../src/adapters/interfaces/ISwapRouter02.sol";
import {ILighter, IArcusBridgeVault} from "../src/adapters/interfaces/IVenues.sol";
import {IERC20} from "../src/interfaces/IERC20.sol";
import {MockUSDG} from "../src/mocks/MockUSDG.sol";
import {MockStock} from "../src/mocks/MockStock.sol";
import {MockAggregator} from "../src/mocks/MockAggregator.sol";

/// @notice Cheatcodes this script uses (same address and signatures as forge-std's Vm; forge-std is not vendored).
interface DeployVm {
    function envString(string calldata name) external view returns (string memory);
    function readFile(string calldata path) external view returns (string memory);
    function writeFile(string calldata path, string calldata data) external;
    function keyExistsJson(string calldata json, string calldata key) external view returns (bool);
    function parseJsonAddress(string calldata json, string calldata key) external pure returns (address);
    function parseJsonUint(string calldata json, string calldata key) external pure returns (uint256);
    function parseJsonBool(string calldata json, string calldata key) external pure returns (bool);
    function parseJsonString(string calldata json, string calldata key) external pure returns (string memory);
    function parseJsonBytesArray(string calldata json, string calldata key) external pure returns (bytes[] memory);
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @title  Deploy
/// @notice Deploys every Subrosa contract that is not already live at its recorded address, in the order
///         registry -> factory -> ReceiptBoard -> SubscriptionRouter -> adapters -> gateways. Owner roles go straight
///         to the Safe in the constructors: the deployer key never owns anything, at any point.
///         A stage is skipped when the recorded address has code AND its codehash equals the recorded one; a stage
///         whose dependency was (re)deployed is deployed again. Driven by scripts/deploy/deploy.sh, which passes
///         SUBROSA_CONFIG, SUBROSA_PREV, SUBROSA_OUT and SUBROSA_COMMIT (all paths under contracts/cache/deploy).
///         Output: SUBROSA_OUT (the deployments file) and SUBROSA_OUT.stages (one "skip|deploy|n/a <Name>" line each).
///         The bash wrapper moves SUBROSA_OUT into deployments/ only after a successful broadcast.
contract Deploy {
    DeployVm internal constant vm = DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    string internal cfg;
    string internal prev;
    string internal addrs;
    string internal blocks;
    string internal hashes;
    string internal stages;
    bool internal first = true;

    // previous deployment lookups
    function _prevAddr(string memory name) internal view returns (address a) {
        string memory k = string.concat(".addresses.", name);
        if (vm.keyExistsJson(prev, k)) a = vm.parseJsonAddress(prev, k);
    }

    /// @dev codehash is stored as 64 hex chars WITHOUT 0x: the public-guard pre-commit hook treats any 0x + 64 hex
    ///      as a possible private key, and a deployments file is committed.
    function _prevHash(string memory name) internal view returns (string memory h) {
        string memory k = string.concat(".codehash.", name);
        if (vm.keyExistsJson(prev, k)) h = vm.parseJsonString(prev, k);
    }

    function _bare(bytes32 v) internal pure returns (string memory) {
        bytes memory full = bytes(vm.toString(v));
        bytes memory out = new bytes(64);
        for (uint256 i; i < 64; i++) out[i] = full[i + 2];
        return string(out);
    }

    function _prevBlock(string memory name) internal view returns (uint256 b) {
        string memory k = string.concat(".blocks.", name);
        if (vm.keyExistsJson(prev, k)) b = vm.parseJsonUint(prev, k);
    }

    function _cfgAddr(string memory key) internal view returns (address a) {
        string memory k = string.concat(".", key);
        if (vm.keyExistsJson(cfg, k)) a = vm.parseJsonAddress(cfg, k);
    }

    /// @return a the live address when the stage can be skipped, else zero.
    function _live(string memory name) internal view returns (address a) {
        address p = _prevAddr(name);
        string memory h = _prevHash(name);
        if (p != address(0) && p.code.length > 0 && keccak256(bytes(_bare(p.codehash))) == keccak256(bytes(h))) a = p;
    }

    function _record(string memory name, address a, uint256 blk) internal {
        string memory sep = first ? "" : ",";
        first = false;
        addrs = string.concat(addrs, sep, '"', name, '":"', vm.toString(a), '"');
        blocks = string.concat(blocks, sep, '"', name, '":', vm.toString(blk));
        hashes = string.concat(hashes, sep, '"', name, '":"', _bare(a.codehash), '"');
    }

    function _skip(string memory name, address a) internal {
        stages = string.concat(stages, "skip ", name, " ", vm.toString(a), "\n");
        _record(name, a, _prevBlock(name));
    }

    function _did(string memory name, address a) internal {
        stages = string.concat(stages, "deploy ", name, " ", vm.toString(a), "\n");
        _record(name, a, block.number);
    }

    function _na(string memory name, string memory why) internal {
        stages = string.concat(stages, "n/a ", name, " (", why, ")\n");
    }

    function run() external {
        cfg = vm.readFile(vm.envString("SUBROSA_CONFIG"));
        prev = vm.readFile(vm.envString("SUBROSA_PREV"));
        string memory outPath = vm.envString("SUBROSA_OUT");

        address safe = _cfgAddr("safe");
        require(safe != address(0), "config: safe missing");
        uint64 delay = uint64(vm.parseJsonUint(cfg, ".registryDelaySecs"));
        bool mocks = vm.keyExistsJson(cfg, ".mocks") && vm.parseJsonBool(cfg, ".mocks");
        address usdg = _cfgAddr("usdg");

        vm.startBroadcast();

        // 0. local chain only: stand-in USDG, one Stock Token and its feed, so listings can be rehearsed on plain anvil
        if (mocks) {
            require(block.chainid == 31337, "mocks only on 31337");
            address m = _live("MockUSDG");
            if (m == address(0)) _did("MockUSDG", m = address(new MockUSDG()));
            else _skip("MockUSDG", m);
            if (usdg == address(0)) usdg = m;
            address s = _live("MockTSLA");
            if (s == address(0)) {
                MockStock st = new MockStock("TSLA");
                st.setMultiplier(1e18);
                _did("MockTSLA", s = address(st));
            } else {
                _skip("MockTSLA", s);
            }
            address f = _live("MockTSLAFeed");
            if (f == address(0)) _did("MockTSLAFeed", address(new MockAggregator("RHTSLA / USD")));
            else _skip("MockTSLAFeed", f);
        }
        require(usdg != address(0), "config: usdg missing");

        // 1. registry, owned by the Safe from the constructor
        address reg = _live("AgentRegistry");
        bool regNew = reg == address(0);
        if (regNew) _did("AgentRegistry", reg = address(new AgentRegistry(safe, delay)));
        else _skip("AgentRegistry", reg);
        require(AgentRegistry(reg).owner() == safe, "registry owner is not the Safe");

        // 2. factory (+ its vault implementation), bound to the registry
        address fac = regNew ? address(0) : _live("AgentVaultFactory");
        if (fac == address(0)) {
            _did("AgentVaultFactory", fac = address(new AgentVaultFactory(AgentRegistry(reg))));
            _did("AgentVaultImplementation", AgentVaultFactory(fac).implementation());
        } else {
            _skip("AgentVaultFactory", fac);
            _skip("AgentVaultImplementation", AgentVaultFactory(fac).implementation());
        }
        require(address(AgentVaultFactory(fac).registry()) == reg, "factory points at another registry");

        // 3. ReceiptBoard: ownerless; each book's admin is whoever opens it (the Safe, through the queue batch)
        address rb = _live("ReceiptBoard");
        if (rb == address(0)) _did("ReceiptBoard", address(new ReceiptBoard()));
        else _skip("ReceiptBoard", rb);

        // 4. SubscriptionRouter, owned by the Safe from the constructor
        address router = _live("SubscriptionRouter");
        if (router == address(0)) {
            address ops = _cfgAddr("payees.ops");
            address tre = _cfgAddr("payees.treasury");
            address per = _cfgAddr("payees.perks");
            address bur = _cfgAddr("payees.burn");
            router = address(new SubscriptionRouter(safe, IERC20(usdg), ops, tre, per, bur));
            _did("SubscriptionRouter", router);
        } else {
            _skip("SubscriptionRouter", router);
        }
        require(SubscriptionRouter(router).owner() == safe, "router owner is not the Safe");

        // 5. adapters (ownerless, stateless)
        _adapter("UniswapV4Adapter", "poolManager");
        _adapter("UniswapV3Adapter", "swapRouter02");
        _adapter("ZeroExAdapter", "allowanceHolder");
        _adapter("LifiAdapter", "lifiDiamond");

        // 6. venue gateways (ownerless). ArcusGateway is deployed but never queued (D29).
        _gateway("LighterGateway", "lighter", usdg);
        _gateway("ArcusGateway", "arcusBridgeVault", usdg);

        vm.stopBroadcast();

        string memory out = string.concat(
            '{"chainId":',
            vm.toString(block.chainid),
            ',"addresses":{',
            addrs,
            '},"blocks":{',
            blocks,
            '},"codehash":{',
            hashes,
            '},"commit":"',
            vm.envString("SUBROSA_COMMIT"),
            '"}'
        );
        vm.writeFile(outPath, out);
        vm.writeFile(string.concat(outPath, ".stages"), stages);
    }

    function _adapter(string memory name, string memory dep) internal {
        address target = _cfgAddr(dep);
        if (target == address(0)) return _na(name, string.concat("config.", dep, " not set"));
        address a = _live(name);
        if (a != address(0)) return _skip(name, a);
        bytes32 k = keccak256(bytes(name));
        if (k == keccak256("UniswapV4Adapter")) a = address(new UniswapV4Adapter(IPoolManager(target)));
        else if (k == keccak256("UniswapV3Adapter")) a = address(new UniswapV3Adapter(ISwapRouter02(target)));
        else if (k == keccak256("ZeroExAdapter")) a = address(new ZeroExAdapter(target));
        else a = address(new LifiAdapter(target, _selectors()));
        _did(name, a);
    }

    function _selectors() internal view returns (bytes4[] memory s) {
        bytes[] memory raw = vm.parseJsonBytesArray(cfg, ".lifiSelectors");
        s = new bytes4[](raw.length);
        for (uint256 i; i < raw.length; i++) {
            require(raw[i].length == 4, "config: lifiSelectors entry is not 4 bytes");
            s[i] = bytes4(raw[i]);
        }
    }

    function _gateway(string memory name, string memory dep, address usdg) internal {
        address target = _cfgAddr(dep);
        if (target == address(0)) return _na(name, string.concat("config.", dep, " not set"));
        address a = _live(name);
        if (a != address(0)) return _skip(name, a);
        if (keccak256(bytes(name)) == keccak256("LighterGateway")) a = address(new LighterGateway(ILighter(target), usdg));
        else a = address(new ArcusGateway(IArcusBridgeVault(target), usdg));
        _did(name, a);
    }
}
