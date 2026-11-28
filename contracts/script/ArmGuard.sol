// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice The two cheatcodes the guard reads (same address and signatures as forge-std's Vm; forge-std is not
///         vendored). isContext takes forge-std's ForgeContext enum, which is a uint8 on the wire.
interface ArmGuardVm {
    function envOr(string calldata name, string calldata defaultValue) external view returns (string memory);
    function isContext(uint8 context) external view returns (bool);
}

/// @title  ArmGuard
/// @notice The forge scripts' own copy of app/scripts/deploy/lib.sh arm_or_dry for Elysium mainnet: a broadcast (or a
///         resumed broadcast) to chain 99901 stops before anything is sent unless SUBROSA_ARM=99901 is set, the same
///         variable the bash wrappers require. A dry run (no --broadcast) is never stopped, so the wrappers can still
///         simulate unarmed. Running `forge script --broadcast` by hand therefore cannot skip the arm.
abstract contract ArmGuard {
    ArmGuardVm private constant GUARD_VM = ArmGuardVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 internal constant ELYSIUM_MAINNET = 99901;
    uint8 private constant SCRIPT_BROADCAST = 6; // ForgeContext.ScriptBroadcast
    uint8 private constant SCRIPT_RESUME = 7; // ForgeContext.ScriptResume

    function _requireArmed() internal view {
        if (block.chainid != ELYSIUM_MAINNET) return;
        if (!GUARD_VM.isContext(SCRIPT_BROADCAST) && !GUARD_VM.isContext(SCRIPT_RESUME)) return;
        require(
            keccak256(bytes(GUARD_VM.envOr("SUBROSA_ARM", string("")))) == keccak256("99901"),
            "unarmed: broadcast to 99901 needs SUBROSA_ARM=99901 (app/scripts/deploy/deploy.sh): nothing sent"
        );
    }
}
