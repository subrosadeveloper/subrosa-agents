'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { APP_URL } from '@/lib/app-url';
import { createPortal } from 'react-dom';
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './morph-navbar.css';

type Menu = 'product' | 'approach' | 'more';
const menus: { key: Menu; label: string; short: string; eyebrow: string; intro: string; links: { label: string; detail: string; href: string }[] }[] = [
  { key: 'product', label: 'Product', short: 'Product', eyebrow: 'YOUR STRATEGY, YOUR RULES', intro: 'Private agents for public markets.', links: [
    { label: 'Overview', detail: 'Meet Subrosa', href: '#top' },
    { label: 'Controls', detail: 'Set your boundaries', href: '#controls' },
    { label: 'Markets', detail: 'Explore the instruments', href: '#instruments' },
  ] },
  { key: 'approach', label: 'How it works', short: 'How', eyebrow: 'A MORE PERSONAL APPROACH', intro: 'From your mandate to your markets.', links: [
    { label: 'Getting started', detail: 'Four clear steps', href: '#getting-started' },
    { label: 'Strategies', detail: 'Make the mandate yours', href: '#strategies' },
    { label: 'Security', detail: 'Your wallet, your control', href: '#security' },
  ] },
  { key: 'more', label: 'More', short: 'More', eyebrow: 'STAY IN THE KNOW', intro: 'More from Subrosa.', links: [
    { label: 'Pricing', detail: 'Simple monthly plans', href: '#pricing' },
    { label: 'Updates', detail: 'Follow along', href: '#updates' },
    { label: 'Roadmap', detail: 'What comes next', href: '/roadmap/' },
    { label: 'Changelog', detail: 'Every change so far', href: '/changelog/' },
  ] },
];

/** Section anchors point at the home page when the navbar is on another page. */
const resolveHref = (href: string, home: boolean) => (home || !href.startsWith('#') ? href : href === '#top' ? '/' : `/${href}`);

export function MorphNavbar() {
  const home = usePathname() === '/';
  const reduce = useReducedMotion();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const [open, setOpen] = useState<Menu | null>(null);
  const [direction, setDirection] = useState(0);
  const [rowSize, setRowSize] = useState({ w: 0, h: 0 });
  const [panelSize, setPanelSize] = useState({ w: 0, h: 0 });
  const row = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLElement>(null);
  const triggers = useRef<(HTMLButtonElement | null)[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const prior = useRef<Menu | null>(null);
  const pointerType = useRef('mouse');
  const width = useMotionValue(0), height = useMotionValue(0);
  const measured = useRef(false);
  const go = useCallback((next: Menu | null) => {
    clearTimeout(timer.current);
    const prev = prior.current;
    if (prev === next) return;
    setDirection(prev && next ? Math.sign(menus.findIndex(m => m.key === next) - menus.findIndex(m => m.key === prev)) : 0);
    prior.current = next;
    setOpen(next);
  }, []);
  useLayoutEffect(() => {
    const el = row.current; if (!el) return;
    const update = () => setRowSize({ w: el.offsetWidth, h: el.offsetHeight });
    update(); const observer = new ResizeObserver(update); observer.observe(el); return () => observer.disconnect();
  }, [mounted]);
  useLayoutEffect(() => {
    const el = panel.current; if (!el || !open) return;
    const update = () => setPanelSize({ w: el.offsetWidth, h: el.offsetHeight });
    update(); const observer = new ResizeObserver(update); observer.observe(el); return () => observer.disconnect();
  }, [open]);
  useLayoutEffect(() => {
    if (!rowSize.w) return;
    const w = open && panelSize.w ? Math.max(rowSize.w, panelSize.w) : rowSize.w;
    const h = open && panelSize.h ? rowSize.h + panelSize.h : rowSize.h;
    if (!measured.current || reduce) { measured.current = true; width.jump(w); height.jump(h); return; }
    const a = animate(width, w, { type: 'spring', visualDuration: .52, bounce: .12 });
    const b = animate(height, h, { type: 'spring', visualDuration: .52, bounce: .12 });
    return () => { a.stop(); b.stop(); };
  }, [rowSize, panelSize, open, reduce, width, height]);
  useEffect(() => {
    if (!open) return;
    const pointer = (e: PointerEvent) => { if (!shell.current?.contains(e.target as Node)) go(null); };
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape') { const i = menus.findIndex(m => m.key === open); go(null); triggers.current[i]?.focus(); } };
    window.addEventListener('pointerdown', pointer); window.addEventListener('keydown', keys);
    return () => { window.removeEventListener('pointerdown', pointer); window.removeEventListener('keydown', keys); };
  }, [open, go]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const selected = menus.find(m => m.key === open);
  if (!mounted) return null;
  return createPortal(<div className="morph-nav-position"><motion.nav ref={shell} aria-label="Main navigation" className="morph-shell" style={{ width: rowSize.w ? width : 'auto', height: rowSize.h ? height : 'auto' }}
    onPointerEnter={e => { if(e.pointerType === 'mouse') clearTimeout(timer.current); }}
    onPointerLeave={e => { if(e.pointerType === 'mouse' && open) timer.current = setTimeout(() => go(null), 200); }}
    onBlur={e => { if(e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) go(null); }}>
    <div className="morph-row-holder"><div ref={row} className="morph-row">
      <Link href="/" aria-label="Subrosa home" className="morph-brand" onClick={() => go(null)}><span data-logo-mark=""><img src="/brand/subrosa-eye.webp" alt="" /></span><span className="morph-brand-name">SUBROSA</span></Link>
      {menus.map((menu, i) => <button key={menu.key} ref={el => { triggers.current[i] = el; }} type="button" className={`morph-trigger ${open === menu.key ? 'is-open' : ''}`} aria-expanded={open === menu.key} aria-controls="morph-panel"
        onPointerDown={e => { pointerType.current = e.pointerType; }}
        onPointerEnter={e => { if(e.pointerType === 'mouse') go(menu.key); }}
        onClick={e => { if (e.detail === 0 || pointerType.current !== 'mouse') go(open === menu.key ? null : menu.key); else go(menu.key); }}
        onKeyDown={e => { if(e.key === 'ArrowDown') { e.preventDefault(); go(menu.key); requestAnimationFrame(() => panel.current?.querySelector<HTMLAnchorElement>('a')?.focus()); } }}>
        {open === menu.key && <motion.span layoutId="morph-glider" className="morph-glider" transition={{ type:'spring', visualDuration:.38, bounce:.08 }} />}
        <span className="morph-full">{menu.label}</span><span className="morph-short">{menu.short}</span><span className="morph-chevron" aria-hidden>⌄</span>
      </button>)}
      <a href={APP_URL} className="morph-cta" onClick={() => go(null)}>Open the app <span aria-hidden>↗</span></a>
    </div></div>
    <div id="morph-panel" data-lenis-prevent className="morph-panel-holder" style={{ top: rowSize.h }}>
      <AnimatePresence initial={false} custom={direction} mode="popLayout">
        {selected && <motion.div key={selected.key} custom={direction} initial={{ opacity:0, filter:reduce?'none':'blur(10px)', x:reduce?0:direction*22 }} animate={{ opacity:1, filter:'blur(0px)', x:0 }} exit={{ opacity:0, filter:reduce?'none':'blur(10px)', x:reduce?0:-direction*22 }} transition={{ duration:reduce?0:.24, ease:[.22,1,.36,1] }} className="morph-panel-outer">
          <div ref={panel} className="morph-panel">
            <div className="morph-links">{selected.links.map((link, i) => <a key={link.href} href={resolveHref(link.href, home)} onClick={() => go(null)}><span className="morph-number">0{i+1}</span><span><strong>{link.label}</strong><small>{link.detail}</small></span><span className="morph-arrow">↗</span></a>)}</div>
            <div className="morph-feature"><span>{selected.eyebrow}</span><p>{selected.intro}</p><div className="morph-feature-mark"><img src="/brand/subrosa-eye.webp" alt="" /></div><small>SUBROSA / AGENTS</small></div>
          </div>
        </motion.div>}
      </AnimatePresence>
    </div>
  </motion.nav></div>, document.body);
}
