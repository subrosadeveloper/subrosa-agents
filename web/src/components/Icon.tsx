import type { JSX } from "react";

export type IconName =
  | "grid" | "pulse" | "bars" | "globe" | "user" | "info"
  | "search" | "bell" | "settings" | "close" | "arrow"
  | "home" | "plug" | "wallet" | "key" | "scroll" | "bank" | "doc" | "logout";

const paths: Record<IconName, JSX.Element> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></>,
  pulse: <path d="M2 12h4l3-8 4 16 3-8h6" />,
  bars: <path d="M5 20v-6M12 20V5M19 20v-9" />,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  bell: <path d="M6 17h12l-1.5-2.5V10a4.5 4.5 0 0 0-9 0v4.5L6 17ZM10 20h4" />,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a8 8 0 0 0 0-6l1-1.5-2-2-1.5 1a8 8 0 0 0-3-1.3L13 3h-2l-.9 2.2a8 8 0 0 0-3 1.3l-1.5-1-2 2L4.6 9a8 8 0 0 0 0 6l-1 1.5 2 2 1.5-1a8 8 0 0 0 3 1.3L11 21h2l.9-2.2a8 8 0 0 0 3-1.3l1.5 1 2-2Z" /></>,
  close: <path d="M5 5l14 14M19 5 5 19" />,
  arrow: <path d="M4 12h15m-6-6 6 6-6 6" />,
  home: <><path d="M3 11 12 3l9 8" /><path d="M5 10v10h14V10" /></>,
  plug: <><path d="M9 7V3M15 7V3M7 7h10v5a5 5 0 0 1-10 0z" /><path d="M12 17v4" /></>,
  wallet: <><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 14h2" /></>,
  key: <><circle cx="8" cy="15" r="4" /><path d="m10.8 12 9.2-9M17 5l3 3M14 8l3 3" /></>,
  scroll: <><path d="M6 3h11a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H7" /><path d="M4 3v15a3 3 0 0 0 3 3" /><path d="M9 7h8M9 11h8M9 15h5" /></>,
  bank: <><path d="M3 10h18L12 3 3 10z" /><path d="M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18" /></>,
  doc: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M8 13h8M8 17h5" /></>,
  logout: <><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l-5-5 5-5M5 12h11" /></>,
};

export function Icon({ name, size = 21 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

