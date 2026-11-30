import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "../Icon";

type Material = { blur: number; opacity: number; saturation: number; edge: number; tint: string };
const frosted: Material = { blur: 22, opacity: 0.3, saturation: 1.2, edge: 0.6, tint: "#ffffff" };
const initialMaterial: Material = { ...frosted, tint: "#eadbc7" };
const presets = {
  Clear: { blur: 8, opacity: 0.12, saturation: 1.1, edge: 0.8 },
  Frosted: frosted,
  Solid: { blur: 32, opacity: 0.86, saturation: 1, edge: 0.35 },
};
const controls = [
  { key: "blur", label: "Blur", min: 0, max: 40, step: 1 },
  { key: "opacity", label: "Opacity", min: 0.08, max: 0.9, step: 0.01 },
  { key: "saturation", label: "Saturation", min: 0.5, max: 2, step: 0.05 },
  { key: "edge", label: "Edge light", min: 0, max: 1, step: 0.05 },
] as const;

export function useGlass() {
  const [material, setMaterial] = useState(initialMaterial);
  const style = {
    "--gw-blur": material.blur + "px",
    "--gw-opacity": material.opacity,
    "--gw-saturation": material.saturation,
    "--gw-edge": material.edge,
    "--gw-tint": `color-mix(in srgb, var(--bg) 80%, ${material.tint})`,
  } as CSSProperties;
  return { style, material, setMaterial };
}

export function GlassAppearance({ material, setMaterial }: ReturnType<typeof useGlass>) {
  return <>
    <p>Adjust the material across your workspace.</p>
    <div className="gw-material-sample" aria-hidden="true"><Icon name="grid" size={26} /><span>Live material preview</span></div>
    <div className="gw-presets" role="group" aria-label="Glass presets">{Object.entries(presets).map(([name, value]) =>
      <button key={name} onClick={() => setMaterial(current => ({ ...current, ...value }))}>{name}</button>
    )}</div>
    {controls.map(({ key, label, min, max, step }) =>
      <label key={key} className="gw-range">
        <span>{label}<output>{key === "blur" ? material[key] + " px" : Math.round(material[key] * 100) + "%"}</output></span>
        <input type="range" aria-label={label} min={min} max={max} step={step} value={material[key]}
          onChange={e => setMaterial({ ...material, [key]: Number(e.target.value) })} />
      </label>
    )}
    <label className="gw-tint">Glass tint <input type="color" value={material.tint} onChange={e => setMaterial({ ...material, tint: e.target.value })} /></label>
    <button className="gw-reset" onClick={() => setMaterial(initialMaterial)}>Reset appearance</button>
  </>;
}

export function WorkspaceDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    const opener = document.activeElement;
    el?.showModal();
    return () => { el?.close(); if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="gw-dialog" aria-labelledby="workspace-dialog-title"
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="gw-dialog-content">
      <div className="gw-dialog-heading"><h2 id="workspace-dialog-title">{title}</h2>
        <button className="gw-tool" aria-label="Close" onClick={close}><Icon name="close" size={18} /></button></div>
      {children}
    </div>
  </dialog>;
}
