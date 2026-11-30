import { useMemo, useState } from "react";
import { siApple, siNvidia, siTesla, siGoogle, siMeta, siAmd } from "simple-icons";
import { Icon } from "../components/Icon";
import { Link } from "react-router-dom";

const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Range = "Live · seconds" | "1 hour" | "1 day" | "1 week" | "1 month" | "1 year";
const RANGES: Range[] = ["Live · seconds", "1 hour", "1 day", "1 week", "1 month", "1 year"];

type Market = { symbol: string; name: string; units: number; mid: number; prev: number };
const MARKETS: Market[] = [
  { symbol: "AAPL",  name: "Apple",   units: 6,  mid: 234.52, prev: 231.10 },
  { symbol: "NVDA",  name: "NVIDIA",  units: 4,  mid: 182.18, prev: 184.44 },
  { symbol: "TSLA",  name: "Tesla",   units: 3,  mid: 356.90, prev: 348.72 },
  { symbol: "SP500", name: "S&P 500", units: 0,  mid: 6124.3, prev: 6098.8 },
  { symbol: "GOOGL", name: "Alphabet",units: 0,  mid: 198.44, prev: 201.10 },
  { symbol: "META",  name: "Meta",    units: 0,  mid: 712.33, prev: 705.14 },
  { symbol: "AMD",   name: "AMD",     units: 0,  mid: 141.22, prev: 138.80 },
];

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

function pseudoSpark(seed: number): number[] {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < 24; i++) {
    x = (x * 9301 + 49297) % 233280;
    out.push(0.4 + (x / 233280) * 0.6);
  }
  return out;
}

function Spark({ points, negative = false }: { points: number[]; negative?: boolean }) {
  if (!points.length) return <svg aria-hidden="true" />;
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

function PortfolioChart({ symbol, range }: { symbol: string; range: Range }) {
  const data = useMemo(() => {
    const seed = symbol.charCodeAt(0) + symbol.charCodeAt(symbol.length - 1) + RANGES.indexOf(range) * 11;
    const pts: number[] = [];
    let x = seed;
    let y = 0.5;
    for (let i = 0; i < 90; i++) {
      x = (x * 9301 + 49297) % 233280;
      y = Math.max(0.05, Math.min(0.95, y + ((x / 233280) - 0.5) * 0.06));
      pts.push(y);
    }
    return pts;
  }, [symbol, range]);

  const w = 760, h = 300, pad = 8;
  const max = Math.max(...data), min = Math.min(...data);
  const rangeY = max - min || 1;
  const stepX = (w - pad * 2) / (data.length - 1);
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
        <span>{(max * 100).toFixed(0)}</span>
        <span>{(((max + min) / 2) * 100).toFixed(0)}</span>
        <span>{(min * 100).toFixed(0)}</span>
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
        <path d={areaPath} fill="url(#fillOrange)" />
        <path d={pricePath} fill="none" stroke="#ff6900" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={pad + (data.length - 1) * stepX} cy={pad + h - pad * 2 - ((data[data.length - 1] - min) / rangeY) * (h - pad * 2)} r="4" fill="#ff6900" />
      </svg>
      <div className="chart-months">{labels[range].map((m) => <span key={m}>{m}</span>)}</div>
    </div>
  );
}

export function Dashboard() {
  const [range, setRange] = useState<Range>("1 month");
  const [symbol, setSymbol] = useState<string>("AAPL");

  function selectChart(next: string) {
    setSymbol(next);
    document.getElementById("market-chart")?.scrollIntoView({ block: "nearest" });
  }

  const holdings = MARKETS.filter((x) => x.units > 0);
  const invested = holdings.reduce((s, x) => s + x.units * x.mid, 0);
  const available = 1600;
  const total = invested + available;

  const performance = MARKETS
    .map((m) => ({ ...m, change: (m.mid / m.prev - 1) * 100 }))
    .sort((a, b) => b.change - a.change);
  const current = MARKETS.find((m) => m.symbol === symbol)!;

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
            <div><dt>Agent</dt><dd>Active <span>●</span></dd></div>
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
            <b>{money(current.mid)}</b>
            <span>Mid price · Portfolio snapshot</span>
          </div>
          <PortfolioChart symbol={symbol} range={range} />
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
              const change = (x.mid / x.prev - 1) * 100;
              return (
                <button className="asset-card" key={x.symbol} onClick={() => selectChart(x.symbol)}>
                  <div className="asset-card-top">
                    <CompanyLogo symbol={x.symbol} />
                    <span className={`asset-pct ${change < 0 ? "negative" : ""}`}>{change > 0 ? "+" : ""}{change.toFixed(2)}%</span>
                  </div>
                  <div className="asset-card-body">
                    <span className="asset-copy"><b>{x.symbol}</b><small>{money(x.mid)}</small></span>
                    <span className="asset-card-spark"><Spark points={pseudoSpark(x.symbol.charCodeAt(0))} negative={change < 0} /></span>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="asset-rows" id="holdings" tabIndex={-1}>
            {holdings.map((x) => {
              const change = (x.mid / x.prev - 1) * 100;
              const value = x.units * x.mid;
              return (
                <button className="asset-row" key={x.symbol} onClick={() => selectChart(x.symbol)}>
                  <CompanyLogo symbol={x.symbol} large />
                  <span className="asset-name"><b>{x.name}</b><small>{x.symbol === "SP500" ? "Index perpetual" : "Stock perpetual"}</small></span>
                  <span className="row-symbol">{x.symbol}<small>trade[XYZ]</small></span>
                  <span className={`row-spark ${change < 0 ? "negative" : ""}`}>
                    <Spark points={pseudoSpark(x.symbol.charCodeAt(1) || 65)} negative={change < 0} />
                  </span>
                  <span className="row-value">{money(value)}<small>Position value</small></span>
                  <span className="row-value">{(value / invested * 100).toFixed(1)}%<small>Allocation</small></span>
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
                <b className={m.change < 0 ? "negative" : ""}>{m.change > 0 ? "+" : ""}{m.change.toFixed(2)}%</b>
              </button>
            ))}
          </div>
        </aside>


      </div>
    </>
  );
}
