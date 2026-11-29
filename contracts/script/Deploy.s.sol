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
import {AgentVault} from "../src/AgentVault.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {MockPriceSource} from "../src/mocks/MockPriceSource.sol";
import {ArmGuard} from "./ArmGuard.sol";

/// @notice Cheatcodes this script uses (same address and signatures as forge-std's Vm; forge-std is not vendored).
interface DeployVm {
    function envString(string calldata name) external view returns (string memory);
    function readFile(string calldata path) external view returns (string memory);
    function writeFile(string calldata path, string calldata data) external;
    function keyExistsJson(string calldata json, string calldata key) external view returns (bool);
    function parseJsonAddress(string calldata json, string calldata key) external pure returns (address);
    function parseJsonUint(string calldata json, string calldata key) external pure returns (uint256);
    function parseJsonAddressArray(string calldata json, string calldata key) external pure returns (address[] memory);
    function parseJsonBool(string calldata json, string calldata key) external pure returns (bool);
    function parseJsonString(string calldata json, string calldata key) external pure returns (string memory);
    function parseJsonBytesArray(string calldata json, string calldata key) external pure returns (bytes[] memory);
    function toString(address value) external pure returns (string memory);
    function toString(uint256 value) external pure returns (string memory);
    function toString(bytes32 value) external pure returns (string memory);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @notice The two Safe 1.4.1 calls the burn escrow stage uses (ProxyFactory 1.4.1 and the Safe itself).
interface ISafeProxyFactoryLike {
    function proxyCreationCode() external pure returns (bytes memory);
    function createProxyWithNonce(address singleton, bytes memory initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

interface ISafeLike {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
    function isOwner(address owner) external view returns (bool);
}

/// @title  Deploy
/// @notice Deploys every Subrosa contract that is not already live at its recorded address, in the order
///         registry -> factory -> ReceiptBoard -> SubscriptionRouter -> adapters. There are no venue gateways in W1
///         (D48: the user funds their HyperCore account directly); no price source is deployed (D45: no oracle on
///         Elysium yet, so only fixed-USD USDC is listed). Owner roles go straight
///         to the Safe in the constructors: the deployer key never owns anything, at any point.
///         A stage is skipped only when the recorded address has code, its codehash equals the recorded one, AND the
///         recorded init-code digest equals keccak256(creation code of the current build ++ constructor arguments
///         from the current config) (EVM-1). A source fix, a compiler-setting change or a config change therefore
///         redeploys the stage; so does a changed dependency, since its address is a constructor argument. Driven by app/scripts/deploy/deploy.sh, which passes
///         SUBROSA_CONFIG, SUBROSA_PREV, SUBROSA_OUT and SUBROSA_COMMIT (all paths under contracts/cache/deploy).
///         The config names its chain (.chainId) and the run stops when that is not block.chainid.
///         `blocks` holds block.number as the script saw it; on an Arbitrum-style chain that is the L1 number, so
///         deploy.sh replaces it with the block of each creation receipt after a broadcast.
///         Output: SUBROSA_OUT (the deployments file) and SUBROSA_OUT.stages (one "skip|deploy|n/a <Name>" line each).
///         The bash wrapper moves SUBROSA_OUT into deployments/ only after a successful broadcast.
contract Deploy is ArmGuard {
    DeployVm internal constant vm = DeployVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    string internal cfg;
    string internal prev;
    string internal addrs;
    string internal blocks;
    string internal hashes;
    string internal inits;
    string internal stages;
    bool internal first = true;
    bool internal lastFresh;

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

    function _prevInit(string memory name) internal view returns (string memory h) {
        string memory k = string.concat(".initcode.", name);
        if (vm.keyExistsJson(prev, k)) h = vm.parseJsonString(prev, k);
    }

    function _bare(bytes32 v) internal pure returns (string memory) {
        bytes memory full = bytes(vm.toString(v));
        bytes memory out = new bytes(64);
        for (uint256 i; i < 64; i++) {
            out[i] = full[i + 2];
        }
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

    /// @return a the live address when the stage can be skipped, else zero. `init` is the init code this build and
    ///         config would deploy now; a recorded stage built from other code or other arguments is not skipped.
    function _live(string memory name, bytes memory init) internal view returns (address a) {
        address p = _prevAddr(name);
        string memory h = _prevHash(name);
        if (p == address(0) || p.code.length == 0) return address(0);
        if (keccak256(bytes(_bare(p.codehash))) != keccak256(bytes(h))) return address(0);
        if (keccak256(bytes(_prevInit(name))) != keccak256(bytes(_bare(keccak256(init))))) return address(0);
        a = p;
    }

    function _create(bytes memory init) internal returns (address a) {
        assembly ("memory-safe") {
            a := create(0, add(init, 0x20), mload(init))
        }
        require(a != address(0), "create failed");
    }

    function _record(string memory name, address a, uint256 blk, bytes32 initHash) internal {
        string memory sep = first ? "" : ",";
        first = false;
        addrs = string.concat(addrs, sep, '"', name, '":"', vm.toString(a), '"');
        blocks = string.concat(blocks, sep, '"', name, '":', vm.toString(blk));
        hashes = string.concat(hashes, sep, '"', name, '":"', _bare(a.codehash), '"');
        inits = string.concat(inits, sep, '"', name, '":"', _bare(initHash), '"');
    }

    function _skip(string memory name, address a, bytes memory init) internal {
        stages = string.concat(stages, "skip ", name, " ", vm.toString(a), "\n");
        _record(name, a, _prevBlock(name), keccak256(init));
    }

    function _did(string memory name, address a, bytes memory init) internal {
        stages = string.concat(stages, "deploy ", name, " ", vm.toString(a), "\n");
        _record(name, a, block.number, keccak256(init));
    }

    /// @dev deploy `init` unless the stage is live with exactly this init code; returns the address either way.
    ///      Sets `lastFresh` to whether it deployed.
    function _stage(string memory name, bytes memory init) internal returns (address a) {
        a = _live(name, init);
        lastFresh = a == address(0);
        if (lastFresh) _did(name, a = _create(init), init);
        else _skip(name, a, init);
    }

    function _na(string memory name, string memory why) internal {
        stages = string.concat(stages, "n/a ", name, " (", why, ")\n");
    }

    function run() external {
        _requireArmed();
        cfg = vm.readFile(vm.envString("SUBROSA_CONFIG"));
        prev = vm.readFile(vm.envString("SUBROSA_PREV"));
        string memory outPath = vm.envString("SUBROSA_OUT");

        // the config file names its chain: a run against another chain stops before anything is sent
        require(vm.keyExistsJson(cfg, ".chainId"), "config: chainId missing");
        require(vm.parseJsonUint(cfg, ".chainId") == block.chainid, "config: chainId is not this chain");

        address safe = _cfgAddr("safe");
        require(safe != address(0), "config: safe missing");
        uint64 delay = uint64(vm.parseJsonUint(cfg, ".registryDelaySecs"));
        bool mocks = vm.keyExistsJson(cfg, ".mocks") && vm.parseJsonBool(cfg, ".mocks");
        bool testnetUsdc = vm.keyExistsJson(cfg, ".testnetUsdc") && vm.parseJsonBool(cfg, ".testnetUsdc");
        require(!testnetUsdc || block.chainid == 99801, "testnetUsdc only on 99801");
        address usdc = _cfgAddr("usdc");

        vm.startBroadcast();

        // 0. local chain only: stand-in USDC, one priced token and its price source, so both listing forms can be
        //    rehearsed on plain anvil
        if (mocks) {
            require(block.chainid == 31337, "mocks only on 31337");
            address m = _stage("MockUSDC", type(MockUSDC).creationCode);
            if (usdc == address(0)) usdc = m;
            _stage("MockWHYPE", abi.encodePacked(type(MockERC20).creationCode, abi.encode("Wrapped HYPE", "WHYPE", 18)));
            address src = _stage(
                "MockWHYPESource",
                abi.encodePacked(type(MockPriceSource).creationCode, abi.encode("WHYPE / USD", 1 days))
            );
            if (lastFresh) MockPriceSource(src).pushNow(25e8);
        }
        // 0b. Elysium testnet only: USDC has no code there (docs/research/elysium-facts.md), so a stand-in MockUSDC
        //     (6 decimals, symbol USDC, permit) is deployed when the config asks for it and names no usdc
        if (testnetUsdc && usdc == address(0)) usdc = _stage("MockUSDC", type(MockUSDC).creationCode);
        require(usdc != address(0), "config: usdc missing");

        // 1. registry, owned by the Safe from the constructor
        address reg =
            _stage("AgentRegistry", abi.encodePacked(type(AgentRegistry).creationCode, abi.encode(safe, delay)));
        require(AgentRegistry(reg).owner() == safe, "registry owner is not the Safe");

        // 2. factory (+ its vault implementation), bound to the registry (a new registry = a new factory: the
        //    registry address is a constructor argument, so the init-code digest changes)
        address fac =
            _stage("AgentVaultFactory", abi.encodePacked(type(AgentVaultFactory).creationCode, abi.encode(reg)));
        // the implementation is created by the factory's constructor, so it follows the factory stage
        address impl = AgentVaultFactory(fac).implementation();
        if (lastFresh) _did("AgentVaultImplementation", impl, type(AgentVault).creationCode);
        else _skip("AgentVaultImplementation", impl, type(AgentVault).creationCode);
        require(address(AgentVaultFactory(fac).registry()) == reg, "factory points at another registry");

        // 3. ReceiptBoard: ownerless; each book's admin is whoever opens it (the Safe, through the queue batch)
        _stage("ReceiptBoard", type(ReceiptBoard).creationCode);

        // 3b. the burn escrow Safe (D74): the router's burn payee is a Safe 1.4.1 L2 with the owner Safe's signers and
        //     threshold, saltNonce burnEscrowSaltNonce; created here when it has no code yet, refused unless its address,
        //     threshold and signers are exactly the config's
        _burnEscrow(_cfgAddr("payees.burn"));

        // 4. SubscriptionRouter, owned by the Safe from the constructor
        address router = _stage(
            "SubscriptionRouter",
            abi.encodePacked(
                type(SubscriptionRouter).creationCode,
                abi.encode(
                    safe,
                    usdc,
                    _cfgAddr("payees.ops"),
                    _cfgAddr("payees.treasury"),
                    _cfgAddr("payees.perks"),
                    _cfgAddr("payees.burn")
                )
            )
        );
        require(SubscriptionRouter(router).owner() == safe, "router owner is not the Safe");

        // 5. adapters (ownerless, stateless)
        _adapter("UniswapV4Adapter", "poolManager");
        _adapter("UniswapV3Adapter", "swapRouter02");
        _adapter("ZeroExAdapter", "allowanceHolder");
        _adapter("LifiAdapter", "lifiDiamond");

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
            '},"initcode":{',
            inits,
            '},"commit":"',
            vm.envString("SUBROSA_COMMIT"),
            '"}'
        );
        vm.writeFile(outPath, out);
        vm.writeFile(string.concat(outPath, ".stages"), stages);
    }

    /// @dev D74. The 5% burn share is held in an escrow Safe until the project token and a pool exist. The escrow's address is
    ///      CREATE2 from the ProxyFactory over (setup initializer, saltNonce), so it does not depend on who sends the
    ///      creation and equals the address safe-signer-1's own createProxyWithNonce call gives.
    function _burnEscrow(address burn) internal {
        if (!vm.keyExistsJson(cfg, ".burnEscrowSaltNonce")) {
            require(
                block.chainid != 99901, "config: burnEscrowSaltNonce missing (D74: the burn payee is the escrow Safe)"
            );
            _na("BurnEscrowSafe", "not configured");
            return;
        }
        address want = _cfgAddr("burnEscrow");
        require(want != address(0), "config: burnEscrow missing");
        require(burn == want, "config: payees.burn is not burnEscrow (D74)");
        ISafeProxyFactoryLike pf = ISafeProxyFactoryLike(_cfgAddr("safeProxyFactory"));
        if (address(pf).code.length == 0) {
            // plain anvil has no Safe contracts; deploy.sh refuses a missing ProxyFactory off a local chain
            _na("BurnEscrowSafe", "no Safe ProxyFactory on this chain");
            return;
        }
        address singleton = _cfgAddr("safeSingletonL2");
        require(singleton.code.length != 0, "config: safeSingletonL2 has no code");
        address[] memory owners = vm.parseJsonAddressArray(cfg, ".safeOwners");
        uint256 thr = vm.parseJsonUint(cfg, ".safeThreshold");
        require(
            thr >= 2 && owners.length >= thr, "config: burn escrow needs safeThreshold >= 2 and that many safeOwners"
        );
        bytes memory init = abi.encodeWithSignature(
            "setup(address[],uint256,address,bytes,address,address,uint256,address)",
            owners,
            thr,
            address(0),
            bytes(""),
            _cfgAddr("safeFallbackHandler"),
            address(0),
            uint256(0),
            address(0)
        );
        uint256 saltNonce = vm.parseJsonUint(cfg, ".burnEscrowSaltNonce");
        bytes32 salt = keccak256(abi.encodePacked(keccak256(init), saltNonce));
        bytes32 codeHash = keccak256(abi.encodePacked(pf.proxyCreationCode(), uint256(uint160(singleton))));
        address cf = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(pf), salt, codeHash)))));
        require(cf == want, "burn escrow: burnEscrow is not the Safe these owners, threshold and saltNonce give");
        if (want.code.length == 0) {
            require(
                pf.createProxyWithNonce(singleton, init, saltNonce) == want, "burn escrow: created at another address"
            );
            stages = string.concat(stages, "escrow-create BurnEscrowSafe ", vm.toString(want), "\n");
        } else {
            stages = string.concat(stages, "escrow-live BurnEscrowSafe ", vm.toString(want), "\n");
        }
        require(ISafeLike(want).getThreshold() == thr, "burn escrow: threshold differs from config");
        require(ISafeLike(want).getOwners().length == owners.length, "burn escrow: signer count differs from config");
        for (uint256 i = 0; i < owners.length; i++) {
            require(ISafeLike(want).isOwner(owners[i]), "burn escrow: a config signer is not an owner");
        }
    }

    function _adapter(string memory name, string memory dep) internal {
        address target = _cfgAddr(dep);
        if (target == address(0)) return _na(name, string.concat("config.", dep, " not set"));
        bytes32 k = keccak256(bytes(name));
        bytes memory init;
        if (k == keccak256("UniswapV4Adapter")) init = type(UniswapV4Adapter).creationCode;
        else if (k == keccak256("UniswapV3Adapter")) init = type(UniswapV3Adapter).creationCode;
        else if (k == keccak256("ZeroExAdapter")) init = type(ZeroExAdapter).creationCode;
        if (init.length != 0) init = abi.encodePacked(init, abi.encode(target));
        else init = abi.encodePacked(type(LifiAdapter).creationCode, abi.encode(target, _selectors()));
        _stage(name, init);
    }

    function _selectors() internal view returns (bytes4[] memory s) {
        bytes[] memory raw = vm.parseJsonBytesArray(cfg, ".lifiSelectors");
        s = new bytes4[](raw.length);
        for (uint256 i; i < raw.length; i++) {
            require(raw[i].length == 4, "config: lifiSelectors entry is not 4 bytes");
            s[i] = bytes4(raw[i]);
        }
    }
}
