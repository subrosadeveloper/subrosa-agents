// Hyperliquid listings the policy allow-list and the venue map are built from. GENERATED from the live info API
// (POST api.hyperliquid.xyz/info and api.hyperliquid-testnet.xyz/info: {type:"meta"}, {type:"meta",dex:"xyz"},
// {type:"perpDexs"}), fetched 2026-11-29 21:08 UTC. Only live (not delisted) markets are kept. Core perp asset id =
// its universe index; a HIP-3 asset id = 100000 + dexIndex * 10000 + its index in that dex (Hyperliquid asset ids).
export type HlNetwork = "mainnet" | "testnet";
export interface Hip3Dex { dex: string; dexIndex: number; deployer: string; coins: Record<string, number> }
export const FETCHED_AT = "2026-11-29T21:08:52Z";
/** Core perp universe sizes on the fetch date: total entries and live ones. */
export const CORE_COUNTS: Record<HlNetwork, { total: number; live: number }> = { mainnet: { total: 235, live: 179 }, testnet: { total: 213, live: 159 } };
/** Live core perps: coin name -> asset id. */
export const CORE_ASSETS: Record<HlNetwork, Record<string, number>> = {
  mainnet: {
    "BTC": 0, "ETH": 1, "ATOM": 2, "DYDX": 4, "SOL": 5, "AVAX": 6, "BNB": 7, "APE": 8, "OP": 9, "LTC": 10,
    "ARB": 11, "DOGE": 12, "INJ": 13, "SUI": 14, "kPEPE": 15, "CRV": 16, "LDO": 17, "LINK": 18, "STX": 19, "CFX": 21,
    "GMX": 23, "SNX": 24, "XRP": 25, "BCH": 26, "APT": 27, "AAVE": 28, "COMP": 29, "WLD": 31, "YGG": 36, "TRX": 37,
    "kSHIB": 38, "UNI": 39, "SEI": 40, "RUNE": 41, "ZRO": 46, "DOT": 48, "BANANA": 49, "TRB": 50, "BIGTIME": 59, "KAS": 60,
    "BLUR": 62, "TIA": 63, "BSV": 64, "ADA": 65, "MINA": 67, "POLYX": 68, "GAS": 69, "PENDLE": 70, "FET": 72, "NEAR": 74,
    "MEME": 75, "ORDI": 76, "NEO": 78, "ZEN": 79, "FIL": 80, "PYTH": 81, "SUSHI": 82, "IMX": 84, "kBONK": 85, "GMT": 86,
    "SUPER": 87, "JUP": 90, "kLUNC": 91, "RSR": 92, "GALA": 93, "JTO": 94, "ACE": 96, "WIF": 98, "CAKE": 99, "PEOPLE": 100,
    "ENS": 101, "ETC": 102, "XAI": 103, "MANTA": 104, "UMA": 105, "ONDO": 106, "ALT": 107, "ZETA": 108, "DYM": 109, "W": 111,
    "STRK": 113, "TAO": 116, "AR": 117, "kFLOKI": 119, "BOME": 120, "ETHFI": 121, "ENA": 122, "MNT": 123, "TNSR": 124, "SAGA": 125,
    "MERL": 126, "HBAR": 127, "POPCAT": 128, "EIGEN": 130, "REZ": 131, "NOT": 132, "TURBO": 133, "BRETT": 134, "IO": 135, "ZK": 136,
    "RENDER": 140, "POL": 142, "CELO": 144, "HMSTR": 145, "kNEIRO": 148, "GOAT": 149, "MOODENG": 150, "GRASS": 151, "PURR": 152, "PNUT": 153,
    "XLM": 154, "SAND": 156, "IOTA": 157, "ALGO": 158, "HYPE": 159, "ME": 160, "MOVE": 161, "VIRTUAL": 162, "PENGU": 163, "USUAL": 164,
    "FARTCOIN": 165, "AIXBT": 167, "BIO": 169, "GRIFFAIN": 170, "SPX": 171, "S": 172, "MORPHO": 173, "TRUMP": 174, "MELANIA": 175, "ANIME": 176,
    "VVV": 178, "BERA": 180, "LAYER": 182, "KAITO": 185, "NIL": 186, "PAXG": 187, "BABY": 189, "WCT": 190, "HYPER": 191, "ZORA": 192,
    "INIT": 193, "NXPC": 196, "SOPH": 197, "RESOLV": 198, "SYRUP": 199, "PUMP": 200, "PROVE": 201, "XPL": 203, "WLFI": 204, "LINEA": 205,
    "SKY": 206, "ASTER": 207, "AVNT": 208, "STBL": 209, "0G": 210, "HEMI": 211, "APEX": 212, "2Z": 213, "ZEC": 214, "MON": 215,
    "MET": 216, "MEGA": 217, "CC": 218, "ICP": 219, "AERO": 220, "STABLE": 221, "FOGO": 222, "LIT": 223, "XMR": 224, "AXS": 225,
    "DASH": 226, "SKR": 227, "AZTEC": 228, "CHIP": 229, "GRAM": 230, "CASHCAT": 231, "PONS": 232, "USELESS": 233, "XTEN": 234,
  },
  testnet: {
    "SOL": 0, "APT": 1, "ATOM": 2, "BTC": 3, "ETH": 4, "BNB": 6, "AVAX": 7, "GMT": 8, "DYDX": 9, "APE": 10,
    "OP": 11, "kPEPE": 12, "ARB": 13, "WLD": 15, "COMP": 18, "AAVE": 21, "SNX": 22, "LDO": 24, "SUI": 25, "INJ": 26,
    "STX": 27, "kSHIB": 29, "ZRO": 32, "BANANA": 34, "TRB": 36, "BIGTIME": 38, "KAS": 40, "BLUR": 41, "TIA": 42, "BSV": 43,
    "ADA": 45, "MINA": 46, "POLYX": 47, "GAS": 48, "PENDLE": 50, "FET": 52, "NEAR": 54, "MEME": 55, "ORDI": 56, "NEO": 58,
    "ZEN": 59, "FIL": 60, "PYTH": 61, "RUNE": 62, "SUSHI": 63, "IMX": 66, "kBONK": 67, "SUPER": 69, "JUP": 71, "GALA": 73,
    "RSR": 74, "kLUNC": 75, "JTO": 76, "ACE": 77, "WIF": 78, "CAKE": 79, "PEOPLE": 80, "ENS": 81, "ETC": 82, "XAI": 83,
    "MANTA": 84, "UMA": 85, "ONDO": 87, "ALT": 88, "ZETA": 89, "DYM": 90, "W": 92, "TAO": 95, "AR": 97, "SAGA": 99,
    "MERL": 100, "HBAR": 101, "POPCAT": 102, "EIGEN": 104, "REZ": 105, "NOT": 106, "TURBO": 107, "IO": 108, "BRETT": 109, "ZK": 110,
    "RENDER": 114, "POL": 116, "CELO": 118, "HMSTR": 119, "kNEIRO": 122, "GOAT": 123, "MOODENG": 124, "PURR": 125, "GRASS": 126, "PNUT": 127,
    "XLM": 128, "SAND": 130, "ALGO": 131, "ICP": 132, "IOTA": 133, "HYPE": 135, "ME": 136, "MOVE": 137, "VIRTUAL": 138, "PENGU": 139,
    "USUAL": 140, "FARTCOIN": 141, "AIXBT": 142, "BIO": 145, "SPX": 146, "GRIFFAIN": 147, "S": 148, "MORPHO": 149, "TRUMP": 150, "ANIME": 151,
    "MELANIA": 152, "VVV": 154, "BERA": 157, "LAYER": 159, "KAITO": 162, "NIL": 164, "PAXG": 165, "BABY": 167, "WCT": 168, "HYPER": 169,
    "ZORA": 170, "INIT": 171, "DOGE": 173, "NXPC": 175, "SOPH": 176, "RESOLV": 177, "SYRUP": 178, "PUMP": 179, "PROVE": 180, "XPL": 182,
    "WLFI": 183, "LINEA": 184, "SKY": 185, "ASTER": 186, "AVNT": 187, "STBL": 188, "0G": 189, "HEMI": 190, "APEX": 191, "2Z": 192,
    "MON": 194, "MET": 195, "MEGA": 196, "CC": 197, "AERO": 198, "STABLE": 199, "FOGO": 200, "LIT": 201, "XMR": 202, "AXS": 203,
    "DASH": 204, "SKR": 205, "AZTEC": 206, "CHIP": 207, "GRAM": 208, "CASHCAT": 209, "PONS": 210, "USELESS": 211, "XTEN": 212,
  },
};
/** HIP-3 dexes the venues trade: dex index and deployer from perpDexs, live coins from meta. */
export const HIP3_DEXES: Record<HlNetwork, Record<string, Hip3Dex>> = {
  mainnet: {
    // 150 entries, 125 live
    xyz: { dex: "xyz", dexIndex: 1, deployer: "0x88806a71d74ad0a510b350545c9ae490912f0888", coins: { "xyz:XYZ100": 0, "xyz:TSLA": 1, "xyz:NVDA": 2, "xyz:GOLD": 3, "xyz:HOOD": 4, "xyz:INTC": 5, "xyz:PLTR": 6, "xyz:COIN": 7, "xyz:META": 8, "xyz:AAPL": 9, "xyz:MSFT": 10, "xyz:ORCL": 11, "xyz:GOOGL": 12, "xyz:AMZN": 13, "xyz:AMD": 14, "xyz:MU": 15, "xyz:SNDK": 16, "xyz:MSTR": 17, "xyz:CRCL": 18, "xyz:NFLX": 19, "xyz:COST": 20, "xyz:LLY": 21, "xyz:SKHX": 22, "xyz:TSM": 23, "xyz:JPY": 24, "xyz:EUR": 25, "xyz:SILVER": 26, "xyz:RIVN": 27, "xyz:BABA": 28, "xyz:CL": 29, "xyz:COPPER": 30, "xyz:NATGAS": 31, "xyz:SMSN": 34, "xyz:PLATINUM": 35, "xyz:USAR": 36, "xyz:CRWV": 37, "xyz:URNM": 38, "xyz:PALLADIUM": 39, "xyz:GME": 41, "xyz:KR200": 42, "xyz:SOFTBANK": 43, "xyz:JP225": 44, "xyz:HYUNDAI": 45, "xyz:KIOXIA": 46, "xyz:EWY": 47, "xyz:EWJ": 48, "xyz:BRENTOIL": 49, "xyz:HIMS": 51, "xyz:SP500": 52, "xyz:DKNG": 53, "xyz:LITE": 54, "xyz:XLE": 56, "xyz:BX": 59, "xyz:PURRDAT": 60, "xyz:MRVL": 61, "xyz:RKLB": 62, "xyz:BIRD": 63, "xyz:DRAM": 65, "xyz:CBRS": 66, "xyz:EWZ": 67, "xyz:ZM": 69, "xyz:EBAY": 70, "xyz:NIFTY": 72, "xyz:ARM": 73, "xyz:EWT": 74, "xyz:GBP": 75, "xyz:SPCX": 76, "xyz:ASML": 78, "xyz:MINIMAX": 79, "xyz:BB": 80, "xyz:QNT": 81, "xyz:DELL": 82, "xyz:IBM": 83, "xyz:AVGO": 84, "xyz:NOW": 85, "xyz:NBIS": 86, "xyz:WDC": 87, "xyz:NOK": 88, "xyz:SMH": 89, "xyz:BE": 90, "xyz:ZHIPU": 91, "xyz:QCOM": 92, "xyz:STRC": 93, "xyz:BOT": 94, "xyz:AMAT": 95, "xyz:GIGADEV": 97, "xyz:SHAZ": 98, "xyz:SKHY": 99, "xyz:KSTR": 100, "xyz:CXMT": 101, "xyz:GEV": 102, "xyz:KORU": 103, "xyz:UNITREE": 104, "xyz:LYTE": 105, "xyz:NCLD": 106, "xyz:SOXL": 107, "xyz:MAGS": 108, "xyz:IREN": 109, "xyz:NET": 110, "xyz:CRWD": 111, "xyz:RDDT": 112, "xyz:AAOI": 113, "xyz:MRNA": 114, "xyz:XBI": 115, "xyz:SHEIN": 116, "xyz:BMNR": 118, "xyz:SNXX": 119, "xyz:CVX": 120, "xyz:TLT": 121, "xyz:HO": 122, "xyz:OURA": 123, "xyz:LRCX": 124, "xyz:UMC": 125, "xyz:CAMBRICON": 126, "xyz:TWST": 127, "xyz:GLW": 128, "xyz:RELIANCE": 133, "xyz:JIO": 134, "xyz:TTWO": 136, "xyz:MUU": 137, "xyz:ANT": 138, "xyz:ICE": 140, "xyz:PANW": 143, "xyz:SOXS": 147, "xyz:TQQQ": 148 } },
    // Markets by Kinetiq: lists no policy market on the fetch date (coins left empty on purpose)
    mkts: { dex: "mkts", dexIndex: 9, deployer: "0x71f0019cc7fa79e4f42587fb7b9a817d8d2429ec", coins: {} },
  },
  testnet: {
    // 70 entries, 37 live
    xyz: { dex: "xyz", dexIndex: 65, deployer: "0x7770132f86dd4002d018edd7d348f4a0e4340777", coins: { "xyz:XYZ100": 0, "xyz:TSLA": 1, "xyz:NVDA": 2, "xyz:GOLD": 3, "xyz:HOOD": 4, "xyz:INTC": 5, "xyz:PLTR": 6, "xyz:COIN": 7, "xyz:META": 8, "xyz:AAPL": 9, "xyz:MSFT": 10, "xyz:ORCL": 11, "xyz:GOOGL": 12, "xyz:AMZN": 13, "xyz:AMD": 14, "xyz:MU": 15, "xyz:SNDK": 16, "xyz:MSTR": 17, "xyz:CRCL": 18, "xyz:NFLX": 19, "xyz:COST": 20, "xyz:LLY": 21, "xyz:SKHX": 22, "xyz:TSM": 23, "xyz:JPY": 24, "xyz:EUR": 25, "xyz:SILVER": 26, "xyz:RIVN": 27, "xyz:BABA": 28, "xyz:CL": 29, "xyz:COPPER": 30, "xyz:NATGAS": 31, "xyz:SMSN": 34, "xyz:PLATINUM": 35, "xyz:USAR": 36, "xyz:CRWV": 37, "xyz:VIX": 50 } },
  },
};
