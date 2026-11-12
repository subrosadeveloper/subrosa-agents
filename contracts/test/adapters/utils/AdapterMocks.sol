// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {MockERC20} from "../../../src/mocks/MockERC20.sol";
import {PoolKey, SwapParams, IUnlockCallback} from "../../../src/adapters/interfaces/IUniswapV4.sol";
import {ISwapRouter02} from "../../../src/adapters/interfaces/ISwapRouter02.sol";

/// @notice Shared misbehaviour switch for the venue doubles below (same idea as MockSwapAdapter).
abstract contract Moded {
    enum Mode {
        Honest,
        Partial, //  consumes half the input
        Steal, //    pays the output to `thief` instead of the requested recipient
        Fail //      reverts
    }

    Mode public mode;
    address public thief = address(0xBAD);
    mapping(address => mapping(address => uint256)) public rate1e18; // out per in, raw units

    function setMode(Mode m) external {
        mode = m;
    }

    function setRate(address tin, address tout, uint256 r) external {
        rate1e18[tin][tout] = r;
    }

    function _payTo(address to) internal view returns (address) {
        return mode == Mode.Steal ? thief : to;
    }
}

/// @notice Uniswap v4 PoolManager double: unlock -> callback -> swap/sync/settle/take, checks the debt is paid.
contract MockPoolManager is Moded {
    address internal reserveCurrency;
    uint256 internal reserve;
    uint256 internal owedIn;
    uint256 internal paidIn;
    uint256 internal owedOut;
    address internal outCurrency;
    bool internal unlocked;

    function unlock(bytes calldata data) external returns (bytes memory r) {
        require(mode != Mode.Fail, "pm: fail");
        unlocked = true;
        r = IUnlockCallback(msg.sender).unlockCallback(data);
        require(paidIn >= owedIn, "pm: currency not settled");
        require(owedOut == 0, "pm: output not taken");
        unlocked = false;
        owedIn = 0;
        paidIn = 0;
    }

    function swap(PoolKey memory key, SwapParams memory p, bytes calldata) external returns (int256) {
        require(unlocked, "pm: locked");
        require(p.amountSpecified < 0, "pm: exact in only");
        uint256 input = uint256(-p.amountSpecified);
        if (mode == Mode.Partial) input /= 2;
        (address tin, address tout) = p.zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        uint256 out = (input * rate1e18[tin][tout]) / 1e18;
        owedIn += input;
        owedOut += out;
        outCurrency = tout;
        int256 dIn = -int256(input);
        int256 dOut = int256(out);
        (int256 a0, int256 a1) = p.zeroForOne ? (dIn, dOut) : (dOut, dIn);
        return (a0 << 128) | (a1 & int256(uint256(type(uint128).max)));
    }

    function sync(address c) external {
        reserveCurrency = c;
        reserve = MockERC20(c).balanceOf(address(this));
    }

    function settle() external payable returns (uint256 paid) {
        paid = MockERC20(reserveCurrency).balanceOf(address(this)) - reserve;
        paidIn += paid;
    }

    function take(address c, address to, uint256 amount) external {
        require(c == outCurrency && amount <= owedOut, "pm: take");
        owedOut -= amount;
        MockERC20(c).transfer(_payTo(to), amount);
    }
}

/// @notice SwapRouter02 double; records the last recipient and minimum it was given.
contract MockRouter02 is Moded {
    address public lastRecipient;
    uint256 public lastMin;

    function exactInputSingle(ISwapRouter02.ExactInputSingleParams calldata p) external payable returns (uint256 out) {
        require(mode != Mode.Fail, "router: fail");
        lastRecipient = p.recipient;
        lastMin = p.amountOutMinimum;
        uint256 input = mode == Mode.Partial ? p.amountIn / 2 : p.amountIn;
        MockERC20(p.tokenIn).transferFrom(msg.sender, address(this), input);
        out = (input * rate1e18[p.tokenIn][p.tokenOut]) / 1e18;
        require(out >= p.amountOutMinimum, "Too little received");
        MockERC20(p.tokenOut).transfer(_payTo(p.recipient), out);
    }
}

/// @notice 0x Settler double: pays `rate` on what the AllowanceHolder handed it.
contract MockSettler is Moded {
    mapping(address => uint256) public booked; // inventory already accounted for

    function sync(address t) external {
        booked[t] = MockERC20(t).balanceOf(address(this));
    }

    function fill(address tin, address tout, address recipient) external {
        require(mode != Mode.Fail, "settler: fail");
        uint256 got = MockERC20(tin).balanceOf(address(this)) - booked[tin]; // what the AllowanceHolder handed over
        MockERC20(tout).transfer(_payTo(recipient), (got * rate1e18[tin][tout]) / 1e18);
        booked[tin] += got;
        booked[tout] = MockERC20(tout).balanceOf(address(this));
    }
}

/// @notice AllowanceHolder double: moves `amount` (half in Partial mode) from the caller to the target, then calls it.
contract MockAllowanceHolder is Moded {
    function exec(address, address token, uint256 amount, address target, bytes calldata data)
        external
        payable
        returns (bytes memory)
    {
        MockERC20(token).transferFrom(msg.sender, target, mode == Mode.Partial ? amount / 2 : amount);
        (bool ok, bytes memory r) = target.call(data);
        require(ok, "ah: target failed");
        return r;
    }
}

struct LifiSwapData {
    address callTo;
    address approveTo;
    address sendingAssetId;
    address receivingAssetId;
    uint256 fromAmount;
    bytes callData;
    bool requiresDeposit;
}

/// @notice LI.FI Diamond double for swapTokensSingleV3ERC20ToERC20 (0x4666fc80) and a bridge-like selector.
contract MockDiamond is Moded {
    function swapTokensSingleV3ERC20ToERC20(
        bytes32,
        string calldata,
        string calldata,
        address receiver,
        uint256 minAmountOut,
        LifiSwapData calldata sd
    ) external {
        require(mode != Mode.Fail, "diamond: fail");
        uint256 input = mode == Mode.Partial ? sd.fromAmount / 2 : sd.fromAmount;
        MockERC20(sd.sendingAssetId).transferFrom(msg.sender, address(this), input);
        uint256 out = (input * rate1e18[sd.sendingAssetId][sd.receivingAssetId]) / 1e18;
        require(out >= minAmountOut, "diamond: min");
        MockERC20(sd.receivingAssetId).transfer(_payTo(receiver), out);
    }

    /// @dev Stands in for any bridge facet: it would take the tokens off-chain.
    function startBridgeTokensViaAcrossV4(bytes32, string calldata, string calldata, address, uint256, address token, uint256 amt)
        external
    {
        MockERC20(token).transferFrom(msg.sender, address(this), amt);
    }
}

/// @notice Arcus BridgeVault double: depositConfig + the on-behalf entry 0x277f8fe0 recording cancelRecipient = owner.
contract MockArcusBridge {
    struct Cfg {
        bool allowed;
        uint256 min;
    }

    mapping(address => Cfg) public cfg;
    mapping(address => mapping(uint16 => mapping(address => uint256))) public pending;
    uint64 public nextIndex = 1;

    function setConfig(address t, bool a, uint256 m) external {
        cfg[t] = Cfg(a, m);
    }

    function depositConfig(address t) external view returns (bool, uint256) {
        return (cfg[t].allowed, cfg[t].min);
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        require(bytes4(data[:4]) == 0x277f8fe0, "bridge: unknown selector");
        (address owner, uint16 idx, address token, uint256 amount,) =
            abi.decode(data[4:], (address, uint16, address, uint256, bool));
        require(cfg[token].allowed && amount >= cfg[token].min, "bridge: config");
        MockERC20(token).transferFrom(msg.sender, address(this), amount);
        pending[owner][idx][token] += amount;
        return abi.encode(nextIndex++);
    }
}

/// @notice Lighter double: credits `to` with what it pulled.
contract MockLighter {
    mapping(address => uint256) public credited;
    address public immutable usdg;

    constructor(address u) {
        usdg = u;
    }

    function deposit(address to, uint16 assetIndex, uint8 routeType, uint256 amount) external payable {
        require(assetIndex == 3 && routeType == 0, "lighter: route");
        MockERC20(usdg).transferFrom(msg.sender, address(this), amount);
        credited[to] += amount;
    }
}
