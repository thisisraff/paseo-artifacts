import { createHash } from "node:crypto";
import {
  defineAgentTool,
  type AgentToolContext,
  type AgentToolDefinition,
  type PluginHookContext,
  type PluginHookResult,
  type PluginServerContext,
  type PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { controlsSchema, screenSchema } from "../shared/design";
import { BoardValidationError, boardProblems } from "./board";
import { argumentBudget, argumentBytes, elementId, elementRange, excerpts } from "./board-patch";
import { boardWarnings } from "./board-diagnostics";
import { opensHint } from "./change-summary";
import type { Consent } from "./consent";
import type { Job } from "./creation";
import { listDesigns } from "./designs";
import { serialize } from "./files";
import { operations } from "./formats";
import { guidance, revisionGuide } from "./guidance";
import { NewerArtifacts } from "./storage-format";
import { createDesign, preview } from "./store";

export const createName = "paseo_artifacts_create";
export const inspectName = "paseo_artifacts_inspect";

// When an ordinary chat should make an artifact. Change the policy here, in one line.
const named = "names what to make (a mockup, logo concepts, diagram or another design) to look at, present or share";
const instead = "even if it's short, not as loose files or a chat answer";
const never = "Questions, commit messages, code and project files such as the README or app screens stay as they are.";
const reach = `If the user doesn't say what kind of thing they want (“something for the meeting”), make nothing: answer in chat and end with “Want this as an artifact?” When the user ${named}, make it with ${createName}, ${instead}. ${never}`;
// The same with automatic creation off. The tool holds to it whatever the agent does.
const askFirst = `When the user ${named}, offer it as an artifact, ${instead}: call ${createName}, which makes nothing yet, ask them, and end your turn. ${never}`;

const designContract = `Each screen is one complete HTML document ending in </body></html>, with inline CSS, system fonts and inline SVG. Give visible elements unique, stable data-art-id attributes: that exact name. Embed a small image as data:image/png;base64 (or jpeg, webp, gif). Nothing may point to a file or a URL. No scripts, event handlers, href, imports or forms. Link screens with <button data-art-id="open" data-art-to="screen-id">. For adjustable values pass controls and use var(--accent) and var(--spacing) from :root on every screen. Only for an explicitly requested interactive prototype set mode interactive and use inline classic scripts.`;
const guides = { design: designContract + "\n" + guidance.design.replace(revisionGuide + "\n", "") };

type Problem = { code: string; screen?: string; line?: number; element?: string; problem: string; fix: string };
class Rejected extends Error {
  constructor(readonly problems: Problem[]) {
    super("Rejected");
  }
}
const reject = (code: string, problem: string, fix: string, at: Partial<Problem> = {}) =>
  new Rejected([{ code, ...at, problem, fix }]);
const reply = (value: object, isError = false) => ({ text: JSON.stringify(value), ...(isError && { isError }) });

async function place({ agent, paseo }: AgentToolContext) {
  const ref = agent.workspaceId && !agent.background ? paseo.workspaces.ref(agent.workspaceId) : null;
  if (!ref || !(await ref.refresh()) || !ref.directory)
    throw reject("no-workspace", "This chat’s workspace isn’t available.", "Tell the user to retry in a chat that belongs to an open workspace.");
  return { root: ref.directory, project: ref.projectId ?? ref.directory };
}
// Known problems go back to the agent whole. Anything else keeps its details in the host's log.
async function answer(run: () => Promise<object>, after: string) {
  try {
    return reply(await run());
  } catch (error) {
    if (!(error instanceof Rejected || error instanceof NewerArtifacts || error instanceof BoardValidationError))
      console.error("Artifacts tool failed", error);
    const { problems } =
      error instanceof Rejected
        ? error
        : error instanceof NewerArtifacts
          ? reject("newer-version", error.message, "Tell the user to update Artifacts on this host.")
          : error instanceof BoardValidationError
            ? reject("invalid-request", "This artifact can’t answer that.", error.message)
            : reject("storage", "Artifacts couldn’t read or write its files.", "Retry once with the same input. If it fails again, tell the user to check the workspace folder and free disk space.");
    return reply({ status: "rejected", problems, next: after }, true);
  }
}
const reference = (key: string) => "design/" + key;
const list = async (root: string) =>
  (await listDesigns(root)).map((item) => ({
    artifact: reference(item.key),
    format: "kind" in item && item.kind === "deck" ? "slides" : "design",
    title: item.title,
    ...("broken" in item && { unreadable: true }),
  }));

const createInput = z.object({
  request: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("Your own short ID for this one artifact. Repeat it on every retry. Use a new one for another artifact."),
  format: z.literal("design"),
  title: z.string().trim().min(1).max(64).describe("Short name, not the brief"),
  screens: z
    .array(screenSchema.extend({ html: z.string().describe("Complete HTML document") }))
    .min(1)
    .max(24),
  controls: controlsSchema.optional().describe("Starting values the user can adjust"),
});

function requireValid(input: z.infer<typeof createInput>) {
  if (argumentBytes(input) > argumentBudget)
    throw reject("too-large", `The input is ${argumentBytes(input)} bytes. One call takes ${argumentBudget}.`, "Simplify the markup or embedded images, or send fewer screens.");
  const problems: Problem[] = [];
  const seen = new Set<string>();
  for (const { id, html, mode } of input.screens) {
    if (seen.has(id))
      problems.push({ code: "duplicate-screen", screen: id, problem: "Two screens share this ID.", fix: "Give every screen its own ID." });
    seen.add(id);
    problems.push(...boardProblems(html, mode).map((problem) => ({ ...problem, screen: id })));
  }
  if (problems.length) throw new Rejected(problems);
}

export function submissionTools(consent: Consent, active: ReadonlyMap<string, Job>) {
  const create = defineAgentTool({
    name: createName,
    description: `Save a new design to the user's Artifacts tab in one call, from any chat. Before the first one in a chat, read ${inspectName} with guide "design". A rejected call saved nothing: fix every listed problem and send it again with the same request. After a timeout, repeat the same call. It never makes a second copy. If an attached brief or Ask names other tools, use those for it. Never write files under artifacts/ yourself.`,
    input: createInput,
    execute: (input, context) =>
      answer(async () => {
        const { agent, paseo, signal } = context;
        const { root, project } = await place(context);
        // The chat and its request name the folder, so a retry finds it even after a restart.
        const suffix = createHash("sha256").update(JSON.stringify([agent.id, input.request])).digest("hex").slice(0, 12);
        return serialize(root, "create:" + suffix, async () => {
          const describe = async (key: string) => {
            const { title, revision, boards } = await preview(root, key, project);
            const warnings = boards.flatMap((board) =>
              board.html ? boardWarnings(board.html, board).map((warning) => ({ screen: board.id, warning })) : [],
            );
            return {
              artifact: reference(key), format: "design", title, revision, screens: boards.map((board) => board.id),
              ...(warnings.length && { warnings }),
              preview: "not checked: the HTML follows the rules, but how it looks hasn’t been verified",
              open: opensHint(title),
            };
          };
          const made = (await listDesigns(root)).find(({ key }) => key.endsWith("-" + suffix))?.key;
          if (made)
            return {
              status: "saved", repeated: true, ...(await describe(made)),
              note: "An earlier call with this request made this artifact. This call changed nothing. For a different artifact use a new request.",
            };
          const brief = active.get(agent.id);
          if (brief?.working && !brief.revising && !brief.published)
            throw reject(
              "brief-waiting",
              "The user’s attached brief already has an empty artifact waiting.",
              `Finish it with ${operations[brief.format === "document" || brief.format === "spreadsheet" ? brief.format : "design"].tools[0]} first. Use ${createName} only for a separate artifact.`,
            );
          requireValid(input);
          const ask = await consent.ask(input.title, createName, context);
          if (ask) return { status: "needs-approval", next: ask };
          if (signal?.aborted)
            throw reject("cancelled", "The call was cancelled before anything was saved.", "Send it again with the same request if the user still wants it.");
          const key = await createDesign(root, project, suffix, { ...input, owner: agent.id }).catch((error) => {
            // Paseo stopped halfway through an earlier call. Its folder has no design in it.
            if (error.code !== "EEXIST") throw error;
            throw reject("interrupted", "An earlier call with this request was interrupted and left an unusable folder.", "Send it again with a new request.");
          });
          // Shows its card in this chat. A chat with a brief or an Ask keeps the design it works on.
          if (agent.metadata["paseo-artifacts.enabled"] !== true)
            await paseo.agents
              .ref(agent.id)
              .setMetadata({
                "paseo-artifacts.latest": {
                  format: "design", agentId: agent.id, workspaceId: agent.workspaceId, key,
                  rootId: createHash("sha256").update(root).digest("hex"),
                },
              })
              .catch(() => {});
          return { status: "saved", ...(await describe(key)) };
        });
      }, "Nothing was saved."),
  });
  const inspect = defineAgentTool({
    name: inspectName,
    description:
      "Read artifacts in this workspace. Without input it lists them with their artifact IDs. With guide it returns how to make that format. With artifact it returns the title, revision and screens. Add screen for its HTML, or screen with element (a data-art-id) or find (exact text) for only that part.",
    input: z.object({
      guide: z.enum(["design"]).optional(),
      artifact: z.string().max(200).optional().describe("Artifact ID such as design/logo-concepts-1a2b3c4d5e6f"),
      screen: z.string().max(120).optional(),
      element: elementId.optional(),
      find: z.string().min(1).max(512).optional(),
    }),
    execute: (input, context) =>
      answer(async () => {
        if (input.guide) return { guide: guides[input.guide] };
        const { root, project } = await place(context);
        const artifacts = await list(root);
        if (!input.artifact) return { artifacts };
        const item = artifacts.find(({ artifact }) => artifact === input.artifact);
        if (!item)
          throw reject(
            "unknown-artifact",
            `This workspace has no artifact ${JSON.stringify(input.artifact)}.`,
            artifacts.length
              ? "Use one of: " + artifacts.slice(0, 50).map(({ artifact, title }) => `${artifact} (${JSON.stringify(title)})`).join(", ") + "."
              : `There are none yet. Make one with ${createName}.`,
          );
        const { title, revision, controls, boards } = await preview(root, item.artifact.slice(reference("").length), project);
        const head = { artifact: item.artifact, format: item.format, title, revision };
        const saved = boards.filter((board) => board.html || board.error);
        if (input.screen === undefined)
          return {
            ...head, controls,
            screens: saved.map(({ id, title, width, height, mode, group, notes, html, error }) => ({
              id, title, width, height, mode, group, notes, ...(html ? { bytes: Buffer.byteLength(html) } : { error }),
            })),
          };
        const board = saved.find(({ id }) => id === input.screen);
        if (!board)
          throw reject("unknown-screen", `${JSON.stringify(title)} has no screen ${JSON.stringify(input.screen)}.`, "Use one of: " + saved.map(({ id }) => id).join(", ") + ".");
        const { html } = board;
        if (!html) throw reject("unreadable-screen", board.error ?? "This screen can’t be read.", "Tell the user. Don’t repair the file directly.", { screen: board.id });
        const part = { ...head, screen: board.id };
        if (input.element) {
          const { startOffset, endOffset } = elementRange(html, input.element);
          return { ...part, outerHTML: html.slice(startOffset, endOffset) };
        }
        if (input.find) return { ...part, ...excerpts(html, input.find) };
        return { ...part, html };
      }, "Nothing changed."),
  });
  return [create, inspect];
}

type Open = (
  payload: { request: PluginSessionOpenRequest },
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.open.before">>;
// Rides on the one Artifacts open hook, so these tools are there before anyone chooses an artifact.
export function withSubmissionTools(server: PluginServerContext, consent: Consent, active: ReadonlyMap<string, Job>) {
  const tools: AgentToolDefinition[] = submissionTools(consent, active);
  const addHook = (name: string, handler: Open) =>
    server.addHook(
      name as "agent.open.before",
      name === "agent.open.before"
        ? async (payload, context) => offer(payload.request, await handler(payload, context))
        : name === "agent.turn.after"
          ? async (payload, context) => {
              try {
                return await handler(payload, context);
              } finally {
                consent.turnEnded((payload as unknown as { agent: { id: string } }).agent.id);
              }
            }
          : handler,
    );
  async function offer(request: PluginSessionOpenRequest, result: PluginHookResult<"agent.open.before">) {
    const { capabilities } = request;
    if (request.purpose !== "interactive" || request.background || !request.workspaceId || !capabilities.tools) return result;
    const offered = tools.filter((tool) => !capabilities.disabledTools.includes(tool.name));
    if (!offered.length) return result;
    const base = result ?? request;
    // A chat with a brief or an Ask has its own instructions.
    const policy =
      request.metadata?.["paseo-artifacts.enabled"] !== true && offered.some((tool) => tool.name === createName)
        ? (await consent.automatic()) ? reach : askFirst
        : undefined;
    return {
      ...base,
      tools: [
        ...base.tools,
        ...offered.map((tool) =>
          policy && !capabilities.appendSystemPrompt && tool.name === createName
            ? { ...tool, description: tool.description + " " + policy }
            : tool,
        ),
      ],
      ...(policy && capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(base.appendSystemPrompt ?? []), policy] }
        : {}),
    };
  }
  return Object.assign(Object.create(server), { addHook }) as PluginServerContext;
}
