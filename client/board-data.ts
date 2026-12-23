import { z } from "zod";
import { dataRequest, type DataReply, type DataRequest } from "../shared/board-data";
import type { PosterAddress } from "../shared/poster";

// Defines `boardData` before the page's own scripts run. HtmlFrame already limits messages to this
// frame. The page names a key, never a design, a board or a path.
export const dataBridge = `<script>(() => {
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
    const message={type:"artifact-data",id:++last,op,...more()};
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
const refused = "Use a key of 1 to 128 characters and a JSON value under 256 KB.";
const unavailable = "Saved data isn’t available right now. Check the connection, then try again.";

// One design's requests go one at a time, so the last write wins and a restarted board reads what
// the previous run just wrote.
const queues = new Map<string, Promise<unknown>>();
type Call = (input: {
  source: { workspaceId: string; key: string };
  board: string;
  request: DataRequest;
}) => Promise<DataReply>;
export function relayData(
  message: unknown,
  { hostId, workspaceId, key, board }: PosterAddress & { hostId: string },
  call: Call,
) {
  const parsed = envelope.safeParse(message);
  if (!parsed.success) return;
  const { type, id, ...body } = parsed.data;
  const request = dataRequest.safeParse(body).data;
  const design = JSON.stringify([hostId, workspaceId, key]);
  async function answer(): Promise<DataReply> {
    if (!request) return { error: refused };
    // A connection error can name the computer or a path. Keep it out of the page.
    return call({ source: { workspaceId, key }, board, request }).catch(() => ({ error: unavailable }));
  }
  const current = (queues.get(design) ?? Promise.resolve()).then(answer);
  queues.set(design, current);
  return current.then((reply) => {
    if (queues.get(design) === current) queues.delete(design);
    return { type, id, ...reply };
  });
}
