import { useEffect, useState } from "react";

/** The current time, updated every 30 seconds: enough for snoozes to end on time. */
export function useInboxClock(): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A clock for snoozes: a card whose time has come moves back into the open list.
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return nowMs;
}
