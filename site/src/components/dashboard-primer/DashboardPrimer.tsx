'use client';
import { useEffect, useRef } from 'react';
import { PrimerEngine } from './engine';
import './primer.css';

export function DashboardPrimer({progress,exiting=false}:{progress:number;exiting?:boolean}) {
  const root = useRef<HTMLDivElement>(null);
  const engine = useRef<PrimerEngine | null>(null);
  useEffect(() => {
    if (!root.current) return;
    engine.current = new PrimerEngine(root.current);
    return () => { engine.current?.destroy(); engine.current = null; };
  }, []);
  useEffect(() => { engine.current?.setProgress(progress); }, [progress]);
  return <div ref={root} className={`pm${exiting?' pm--exiting':''}`} role="status" aria-label="Loading your markets">
    <div className="pm-brand"><img src="/brand/subrosa-eye.png" alt=""/><span>SUBROSA <small>AGENTS</small></span></div>
    <canvas className="pm-gl" aria-hidden="true" />
    <div className="pm-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress * 100} aria-label="Loading market data" />
    <p className="pm-cap" aria-hidden="true">Loading your markets…</p>
  </div>;
}
