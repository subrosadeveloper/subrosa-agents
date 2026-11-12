// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface ApplyVm {
    function envString(string calldata name) external view returns (string memory);
    function readFile(string calldata path) external view returns (string memory);
    function parseJsonAddressArray(string calldata json, string calldata key) external pure returns (address[] memory);
    function parseJsonBytesArray(string calldata json, string calldata key) external pure returns (bytes[] memory);
    function startBroadcast() external;
    function stopBroadcast() external;
}

/// @title  Apply
/// @notice Sends the permissionless applyAsset/applyAdapter/applyVenue calls that scripts/deploy/apply-listings.sh
///         selected after reading each eta on chain. One forge run = one keystore password prompt for the batch.
///         Input: SUBROSA_CALLS = {"targets":[address...],"datas":[bytes...]} under contracts/cache/deploy.
///         Only selectors starting with "apply" are allowed through (checked here as well as in bash).
contract Apply {
    ApplyVm internal constant vm = ApplyVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    bytes4 internal constant APPLY_ASSET = bytes4(keccak256("applyAsset(address)"));
    bytes4 internal constant APPLY_ADAPTER = bytes4(keccak256("applyAdapter(address)"));
    bytes4 internal constant APPLY_VENUE = bytes4(keccak256("applyVenue(address)"));

    function run() external {
        string memory j = vm.readFile(vm.envString("SUBROSA_CALLS"));
        address[] memory targets = vm.parseJsonAddressArray(j, ".targets");
        bytes[] memory datas = vm.parseJsonBytesArray(j, ".datas");
        require(targets.length == datas.length, "calls: length mismatch");
        vm.startBroadcast();
        for (uint256 i; i < targets.length; i++) {
            bytes4 sel = bytes4(datas[i]);
            require(sel == APPLY_ASSET || sel == APPLY_ADAPTER || sel == APPLY_VENUE, "calls: not an apply* call");
            (bool ok,) = targets[i].call(datas[i]);
            require(ok, "apply call reverted");
        }
        vm.stopBroadcast();
    }
}
