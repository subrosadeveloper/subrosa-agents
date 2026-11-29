import { useCallback, useSyncExternalStore } from "react";
import { clear, currentMasters, derive, sessionVersion, subscribeSession, type Master } from "./session";

export function useDerive(): { derive(): Promise<void>; masters: Master[]; clear(): void } {
  useSyncExternalStore(subscribeSession, sessionVersion, () => 0);
  return { derive: useCallback(() => derive(), []), masters: [...currentMasters()], clear };
}
