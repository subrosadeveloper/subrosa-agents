import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import type { AppState } from "../types";
import { CHAIN_UNREAD_NOTICE, LOADING_NOTICE, OFFLINE_NOTICE } from "../states";
import { Icon } from "./Icon";
import { pageMeta, routes } from "./workspaceRoutes";
import { GlassAppearance, useGlass, WorkspaceDialog } from "./ui/adjustable-glass-dashboard";
import "../pages/dashboard.css";

const dialogs = { search: "Find a page", appearance: "Glass appearance", notifications: "Notifications", info: "Your strategy. Your control." };
const shortcuts = ["/dashboard", "/accounts", "/mandate", "/statements"];

function WorkspaceLinks({ compact = false }: { compact?: boolean }) {
  return <nav aria-label={compact ? "Shortcuts" : "Workspace pages"} className={compact ? "gw-dock gw-glass" : "gw-rail gw-glass"}>
    {routes.filter(r => !compact || shortcuts.includes(r.to)).map(r =>
      <NavLink key={r.to} to={r.to} end title={r.label} aria-label={r.label}>
        <Icon name={r.icon} size={18} /><span>{r.label}</span>
      </NavLink>
    )}
  </nav>;
}

export function DashboardShell({ state }: { state: AppState }) {
  const { pathname, hash } = useLocation();
  const route = pathname.replace(/\/$/, "") || "/";
  const meta = pageMeta[route] || pageMeta["/"];
  const [modal, setModal] = useState<keyof typeof dialogs | null>(null);
  const [search, setSearch] = useState("");
  const rail = useRef<HTMLDivElement>(null);
  const glass = useGlass();
  const [roomFailed, setRoomFailed] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsPanel = useRef<HTMLElement>(null);
  const appearanceOpen = modal === "appearance";

  function closeAppearance() {
    setModal(null);
    settingsButton.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!appearanceOpen) return;
    settingsPanel.current?.querySelector("button")?.focus({ preventScroll: true });
    function outside(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && !settingsPanel.current?.contains(target) && !settingsButton.current?.contains(target)) setModal(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") closeAppearance();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [appearanceOpen]);
  useEffect(() => {
    setModal(null);
    setSearch("");
    document.title = meta.title + " · Subrosa Agents";
    if (!hash) document.documentElement.scrollTop = 0;
    const link = rail.current?.querySelector<HTMLElement>('[aria-current="page"]');
    const nav = link?.parentElement;
    if (!link || !nav) return;
    function revealActivePage() {
      if (!nav || !link) return;
      const active = link.getBoundingClientRect();
      const bounds = nav.getBoundingClientRect();
      if (nav.scrollWidth > nav.clientWidth && (active.left < bounds.left || active.right > bounds.right)) {
        nav.scrollLeft += active.left - bounds.left - (nav.clientWidth - active.width) / 2;
      }
      if (nav.scrollHeight > nav.clientHeight && (active.top < bounds.top || active.bottom > bounds.bottom)) {
        nav.scrollTop += active.top - bounds.top - (nav.clientHeight - active.height) / 2;
      }
    }
    revealActivePage();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(revealActivePage);
    observer.observe(nav);
    // Font loading can move the active tab while the navigation strip keeps its width.
    for (const item of nav.children) observer.observe(item);
    return () => observer.disconnect();
  }, [route, hash, meta.title]);

  const notices = [
    state.online === false && OFFLINE_NOTICE,
    state.loaded === false && state.online !== false && LOADING_NOTICE,
    state.chainUnread && CHAIN_UNREAD_NOTICE,
    state.relayer === "down" && "The relayer is down. Your exit does not depend on it: you can withdraw and revoke directly from your wallet.",
    state.killSwitch && "The kill switch is on. The agent is not placing new orders. Exit is unaffected.",
    !state.wallet.connected && "No wallet connected. You can still open Exit to withdraw with your wallet.",
  ].filter((message): message is string => Boolean(message));
  const matches = routes.filter(r => (r.label + " " + pageMeta[r.to].title).toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="gw-root" style={glass.style}>
    {!roomFailed && <img className="gw-room" src="/workspace/room.jpg" alt="" onError={() => setRoomFailed(true)} />}
    <div className="gw-room-shade" aria-hidden="true" />
    <a className="skip" href="#main">Skip to content</a>
    <div className="gw-workspace">
      <div className="gw-header-wrap">
        <header className="gw-topbar gw-glass">
          <Link className="gw-brand" to="/" aria-label="Subrosa Agents home"><img width="37" height="37" src="/brand/subrosa-eye-small.png" alt="" /><strong>Subrosa Agents</strong></Link>
          <div className="gw-toolbar">
            <button className="gw-tool gw-header-search" aria-label="Find a page" title="Find a page" onClick={() => setModal("search")}><Icon name="search" size={18} /></button>
            <button className="gw-tool gw-adjust" aria-label="Adjust glass" title="Adjust glass" ref={settingsButton} aria-expanded={appearanceOpen} aria-controls="glass-appearance" onClick={() => setModal(appearanceOpen ? null : "appearance")}><Icon name="settings" size={18} /><span>Adjust glass</span></button>
            <button className="gw-tool gw-bell" data-notices={notices.length > 0} aria-label="Notifications" title="Notifications" onClick={() => setModal("notifications")}><Icon name="bell" size={18} /></button>
            <Link className="exit-link" to="/exit" aria-label="Exit and revoke"><Icon name="logout" size={16} /><span>Exit and revoke</span></Link>
          </div>
        </header>
        {appearanceOpen && <aside ref={settingsPanel} className="gw-material gw-glass" id="glass-appearance" aria-labelledby="glass-title">
          <div className="gw-material-title">
            <div><Icon name="settings" size={18} /><h2 id="glass-title">Glass appearance</h2></div>
            <button className="gw-tool" aria-label="Close glass settings" onClick={closeAppearance}><Icon name="close" size={17} /></button>
          </div>
          <GlassAppearance {...glass} />
        </aside>}
      </div>
      <div className="gw-stage">
        <div className="gw-navigation" ref={rail}>
          <WorkspaceLinks />
          <button className="gw-tool gw-nav-search gw-glass" aria-label="Find a page" title="Find a page" onClick={() => setModal("search")}><Icon name="search" size={18} /></button>
        </div>
        <main id="main" tabIndex={-1} className="gw-main gw-glass">
          <div className="gw-view-heading"><div><p className="gw-greeting"><span>Subrosa Agents</span><span><i aria-hidden="true">/</i>{meta.crumb}</span></p><h1>{meta.title}</h1></div>
            <button className="gw-tool" title="About Subrosa" aria-label="About Subrosa" onClick={() => setModal("info")}><Icon name="info" size={18} /></button></div>
          {state.killSwitch && <p className="gw-critical" role="status">The kill switch is on. The agent is not placing new orders. Exit is unaffected.</p>}
          <div className={'gw-view page-' + (route.slice(1) || 'home')} key={route}><Outlet /></div>
          {notices.length > 0 && <aside className="gw-notices" aria-label="Account notices">{notices.filter(n => !n.startsWith("The kill switch")).map(n => <p key={n}><Icon name="info" size={16} />{n}</p>)}</aside>}
          <div className="gw-desktop-dock"><WorkspaceLinks compact /></div>
        </main>
      </div>

    </div>
    {modal && modal !== "appearance" && <WorkspaceDialog key={modal} title={dialogs[modal]} close={() => setModal(null)}>
      {modal === "search" && <><input autoFocus className="gw-search" aria-label="Search pages" placeholder="Search pages…" value={search} onChange={e => setSearch(e.target.value)} />
        <div className="gw-results">{matches.map(r => <Link to={r.to} key={r.to} onClick={() => setModal(null)}><Icon name={r.icon} size={18} />{r.label}<Icon name="arrow" size={14} /></Link>)}
          {!matches.length && <p>No matching pages.</p>}</div></>}
      {modal === "notifications" && <>{notices.length ? notices.map(n => <p key={n}>{n}</p>) : <><h3>All caught up.</h3><p>Your account updates will appear here.</p></>}</>}
      {modal === "info" && <p>Private AI agents for Hyperliquid perps and HIP-3 RWA markets, native to Elysium. Positions, fills and liquidation levels remain public on HyperCore. HyperCore itself blocks withdraw and transfer calls from agent keys, which expire after 30 days and can be revoked at any time.</p>}
    </WorkspaceDialog>}
  </div>;
}
