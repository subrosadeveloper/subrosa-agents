import { useState } from "react";
import { siApple, siNvidia, siTesla, siGoogle, siMeta, siAmd } from "simple-icons";
import { Icon } from "../components/Icon";
import { Link } from "react-router-dom";
import type { AppState } from "../types";
import { useAccount, useCandles, useQuotes, useSparks, type Point, type Range } from "../markets-live";

const price = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const RANGES: Range[] = ["Live · seconds", "1 hour", "1 day", "1 week", "1 month", "1 year"];

type Market = { symbol: string; name: string };
const MARKETS: Market[] = [
  { symbol: "AAPL",  name: "Apple" },
  { symbol: "NVDA",  name: "NVIDIA" },
  { symbol: "TSLA",  name: "Tesla" },
  { symbol: "SP500", name: "S&P 500" },
  { symbol: "GOOGL", name: "Alphabet" },
  { symbol: "META",  name: "Meta" },
  { symbol: "AMD",   name: "AMD" },
];
const SYMBOLS = MARKETS.map((m) => m.symbol);
const NO_QUOTE = "No quote";

const companyIcons: Record<string, { path: string } | undefined> = {
  AAPL: siApple, NVDA: siNvidia, TSLA: siTesla, GOOGL: siGoogle, META: siMeta, AMD: siAmd,
};

function CompanyLogo({ symbol, large = false }: { symbol: string; large?: boolean }) {
  const icon = companyIcons[symbol];
  return (
    <span className={`asset-logo ${large ? "large" : ""}`}>
      {icon ? (
        <svg viewBox="0 0 24 24" aria-label={`${symbol} logo`} role="img">
          <path d={icon.path} fill="currentColor" />
        </svg>
      ) : (
        <span className="index-mark">S&amp;P</span>
      )}
    </span>
  );
}

function Spark({ points, negative = false }: { points: number[]; negative?: boolean }) {
  if (points.length < 2) return <svg aria-hidden="true" />;
  const w = 74, h = 32;
  const max = Math.max(...points), min = Math.min(...points);
  const range = max - min || 1;
  const step = w / (points.length - 1);
  const d = points.map((p, i) => `${i === 0 ? "M" : "L"} ${(i * step).toFixed(1)} ${(h - ((p - min) / range) * h).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={d} fill="none" stroke={negative ? "#f08176" : "#7ec9a4"} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function PortfolioChart({ symbol, range, points }: { symbol: string; range: Range; points: Point[] }) {
  const data = points.map((p) => p.price);
  const w = 760, h = 300, pad = 8;
  const max = data.length ? Math.max(...data) : 0, min = data.length ? Math.min(...data) : 0;
  const rangeY = max - min || 1;
  const stepX = (w - pad * 2) / Math.max(1, data.length - 1);
  const pricePath = data
    .map((p, i) => `${i === 0 ? "M" : "L"} ${(pad + i * stepX).toFixed(1)} ${(pad + h - pad * 2 - ((p - min) / rangeY) * (h - pad * 2)).toFixed(1)}`)
    .join(" ");
  const areaPath = pricePath + ` L ${(pad + (data.length - 1) * stepX).toFixed(1)} ${h - pad} L ${pad} ${h - pad} Z`;
  const labels: Record<Range, string[]> = {
    "Live · seconds": ["−60s", "−45s", "−30s", "−15s", "0s"],
    "1 hour": ["−60m", "−45m", "−30m", "−15m", "0m"],
    "1 day": ["−24h", "−18h", "−12h", "−6h", "0h"],
    "1 week": ["−7d", "−5d", "−3d", "−1d", "0d"],
    "1 month": ["−4w", "−3w", "−2w", "−1w", "0w"],
    "1 year": ["−12m", "−9m", "−6m", "−3m", "0m"],
  };

  return (
    <div className="chart-wrap">
      <div className="chart-axis">
        <span>{data.length ? price(max) : ""}</span>
        <span>{data.length ? price((max + min) / 2) : ""}</span>
        <span>{data.length ? price(min) : ""}</span>
      </div>
      <svg role="img" aria-label={symbol + " price chart, " + range} className="main-chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="fillOrange" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ff6900" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#ff6900" stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={pad} y1={pad + f * (h - pad * 2)} x2={w - pad} y2={pad + f * (h - pad * 2)} stroke="#ffffff" strokeOpacity="0.04" strokeWidth="1" />
        ))}
        {data.length > 0 && <path d={areaPath} fill="url(#fillOrange)" />}
        {data.length > 0 && <path d={pricePath} fill="none" stroke="#ff6900" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />}
        {data.length > 0 && <circle cx={pad + (data.length - 1) * stepX} cy={pad + h - pad * 2 - ((data[data.length - 1] - min) / rangeY) * (h - pad * 2)} r="4" fill="#ff6900" />}
      </svg>
      <div className="chart-months">{labels[range].map((m) => <span key={m}>{m}</span>)}</div>
    </div>
  );
}

// USDC held in the user's own vaults (read on chain by wiring/live.tsx) counts toward Available and Total.
export function vaultUsdc(state?: Pick<AppState, "accounts">): number {
  return (state?.accounts ?? []).flatMap((a) => a.balances).filter((b) => b.token === "USDC")
    .reduce((s, b) => s + (Number.isFinite(Number(b.amount)) ? Number(b.amount) : 0), 0);
}

export function Dashboard({ state }: { state?: AppState } = {}) {
  const [range, setRange] = useState<Range>("1 month");
  const [symbol, setSymbol] = useState<string>("AAPL");

  function selectChart(next: string) {
    setSymbol(next);
    document.getElementById("market-chart")?.scrollIntoView({ block: "nearest" });
  }

  const { quotes, status: quoteStatus, live } = useQuotes(SYMBOLS, symbol, range);
  const history = useCandles(symbol, range);
  const sparks = useSparks(SYMBOLS);
  const account = useAccount(SYMBOLS);
  const chartPoints = range === "Live · seconds" ? live : history.points;
  const changeOf = (s: string): number | null => {
    const q = quotes[s];
    return q && q.prev ? (q.mid / q.prev - 1) * 100 : null;
  };

  const holdings = account.holdings
    .map((h) => ({ ...h, ...MARKETS.find((m) => m.symbol === h.symbol)! }))
    .sort((a, b) => b.value - a.value);
  const invested = account.invested;
  const inVaults = vaultUsdc(state);
  const available = account.available + inVaults;
  const total = account.total + inVaults;

  const performance = MARKETS
    .map((m) => ({ ...m, change: changeOf(m.symbol) }))
    .sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity));
  const current = quotes[symbol];

  return (
    <>
      <div className="gw-overview-grid">
        <aside className="balance-section" aria-label="Portfolio balance">
          <div className="section-heading">
            <h2>Balance</h2>
            <Link className="dots-button" to="/accounts" aria-label="Balance details" title="Balance details"><Icon name="wallet" size={18} /></Link>
          </div>
          <div className="balance-total">{money(total)}</div>
          <dl>
            <div><dt>Positions</dt><dd>{money(invested)}</dd></div>
            <div><dt>Available</dt><dd>{money(available)} <span>USDC</span></dd></div>
            <div><dt>Agent</dt><dd>{account.agentActive ? <>Active <span>●</span></> : "None"}</dd></div>
          </dl>
          <Link className="primary-agent" to="/agents">Manage agent <Icon name="arrow" size={16} /></Link>
        </aside>
        <section className="summary" id="market-chart">
          <div className="section-heading chart-header">
            <div className="heading-left">
              <h2>{symbol} <span className="chart-kind">perp</span></h2>
              <label className="select-wrap">
                <select aria-label="Chart period" value={range} onChange={(e) => setRange(e.target.value as Range)}>
                  {RANGES.map((r) => <option key={r}>{r}</option>)}
                </select>
              </label>
            </div>
            <div className="legend">
              <span><i className="legend-price" /> Price</span>
            </div>
          </div>
          <div className="quote-line">
            <b>{current ? money(current.mid) : quoteStatus === "loading" ? "Loading" : NO_QUOTE}</b>
            <span>Mid price · Portfolio snapshot</span>
          </div>
          <PortfolioChart symbol={symbol} range={range} points={chartPoints} />
          <div className="chart-caption">trade[XYZ] on Hyperliquid · {range} · portfolio snapshot</div>
        </section>


      </div>

      <div className="gw-lower-grid">
        <section className="portfolio-section">
          <div className="section-heading">
            <h2>Portfolio</h2>
            <a className="text-action" href="#holdings">View all <Icon name="arrow" size={15} /></a>
          </div>
          <div className="asset-cards">
            {holdings.slice(0, 3).map((x) => {
              const change = changeOf(x.symbol) ?? 0, known = changeOf(x.symbol) !== null, q = quotes[x.symbol];
              return (
                <button className="asset-card" key={x.symbol} onClick={() => selectChart(x.symbol)}>
                  <div className="asset-card-top">
                    <CompanyLogo symbol={x.symbol} />
                    <span className={`asset-pct ${change < 0 ? "negative" : ""}`}>{known ? `${change > 0 ? "+" : ""}${change.toFixed(2)}%` : ""}</span>
                  </div>
                  <div className="asset-card-body">
                    <span className="asset-copy"><b>{x.symbol}</b><small>{q ? money(q.mid) : NO_QUOTE}</small></span>
                    <span className="asset-card-spark"><Spark points={sparks[x.symbol] ?? []} negative={change < 0} /></span>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="asset-rows" id="holdings" tabIndex={-1}>
            {holdings.map((x) => {
              const change = changeOf(x.symbol) ?? 0;
              const value = x.value;
              return (
                <button className="asset-row" key={x.symbol} onClick={() => selectChart(x.symbol)}>
                  <CompanyLogo symbol={x.symbol} large />
                  <span className="asset-name"><b>{x.name}</b><small>{x.symbol === "SP500" ? "Index perpetual" : "Stock perpetual"}</small></span>
                  <span className="row-symbol">{x.symbol}<small>trade[XYZ]</small></span>
                  <span className={`row-spark ${change < 0 ? "negative" : ""}`}>
                    <Spark points={sparks[x.symbol] ?? []} negative={change < 0} />
                  </span>
                  <span className="row-value">{money(value)}<small>Position value</small></span>
                  <span className="row-value">{(invested ? value / invested * 100 : 0).toFixed(1)}%<small>Allocation</small></span>
                </button>
              );
            })}
          </div>
        </section>
        <aside className="perform" aria-label="Markets">
          <div className="section-heading">
            <h2>Markets</h2>
            <span className="perform-period">24h change</span>
          </div>
          <div className="perform-list">
            {performance.map((m) => (
              <button
                key={m.symbol}
                aria-pressed={symbol === m.symbol}
                onClick={() => selectChart(m.symbol)}
                aria-label={`View ${m.name} chart`}
              >
                <span>{m.symbol}</span>
                <b className={m.change !== null && m.change < 0 ? "negative" : ""}>{m.change === null ? NO_QUOTE : `${m.change > 0 ? "+" : ""}${m.change.toFixed(2)}%`}</b>
              </button>
            ))}
          </div>
        </aside>


      </div>
    </>
  );
}
