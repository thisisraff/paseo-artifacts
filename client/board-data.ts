import { z } from "zod";
import { dataLimit, dataRequest, type DataReply, type DataRequest } from "../shared/board-data";
import type { PosterAddress, Snapshot } from "../shared/poster";
import { takeSnapshot } from "./frame";

const refused = "Use a key of 1 to 128 characters and a JSON value under 256 KB.";

// Defines `boardData` before the page's own scripts run. HtmlFrame already limits messages to this
// frame. The page names a key, never a design, a board or a path.
export const dataBridge = `<script>(() => {
  // The page may declare its own, so every global used later is captured now.
  const {JSON,Promise,Error}=globalThis;
  const host=parent, send=host.postMessage.bind(host), waiting=new Map();
  let last=0;
  addEventListener("message",e=>{
    const reply=e.data;
    if(e.source!==host||reply?.type!=="artifact-data")return;
    const call=waiting.get(reply.id);
    if(!call)return;
    waiting.delete(reply.id);
    if("error" in reply)call.reject(new Error(reply.error));
    else call.resolve(JSON.parse(reply.value));
  });
  const ask=(op,more)=>new Promise((resolve,reject)=>{
    let message;
    try{
      message={type:"artifact-data",id:++last,op,...more()};
      // Paseo drops a message over 4 MB without a word, so refuse a large one here.
      const {key="",value=""}=message;
      if(typeof key!=="string"||key.length>256||value.length>${dataLimit})throw new Error(${JSON.stringify(refused)});
    }catch(error){
      // The page may already show this change, so the host must not keep a still of it.
      if(op==="set"||op==="delete")send({type:"artifact-unsaved"},"*");
      throw error;
    }
    send(message,"*");
    waiting.set(message.id,{resolve,reject});
  });
  globalThis.boardData=Object.freeze({
    get:key=>ask("get",()=>({key})),
    set:(key,value)=>ask("set",()=>({key,value:JSON.stringify(value)})),
    delete:key=>ask("delete",()=>({key})),
    list:()=>ask("list",()=>({}))
  });
  document.currentScript.remove();
})()</script>`;

const envelope = z.looseObject({ type: z.literal("artifact-data"), id: z.number() });
const unsavedChange = z.strictObject({ type: z.literal("artifact-unsaved") });
const unavailable = "Saved data isn’t available right now. Check the connection, then try again.";

// One design's requests go one at a time, so the last write wins and a restarted board reads what
// the previous run just wrote.
const queues = new Map<string, Promise<unknown>>();
type Design = { hostId: string; workspaceId: string; key: string };
// After everything already asked for this design, and before anything asked later.
export async function inTurn<T>({ hostId, workspaceId, key }: Design, work: () => Promise<T>) {
  const design = JSON.stringify([hostId, workspaceId, key]);
  const turn = (queues.get(design) ?? Promise.resolve()).then(work);
  const done = turn.catch(() => {});
  queues.set(design, done);
  try {
    return await turn;
  } finally {
    if (queues.get(design) === done) queues.delete(design);
  }
}
type Host = {
  call: (input: {
    source: { workspaceId: string; key: string };
    board: string;
    request: DataRequest;
  }) => Promise<DataReply>;
  save: (still: PosterAddress & Snapshot & { sourceRevision: string; state?: string }) => Promise<unknown>;
  // Other boards of this design may show the data too.
  changed: () => void;
};

// One run of one board: answers its data requests and saves its stills. A still names the exact
// data the run has shown, so the server can tell when it's out of date.
export function liveBoard(
  page: { remembers: boolean; sourceRevision: string },
  { hostId, workspaceId, key, board }: PosterAddress & { hostId: string },
  { call, save, changed }: Host,
) {
  const instance = crypto.randomUUID();
  const snapshot = takeSnapshot(instance);
  const { remembers } = page;
  // Null once the page can differ from the saved data: something else changed it, or a request failed.
  let shown: string | null | undefined;
  let seen = 0;
  let pending = 0;
  let saving = 0;
  let unsaved = false;

  async function ask(request: DataRequest | undefined, affectsPage = false) {
    const reply = await inTurn({ hostId, workspaceId, key }, async (): Promise<DataReply> => {
      if (!request) return { error: refused };
      // A connection error can name the computer or a path. Keep it out of the page.
      return call({ source: { workspaceId, key }, board, request }).catch(() => ({ error: unavailable }));
    });
    if ("error" in reply) {
      if (affectsPage) shown = null;
      return { error: reply.error };
    }
    shown = shown === undefined || shown === reply.before ? reply.after : null;
    if (reply.before !== reply.after) changed();
    return { value: reply.value };
  }
  async function keep(capture: Snapshot) {
    const at = seen;
    if (remembers && shown === undefined) await ask({ op: "list" });
    // That request failed. A still without its data's hash would only replace a valid one.
    if (remembers && shown === undefined) return;
    // The page has had newer data since. Its next still shows that.
    if (shown === null || seen !== at) return;
    const state = remembers ? shown : undefined;
    await save({ workspaceId, key, board, sourceRevision: page.sourceRevision, state, ...capture });
  }
  // A change or its still is on the way. Opening a board isn't a change, so leaving during its
  // opening animation doesn't wait.
  const busy = () =>
    saving > 0 || (remembers && unsaved && shown !== null && (pending > 0 || snapshot.due(seen)));
  return {
    instance,
    remembers,
    busy,
    // Wait for that before closing the page, and for any answer: a page can save what it just read.
    // Each look comes 30 ms later, after any message the page sent on a press or an answer.
    async settled(limit = 2000) {
      const end = Date.now() + limit;
      let last: number;
      do {
        last = seen;
        await new Promise((resolve) => setTimeout(resolve, 30));
      } while ((pending > 0 || seen !== last || busy()) && Date.now() < end);
    },
    receive(message: unknown, active: boolean, answer: (reply: unknown) => void) {
      const parsed = envelope.safeParse(message);
      if (parsed.success) {
        const { type, id, ...body } = parsed.data;
        const writes = body.op === "set" || body.op === "delete";
        unsaved ||= writes;
        pending++;
        const request = dataRequest.safeParse(body).data;
        // A read refused for its key fails the same way every run, so its still stays valid.
        void ask(request, writes || !!request).then((reply) => {
          pending--;
          seen = id;
          answer({ type, id, ...reply });
        });
        return;
      }
      if (unsavedChange.safeParse(message).success) {
        shown = null;
        return;
      }
      // A board still waiting for its data would leave an empty still. Its reply takes another.
      const capture = snapshot(message, active && !pending, seen);
      if (!capture) return;
      unsaved = false;
      saving++;
      // Invalid or late captures leave the last valid still in place.
      void keep(capture)
        .catch(() => {})
        .finally(() => saving--);
    },
  };
}
// A read is on its way, so the page can't show its saved data yet.
export const readsData = (message: unknown) => envelope.safeParse(message).data?.op === "get";
export type LiveBoard = ReturnType<typeof liveBoard>;
