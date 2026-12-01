import { useState } from "react";
import type { AppState } from "../types";
import { useActions, errorText } from "../wiring/actions";
import type { StatementFile } from "../wiring/statements";
import { EnclaveBuild } from "../components/EnclaveBuild";

type Decrypted = { statement: unknown; proofOk: boolean; file?: StatementFile };
/** Saves the whole statement file (spec B§7): statement, sealed entry, bundle reference and proof. */
function save(epoch: number, file: StatementFile) {
  const a = document.createElement("a");
  a.href = `data:application/json,${encodeURIComponent(JSON.stringify(file, null, 2))}`;
  a.download = `statement-${epoch}.json`;
  a.click();
}

export function Statements({ state }: { state: AppState }) {
  const [open, setOpen] = useState<number | null>(null);
  const act = useActions();
  const [real, setReal] = useState<Record<number, Decrypted | string>>({});
  const [saveErr, setSaveErr] = useState<Record<number, string>>({});
  const [week, setWeek] = useState(1);
  const [weekly, setWeekly] = useState<string | null>(null);
  const [optIn, setOptIn] = useState<"idle" | "busy" | "on" | string>("idle");
  const turnOn = async () => {
    if (!act?.optInStatements || optIn === "busy" || optIn === "on") return;
    setOptIn("busy");
    try { await act.optInStatements(); setOptIn("on"); } catch (e) { setOptIn(errorText(e)); }
  };
  const openWeek = async () => {
    if (!act?.decryptWeekly) return;
    setWeekly("Decrypting in this browser.");
    try {
      const r = await act.decryptWeekly(week);
      setWeekly(r.proofOk ? "Proof checked against the weekly root on chain.\n" + JSON.stringify(r.statement, null, 2) : "Proof failed: do not rely on this one.");
    } catch (e) { setWeekly(errorText(e)); }
  };
  const toggle = (epoch: number) => { setOpen(open === epoch ? null : epoch); if (act && open !== epoch) act.decrypt(epoch).then((r) => setReal((o) => ({ ...o, [epoch]: r })), (e) => setReal((o) => ({ ...o, [epoch]: errorText(e) }))); };
  const download = async (epoch: number) => {
    if (!act) return;
    setSaveErr((o) => ({ ...o, [epoch]: "" }));
    try {
      const have = real[epoch];
      const r: Decrypted = typeof have === "object" && have.file ? have : await act.decrypt(epoch);
      if (!r.file) throw new Error("The statements service has no file for that day.");
      setReal((o) => ({ ...o, [epoch]: r }));
      save(epoch, r.file);
    } catch (e) { setSaveErr((o) => ({ ...o, [epoch]: errorText(e) })); }
  };
  return (
    <>
      <section className="gw-panel">
        <p>One statement per day. They are encrypted to you and decrypted in this browser.</p>
        {state.statements.length === 0 && <p className="muted">No statements yet.</p>}
        {act?.optInStatements && (
          <p className="row">
            <button className="btn secondary" disabled={optIn === "busy" || optIn === "on"} onClick={() => void turnOn()}>
              {optIn === "on" ? "Statements are on for this account" : "Turn on statements for this account"}
            </button>
          </p>
        )}
        {optIn !== "idle" && optIn !== "busy" && optIn !== "on" && <p role="alert" className="err">{optIn}</p>}
      </section>
      <section className="card" aria-labelledby="weekly-h">
        <h2 id="weekly-h">Weekly performance attestation</h2>
        <p>Plus only. One per week, on its own book, encrypted to you and checked against its own root on chain.</p>
        <p className="row">
          <label style={{ display: "inline-flex", alignItems: "center", gap: "0.5em", maxWidth: "100%" }}>Week <input type="number" style={{ width: "5em", minWidth: 0, maxWidth: "100%", boxSizing: "border-box" }} min={1} step={1} value={week} onChange={(e) => setWeek(Math.max(1, Math.floor(Number(e.target.value) || 1)))} /></label>
          <button className="btn secondary" disabled={!act?.decryptWeekly} onClick={() => void openWeek()}>Decrypt week {week}</button>
        </p>
        {!act?.decryptWeekly && <p className="muted">Connect and unlock to read your weekly attestation.</p>}
        {weekly && <pre className="msg">{weekly}</pre>}
      </section>
      <EnclaveBuild />
      <ul className="list">
        {state.statements.map((s) => (
          <li key={s.epoch} className="card">
            <h2>Epoch {s.epoch}</h2>
            <p>Day: {s.period}. Proof: {s.proof === "verified" ? "verified" : s.proof === "pending" ? "not checked yet (decrypt to check it against the chain)" : "failed, do not rely on this one"}.</p>
            <p className="row">
              <button className="btn secondary" onClick={() => toggle(s.epoch)} aria-expanded={open === s.epoch}>
                {open === s.epoch ? "Hide" : "Decrypt in browser"} epoch {s.epoch}
              </button>
              {act
                ? <button className="btn secondary" onClick={() => void download(s.epoch)}>Download JSON for epoch {s.epoch}</button>
                : <a className="btn secondary" href={`data:application/json,${encodeURIComponent(JSON.stringify({ epoch: s.epoch, day: s.period, proof: s.proof }))}`} download={`statement-${s.epoch}.json`}>
                    Download JSON for epoch {s.epoch}
                  </a>}
            </p>
            {saveErr[s.epoch] && <p role="alert" className="err">{saveErr[s.epoch]}</p>}
            {open === s.epoch && (act
              ? <pre className="msg">{typeof real[s.epoch] === "string" ? (real[s.epoch] as string) : real[s.epoch] ? (((real[s.epoch] as { proofOk: boolean }).proofOk ? "Proof checked against the root on chain.\n" : "Proof failed: do not rely on this one.\n") + JSON.stringify((real[s.epoch] as { statement: unknown }).statement, null, 2)) : "Decrypting in this browser."}</pre>
              : <pre className="msg">{JSON.stringify({ epoch: s.epoch, day: s.period, note: "Sample data. Real statements are decrypted with your key in a later step." }, null, 2)}</pre>)}
          </li>
        ))}
      </ul>
    </>
  );
}
