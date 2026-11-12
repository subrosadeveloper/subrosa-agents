import { useState } from "react";
import type { AppState } from "../types";
import { useActions, errorText } from "../wiring/actions";

export function Statements({ state }: { state: AppState }) {
  const [open, setOpen] = useState<number | null>(null);
  const act = useActions();
  const [real, setReal] = useState<Record<number, { statement: unknown; proofOk: boolean } | string>>({});
  const toggle = (epoch: number) => { setOpen(open === epoch ? null : epoch); if (act && open !== epoch) act.decrypt(epoch).then((r) => setReal((o) => ({ ...o, [epoch]: r })), (e) => setReal((o) => ({ ...o, [epoch]: errorText(e) }))); };
  return (
    <>
      <h1>Statements</h1>
      <p>One statement per day. They are encrypted to you and decrypted in this browser. This page works in every region.</p>
      {state.statements.length === 0 && <p className="muted">No statements yet.</p>}
      <ul className="list">
        {state.statements.map((s) => (
          <li key={s.epoch} className="card">
            <h2>Epoch {s.epoch}</h2>
            <p>Day: {s.period}. Proof: {s.proof === "verified" ? "verified" : s.proof === "pending" ? "not checked yet (decrypt to check it against the chain)" : "failed, do not rely on this one"}.</p>
            <p className="row">
              <button className="btn secondary" onClick={() => toggle(s.epoch)} aria-expanded={open === s.epoch}>
                {open === s.epoch ? "Hide" : "Decrypt in browser"} epoch {s.epoch}
              </button>
              <a className="btn secondary" href={`data:application/json,${encodeURIComponent(JSON.stringify({ epoch: s.epoch, day: s.period, proof: s.proof }))}`} download={`statement-${s.epoch}.json`}>
                Download JSON for epoch {s.epoch}
              </a>
            </p>
            {open === s.epoch && (act
              ? <pre className="msg">{typeof real[s.epoch] === "string" ? (real[s.epoch] as string) : real[s.epoch] ? (((real[s.epoch] as { proofOk: boolean }).proofOk ? "Proof checked against the root on chain.\n" : "Proof failed: do not rely on this one.\n") + JSON.stringify((real[s.epoch] as { statement: unknown }).statement, null, 2)) : "Decrypting in this browser."}</pre>
              : <pre className="msg">{JSON.stringify({ epoch: s.epoch, day: s.period, note: "Sample data. Real statements are decrypted with your key in a later step." }, null, 2)}</pre>)}
          </li>
        ))}
      </ul>
    </>
  );
}
