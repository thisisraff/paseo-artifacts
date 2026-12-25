import { z } from "zod";

// What the App runtime posts when an App fails. An App can post anything, so this is untrusted text.
export const appError = z.strictObject({
  type: z.literal("app-error"),
  // A crash stopped the App. After an error in a click handler or a promise it still runs.
  kind: z.enum(["error", "crash"]),
  message: z.string().min(1).max(2000),
  line: z.number().int().positive().optional(),
  component: z.string().max(100).optional(),
  details: z.string().max(4000).optional(),
  // The App had something on screen, which the runtime keeps there.
  drawn: z.boolean(),
});
export type AppError = z.infer<typeof appError>;

// "app-started" follows the first render. "app-empty" means nothing was on screen a second later.
export const appSignal = (data: unknown) => (data as { type?: unknown } | null)?.type;

// One per run. Takes the first report of each kind and a crash over an error, so a flood of
// messages costs a comparison each.
export function appReports() {
  let ready = false;
  let worst = 0;
  function receive(data: unknown): AppError | undefined {
    const { type, kind } = (data ?? {}) as { type?: unknown; kind?: unknown };
    if (type === "app-ready") ready = true;
    const rank = kind === "crash" ? 2 : 1;
    if (type !== "app-error" || rank <= worst) return;
    const report = appError.safeParse(data).data;
    if (report) worst = rank;
    return report;
  }
  return {
    receive,
    // Paseo reports script errors too. They matter only if the runtime itself didn't load.
    script: (message: string) =>
      ready || message.includes("ResizeObserver loop")
        ? undefined
        : receive({ type: "app-error", kind: "crash", message: message.slice(0, 2000) || "Script error.", drawn: false }),
  };
}
