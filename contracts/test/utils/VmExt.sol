// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Extra Foundry cheatcodes used by the fork and invariant suites. Same address as `Vm` in TestBase;
///         kept separate so the kit's TestBase stays byte-for-byte as delivered.
interface VmExt {
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function createSelectFork(string calldata urlOrAlias) external returns (uint256);
    function skip(bool skipTest) external;
    function store(address target, bytes32 slot, bytes32 value) external;
    function warp(uint256 newTimestamp) external;
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function addr(uint256 privateKey) external pure returns (address);
    function sign(uint256 privateKey, bytes32 digest) external pure returns (uint8 v, bytes32 r, bytes32 s);
    function expectRevert(bytes4 revertData) external;
    function rpc(string calldata method, string calldata params) external returns (bytes memory);
    function label(address account, string calldata newLabel) external;
    function load(address target, bytes32 slot) external view returns (bytes32);
    function chainId(uint256 newChainId) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData) external;
}

VmExt constant vmx = VmExt(address(uint160(uint256(keccak256("hevm cheat code")))));
