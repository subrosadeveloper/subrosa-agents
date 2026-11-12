import { useState } from "react";
import { botName, isAddress, linkLine, linkTag, newSalt } from "../linkTelegram";
import { errorText } from "../wiring/actions";

/** getCode asks the enclave for a one-time code; agent is the agent key address if this session already knows it. */
export function LinkTelegram({ getCode, agent }: { getCode: (() => Promise<string>) | null; agent?: string | null }) {
  const [addr, setAddr] = useState(agent ?? "");
  const [line, setLine] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const bot = botName();
  const make = async () => {
    setMsg(null); setLine(null); setCopied(false);
    if (!isAddress(addr.trim())) { setMsg("Enter the agent key address, which starts with 0x and has 42 characters."); return; }
    if (!getCode) { setMsg("Sign the message on the Connect page before this."); return; }
    try {
      const code = await getCode();
      const salt = newSalt(); // lives only in this function; not kept anywhere
      setLine(linkLine(code, linkTag(salt, addr.trim())));
    } catch (e) { setMsg(errorText(e)); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(line!); setCopied(true); } catch { setMsg("Copy did not work. Select the line and copy it by hand."); } };
  return (
    <section aria-labelledby="tg-h">
      <h2 id="tg-h">Telegram</h2>
      <p>Get your status and statement notices in Telegram. The bot can only read a short summary. It cannot trade, sign or move money.</p>
      <label>Agent key address
        <input value={addr} onChange={(e) => setAddr(e.target.value)} spellCheck={false} autoComplete="off" placeholder="0x..." />
      </label>
      <p><button className="btn" onClick={make}>Link Telegram</button></p>
      {msg && <p role="alert" className="err">{msg}</p>}
      {line && (
        <div className="card">
          <p>Open {bot ? <strong>@{bot}</strong> : "the bot"} in Telegram and send this line. It works once and stops working after 10 minutes.</p>
          <p><code data-testid="link-line">{line}</code></p>
          <button className="btn" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
          <p className="muted">The second part is made in this browser from a random value that is never saved or sent anywhere.</p>
        </div>
      )}
    </section>
  );
}
