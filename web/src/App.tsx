import { Route, Routes } from "react-router-dom";
import type { AppState } from "./types";
import { DashboardShell } from "./components/DashboardShell";
import { Home } from "./pages/Home";
import { Connect } from "./pages/Connect";
import { Accounts } from "./pages/Accounts";
import { Agents } from "./pages/Agents";
import { Mandate } from "./pages/Mandate";
import { Fund } from "./pages/Fund";
import { Statements } from "./pages/Statements";
import { Exit } from "./pages/Exit";
import { Status } from "./pages/Status";
import { Dashboard } from "./pages/Dashboard";
import { RegionCheck } from "./components/RegionCheck";

export const ROUTES = ["/", "/dashboard", "/connect", "/accounts", "/agents", "/mandate", "/fund", "/statements", "/exit", "/status"] as const;

export function App({ state }: { state: AppState }) {
  return (
    <Routes>
      <Route element={<DashboardShell state={state} />}>
        <Route path="/" element={<Home />} />
        <Route path="/dashboard" element={<Dashboard state={state} />} />
        <Route path="/connect" element={<Connect state={state} />} />
        <Route element={<RegionCheck />}>
          <Route path="/accounts" element={<Accounts state={state} />} />
          <Route path="/agents" element={<Agents state={state} />} />
          <Route path="/mandate" element={<Mandate state={state} />} />
          <Route path="/fund" element={<Fund state={state} />} />
        </Route>
        <Route path="/statements" element={<Statements state={state} />} />
        <Route path="/exit" element={<Exit state={state} />} />
        <Route path="/status" element={<Status state={state} />} />
        <Route path="*" element={<Home />} />
      </Route>
    </Routes>
  );
}
