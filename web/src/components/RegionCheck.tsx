// Spec B§10: the region answer is asked before agent setup and deposits (the routes App.tsx puts under this layout).
// It adds a notice, and the approve and vault setup buttons below read the same answer and stay disabled when closed; and /exit, /statements and /status are never under it.
import { createContext, useContext, useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import { REGION_REFUSAL, checkRegion, type RegionAnswer } from "../wiring/region";

// The layout asks once; the pages under it read the same answer, so the buttons follow the notice.
const RegionCtx = createContext<RegionAnswer | null>(null);
function useAsk(): RegionAnswer | null {
  const [a, setA] = useState<RegionAnswer | null>(null);
  useEffect(() => { let live = true; void checkRegion().then((x) => { if (live) setA(x); }); return () => { live = false; }; }, []);
  return a;
}
/** The region answer for a page under RegionCheck; null while it is being asked. */
export function useRegion(): RegionAnswer | null { return useContext(RegionCtx); }

export function RegionCheck() {
  const region = useAsk();
  return (
    <RegionCtx.Provider value={region}>
      {region === "closed" && <section className="gw-panel"><p role="status" className="err">{REGION_REFUSAL}</p></section>}
      <Outlet />
    </RegionCtx.Provider>
  );
}
