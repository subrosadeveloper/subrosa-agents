// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Foundry cheatcodes the adapter and gateway suites need beyond TestBase/VmExt (same cheatcode address).
interface AdapterVm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    struct DirEntry {
        string errorMessage;
        string path;
        uint64 depth;
        bool isDir;
        bool isSymlink;
    }

    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function createSelectFork(string calldata urlOrAlias) external returns (uint256);
    function createSelectFork(string calldata urlOrAlias, uint256 blockNumber) external returns (uint256);
    function skip(bool skipTest, string calldata reason) external;
    function skip(bool skipTest) external;
    function store(address target, bytes32 slot, bytes32 value) external;
    function load(address target, bytes32 slot) external view returns (bytes32);
    function etch(address target, bytes calldata code) external;
    function record() external;
    function accesses(address target) external returns (bytes32[] memory reads, bytes32[] memory writes);
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
    function readFile(string calldata path) external view returns (string memory);
    function readDir(string calldata path) external view returns (DirEntry[] memory);
    function exists(string calldata path) external view returns (bool);
    function parseJsonKeys(string calldata json, string calldata key) external pure returns (string[] memory);
    function parseJsonUint(string calldata json, string calldata key) external pure returns (uint256);
    function parseJsonAddress(string calldata json, string calldata key) external pure returns (address);
    function parseJsonBytes(string calldata json, string calldata key) external pure returns (bytes memory);
    function rpc(string calldata method, string calldata params) external returns (bytes memory);
    function toString(uint256 v) external pure returns (string memory);
    function projectRoot() external view returns (string memory);
    function warp(uint256 t) external;
    function prank(address s) external;
    function startPrank(address s) external;
    function stopPrank() external;
    function expectRevert(bytes4 sel) external;
    function expectRevert() external;
    function addr(uint256 pk) external pure returns (address);
    function label(address a, string calldata l) external;
    function toString(address a) external pure returns (string memory);
}

AdapterVm constant avm = AdapterVm(address(uint160(uint256(keccak256("hevm cheat code")))));

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
    function decimals() external view returns (uint8);
}

/// @notice Sets an ERC-20 balance on a fork by finding the storage slot `balanceOf` reads (works for proxies and
///         ERC-7201 namespaced layouts alike).
library ForkDeal {
    function deal(address token, address who, uint256 amount) internal {
        avm.record();
        IERC20Min(token).balanceOf(who);
        (bytes32[] memory reads,) = avm.accesses(token);
        for (uint256 i = reads.length; i > 0; i--) {
            bytes32 slot = reads[i - 1];
            bytes32 prev = avm.load(token, slot);
            avm.store(token, slot, bytes32(amount));
            if (IERC20Min(token).balanceOf(who) == amount) return;
            avm.store(token, slot, prev);
        }
        revert("ForkDeal: balance slot not found");
    }
}
