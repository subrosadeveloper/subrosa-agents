// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Test double for the HyperCore BBO precompile: abi.encode(uint32 index) -> (uint64 bid, uint64 ask).
contract MockBboPrecompile {
    mapping(uint32 => uint64[2]) public quote;

    function set(uint32 index, uint64 bid, uint64 ask) external {
        quote[index] = [bid, ask];
    }

    fallback(bytes calldata input) external returns (bytes memory) {
        uint32 index = abi.decode(input, (uint32));
        return abi.encode(quote[index][0], quote[index][1]);
    }
}
