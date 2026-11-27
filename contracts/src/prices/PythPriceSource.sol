// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPriceSource} from "../interfaces/IPriceSource.sol";
import {IPyth} from "../interfaces/IPyth.sol";

/// @title  PythPriceSource
/// @notice Prices a fixed set of tokens from a Pyth contract. Everything is set at construction and nothing can be
///         changed afterwards: there is no owner. Adding a token means deploying a new source and pointing the
///         registry at it, which waits out the registry's public timelock like any other new price.
///         A price is refused when it is not positive, older than the token's `maxStale`, dated in the future, too
///         uncertain (confidence wider than `maxConfBps` of the price) or has an exponent outside -18..0.
/// @dev    Not listed anywhere yet (D45): Elysium has no Pyth contract today. Built now so a listing later is a
///         deploy plus a timelocked registry change, not new code.
contract PythPriceSource is IPriceSource {
    struct Feed {
        bytes32 id; //         Pyth price id (USD quote)
        uint32 maxStale; //    seconds
        uint16 maxConfBps; //  widest confidence interval accepted, in basis points of the price
    }

    IPyth public immutable pyth;
    mapping(address token => Feed) internal _feeds;

    error BadConfig();
    error UnknownToken();
    error BadPrice();
    error Stale();
    error Uncertain();
    error BadExpo();

    constructor(IPyth pyth_, address[] memory tokens, Feed[] memory feeds) {
        if (address(pyth_) == address(0) || tokens.length != feeds.length || tokens.length == 0) revert BadConfig();
        pyth = pyth_;
        for (uint256 i; i < tokens.length; ++i) {
            Feed memory f = feeds[i];
            if (tokens[i] == address(0) || f.id == bytes32(0) || f.maxStale == 0) revert BadConfig();
            if (f.maxConfBps == 0 || f.maxConfBps > 10_000) revert BadConfig();
            if (_feeds[tokens[i]].id != bytes32(0)) revert BadConfig(); // one feed per token
            _feeds[tokens[i]] = f;
        }
    }

    function feedOf(address token) external view returns (Feed memory) {
        return _feeds[token];
    }

    // slither-disable-next-line pyth-unchecked-confidence (conf is checked below against maxConfBps)
    function priceUsd18(address token) external view returns (uint256) {
        Feed memory f = _feeds[token];
        if (f.id == bytes32(0)) revert UnknownToken();
        IPyth.Price memory p = pyth.getPriceUnsafe(f.id);
        if (p.price <= 0) revert BadPrice();
        if (p.publishTime > block.timestamp || block.timestamp - p.publishTime > f.maxStale) revert Stale();
        if (p.expo > 0 || p.expo < -18) revert BadExpo();
        uint256 px = uint256(uint64(p.price));
        if (uint256(p.conf) * 10_000 > px * f.maxConfBps) revert Uncertain();
        return px * 10 ** uint256(int256(18 + p.expo));
    }
}
