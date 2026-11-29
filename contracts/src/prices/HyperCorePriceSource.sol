// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPriceSource} from "../interfaces/IPriceSource.sol";

/// @title  HyperCorePriceSource
/// @notice The registry oracle's two paths in one source (B:66, B:88-92, T:31-33): a token with a reference
///         HyperCore orderbook is priced from the HyperCore market-data precompile (BBO mid, refused when the spread
///         is wider than the book's spread guard); any other token falls back to a Pyth source. Selection is fixed
///         per token at construction: a token is on exactly one path, and a precompile read that fails reverts (it
///         never silently drops to Pyth). Nothing can be changed afterwards: there is no owner. Moving a token to
///         the precompile path (HYPE "once the upgrade is live", B:270) means deploying a new source and pointing
///         the registry at it, which waits out the registry's public timelock like any other new price.
/// @dev    Not listed anywhere yet: on 2026-11-29 the precompile is not live on Elysium 99901 (no code, empty return
///         at 0x...080e) and Pyth has no contract there. The precompile call follows the HyperEVM BBO precompile
///         (abi.encode(uint32 index) -> (uint64 bid, uint64 ask)); its address is a constructor input.
contract HyperCorePriceSource is IPriceSource {
    struct Book {
        bool set; //            token is on the precompile path
        uint32 index; //        HyperCore asset index of the token's reference orderbook
        uint8 pxDecimals; //    the precompile's price decimals for this book (USD quote)
        uint16 maxSpreadBps; // spread guard: (ask - bid) / mid, in basis points
    }

    address public immutable bboPrecompile;
    IPriceSource public immutable pythFallback; // zero: no fallback path wired
    mapping(address token => Book) internal _books;

    error BadConfig();
    error UnknownToken();
    error BadRead();
    error BadPrice();
    error WideSpread();

    constructor(address bboPrecompile_, IPriceSource pythFallback_, address[] memory tokens, Book[] memory books) {
        if (tokens.length != books.length) revert BadConfig();
        if (tokens.length != 0 && bboPrecompile_ == address(0)) revert BadConfig();
        if (tokens.length == 0 && address(pythFallback_) == address(0)) revert BadConfig();
        bboPrecompile = bboPrecompile_;
        pythFallback = pythFallback_;
        for (uint256 i; i < tokens.length; ++i) {
            Book memory b = books[i];
            if (tokens[i] == address(0) || !b.set || b.pxDecimals > 18) revert BadConfig();
            if (b.maxSpreadBps == 0 || b.maxSpreadBps > 10_000) revert BadConfig();
            if (_books[tokens[i]].set) revert BadConfig(); // one book per token
            _books[tokens[i]] = b;
        }
    }

    function bookOf(address token) external view returns (Book memory) {
        return _books[token];
    }

    /// @notice True when `token` is priced from its HyperCore orderbook, false when it goes to the Pyth fallback.
    function usesPrecompile(address token) external view returns (bool) {
        return _books[token].set;
    }

    function priceUsd18(address token) external view returns (uint256) {
        Book memory b = _books[token];
        if (!b.set) {
            if (address(pythFallback) == address(0)) revert UnknownToken();
            return pythFallback.priceUsd18(token); // Pyth refuses <= 0, future and older than maxStale itself
        }
        (bool ok, bytes memory ret) = bboPrecompile.staticcall(abi.encode(b.index));
        if (!ok || ret.length != 64) revert BadRead();
        (uint64 bid, uint64 ask) = abi.decode(ret, (uint64, uint64));
        if (bid == 0 || ask < bid) revert BadPrice();
        uint256 mid2 = uint256(bid) + uint256(ask); // 2 x mid
        if ((uint256(ask) - bid) * 20_000 > mid2 * b.maxSpreadBps) revert WideSpread();
        return (mid2 * 10 ** (18 - uint256(b.pxDecimals))) / 2;
    }
}
