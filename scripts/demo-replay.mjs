// The initial board uses the reviewed Northwind fixture. This script writes the
// chat replies, summaries and revised headline. No model runs during recording.
// Paseo and Artifacts handle both turns, tool calls, pin resolution and history.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { booking, crewQuestion, forRecording } from "./demo.mjs";

const root = process.argv[2];
if (!/\/artifacts-qa-\w{6}$/.test(root) ||
    (await readFile(join(root, ".artifacts-review"), "utf8")) !==
      fileURLToPath(new URL("../", import.meta.url)).slice(0, -1))
  throw Error("Use the disposable demo launcher.");

const { design } = JSON.parse(await readFile(new URL("../fixtures/northwind.json", import.meta.url)));
let host;
let sequence = 0;
async function call(action, args) {
  forRecording(JSON.stringify(args));
  const target = new URL(host.url);
  if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.port === "6767")
    throw Error("Expected QA MCP on loopback.");
  const response = await fetch(target, {
    method: "POST",
    redirect: "error",
    headers: {
      ...Object.fromEntries(host.headers.map(({ name, value }) => [name, value])),
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0", id: ++sequence, method: "tools/call",
      params: { name: "paseo_artifacts_" + action, arguments: args },
    }),
  });
  if (!response.ok) throw Error("QA tool unavailable");
  const body = await response.text();
  const event = body.split("\n").find(line => line.startsWith("data:"));
  const { result } = JSON.parse(event ? event.slice(5) : body);
  if (!result || result.isError) throw Error("Demo tool rejected " + action);
  return result.content[0].text;
}

async function play(prompt) {
  const id = "booking";
  const request = prompt.match(/Artifacts request ([a-f0-9]{24})/)?.[1];
  if (!request) {
    if (prompt.includes(crewQuestion))
      return "Platform checks start at 07:15 and passengers board from 08:00. The first train leaves at 08:15.";
    if (!prompt.includes("Port Azure")) throw Error("Expected Northwind brief");
    await pause(1600);
    await call("render", {
      title: "Seat booking", html: booking(design),
      screen: { id, title: "Booking", width: 1024, height: 648 },
      summary: "Created the Coast Line booking page.",
    });
    return "I made a booking page for the Coast Line with a coastal illustration, travel time and a $28 fare.";
  }
  const { sourceRevision, design: { key } } = JSON.parse(await call("read", { id, request, summary: true }));
  const summary = "Added the 54-minute journey to the headline.";
  await pause(2200);
  await call("patch", {
    id, design: key, baseRevision: sourceRevision, summary,
    ops: [{ find: design.first + "\n" + design.second, replace: "54 minutes.\nOne coast." }],
  });
  await call("resolve", { resolutions: [{ pin: 1, note: summary }] });
  return summary + " I kept the fare and illustration in place.";
}

const send = message => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (id == null) continue;
  let result = {};
  if (method === "initialize")
    result = { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } };
  if (method === "session/new" || method === "session/load") {
    // Real agents take a moment to open a chat and to write. Both loaders need time to be read.
    if (method === "session/load") await pause(1000);
    host = params.mcpServers.find(server => server.name === "paseo");
    result = {
      sessionId: params.sessionId ?? randomUUID(),
      models: { currentModelId: "northwind", availableModels: [{ modelId: "northwind", name: "Northwind" }] },
    };
  }
  if (method === "session/prompt") {
    try {
      const text = forRecording(await play(JSON.stringify(params.prompt)));
      send({ method: "session/update", params: {
        sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
      } });
      result = { stopReason: "end_turn" };
    } catch {
      send({ id, error: { code: -32603, message: "Northwind demo playback failed." } });
      continue;
    }
  }
  send({ id, result });
}
