import { Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import type { AppState } from "./types";
import { Home } from "./pages/Home";
import { Connect } from "./pages/Connect";
import { Accounts } from "./pages/Accounts";
import { Agents } from "./pages/Agents";
import { Mandate } from "./pages/Mandate";
import { Fund } from "./pages/Fund";
import { Statements } from "./pages/Statements";
import { Exit } from "./pages/Exit";
import { Status } from "./pages/Status";

export const ROUTES = ["/", "/connect", "/accounts", "/agents", "/mandate", "/fund", "/statements", "/exit", "/status"] as const;

export function App({ state }: { state: AppState }) {
  return (
    <Layout state={state}>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/connect" element={<Connect state={state} />} />
        <Route path="/accounts" element={<Accounts state={state} />} />
        <Route path="/agents" element={<Agents state={state} />} />
        <Route path="/mandate" element={<Mandate state={state} />} />
        <Route path="/fund" element={<Fund state={state} />} />
        <Route path="/statements" element={<Statements state={state} />} />
        <Route path="/exit" element={<Exit state={state} />} />
        <Route path="/status" element={<Status state={state} />} />
        <Route path="*" element={<Home />} />
      </Routes>
    </Layout>
  );
}
