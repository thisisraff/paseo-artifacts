import { useAgent, useWorkspace } from "@getpaseo/plugin/client";
import { useEffect, useLayoutEffect, useState } from "react";

export const arrivalLimit = 10_000;

// Opened before Paseo has heard of it, a new chat shows Paseo's own empty page and the Artifacts
// tab never opens. Resolves true once Paseo knows both, false after the limit, and undefined if
// the form goes away first.
function useArrival() {
  const [made, wait] = useState<{
    workspaceId: string;
    agentId: string;
    done: (known?: boolean) => void;
  }>();
  const workspace = useWorkspace(made?.workspaceId ?? "", (w) => w.id);
  const agent = useAgent(made?.agentId ?? "", (a) => a.id);
  const known = !!workspace && !!agent;
  useEffect(() => {
    if (!made) return;
    if (known) return made.done(true);
    const timer = setTimeout(() => made.done(false), arrivalLimit);
    return () => {
      clearTimeout(timer);
      made.done();
    };
  }, [made, known]);
  return (workspaceId: string, agentId: string) =>
    new Promise<boolean | undefined>((done) => wait({ workspaceId, agentId, done }));
}

type Screen = { arrival: ReturnType<typeof useArrival> };
const screens = new Map<string, Screen>();

// Creating outlives the form that started it. Crossing the phone width puts another form in its
// place, which takes over; with none on screen the person has gone elsewhere and stays there.
export function useOnScreen<T extends object>(visit: string, form: T) {
  const arrival = useArrival();
  useLayoutEffect(() => {
    const here = { ...form, arrival };
    screens.set(visit, here);
    return () => {
      if (screens.get(visit) === here) screens.delete(visit);
    };
  });
  return () => screens.get(visit) as (T & Screen) | undefined;
}

// Undefined when the person left before the chat could open.
export async function arrive(
  form: () => Screen | undefined,
  workspaceId: string,
  agentId: string,
) {
  let known: boolean | undefined;
  for (let here = form(); here && known === undefined; here = form())
    known = await here.arrival(workspaceId, agentId);
  return form() && known;
}
