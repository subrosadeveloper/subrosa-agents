import type { IconName } from "./Icon";

export const routes: { to: string; label: string; icon: IconName }[] = [
  { to: "/",           label: "Home",        icon: "home" },
  { to: "/dashboard",  label: "Dashboard",   icon: "grid" },
  { to: "/connect",    label: "Connect",     icon: "plug" },
  { to: "/accounts",   label: "Accounts",    icon: "wallet" },
  { to: "/agents",     label: "Agent keys",  icon: "key" },
  { to: "/mandate",    label: "Mandate",     icon: "scroll" },
  { to: "/fund",       label: "Funding",     icon: "bank" },
  { to: "/statements", label: "Statements",  icon: "doc" },
  { to: "/status",     label: "Status",      icon: "pulse" },
  { to: "/exit",       label: "Exit",        icon: "logout" },
];

export const pageMeta: Record<string, { crumb: string; title: string }> = {
  "/":           { crumb: "HOME",        title: "Welcome" },
  "/dashboard":  { crumb: "PORTFOLIO",   title: "Portfolio Dashboard" },
  "/connect":    { crumb: "CONNECT",     title: "Connect" },
  "/accounts":   { crumb: "ACCOUNTS",    title: "Strategy accounts" },
  "/agents":     { crumb: "AGENT KEYS",  title: "Approve agent keys" },
  "/mandate":    { crumb: "MANDATE",     title: "Templates and limits" },
  "/fund":       { crumb: "FUNDING",     title: "Funding guide" },
  "/statements": { crumb: "STATEMENTS",  title: "Statements" },
  "/status":     { crumb: "STATUS",      title: "Status" },
  "/exit":       { crumb: "EXIT",        title: "Exit and revoke" },
};

