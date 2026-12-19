import { useEffect, useState } from "react";

// A chat's last edit can land just before it ends. Stays true after running goes false until the
// file has been read once more, whether or not that works.
export function useCatchingUp(running: boolean, refetch: () => Promise<unknown>) {
  const [caughtUp, catchUp] = useState(true);
  useEffect(() => {
    if (running) return catchUp(false);
    if (caughtUp) return;
    let current = true;
    const done = () => {
      if (current) catchUp(true);
    };
    refetch().then(done, done);
    return () => void (current = false);
  }, [running, caughtUp, refetch]);
  return running || !caughtUp;
}
