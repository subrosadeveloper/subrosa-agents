// Spec B§10: the region answer is asked before agent setup and deposits (the routes App.tsx puts under this layout).
// It only adds a notice; the page below stays as it is, and /exit, /statements and /status are never under it.
import { useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import { REGION_REFUSAL, checkRegion, type RegionAnswer } from "../wiring/region";

/** The region answer for a page; null while it is being asked. */
export function useRegion(): RegionAnswer | null {
  const [a, setA] = useState<RegionAnswer | null>(null);
  useEffect(() => { let live = true; void checkRegion().then((x) => { if (live) setA(x); }); return () => { live = false; }; }, []);
  return a;
}

export function RegionCheck() {
  const region = useRegion();
  return (
    <>
      {region === "closed" && <section className="gw-panel"><p role="status" className="err">{REGION_REFUSAL}</p></section>}
      <Outlet />
    </>
  );
}
