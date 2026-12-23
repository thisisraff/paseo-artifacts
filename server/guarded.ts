import { ChangedDesign } from "./files";
import type { StoredFormat } from "../shared/library";
import { afterRead, afterWrite, remember, seen, unseen, type Saw } from "./seen";
import { adapters, inspectName, type Change, type Place } from "./submission-formats";
import { InvalidChanges } from "./store";

// Every agent tool reads and changes artifacts through here, so none of them can write over content
// its chat hasn't seen.
const address = ({ root }: Place, type: StoredFormat, key: string) => root + "\n" + type + "/" + key;
// Without this record the agent has to read again, so a failure here never fails the call.
async function note(agentId: string, at: string, change: Parameters<typeof remember>[2]) {
  await remember(agentId, at, change).catch((error) => console.error("Artifacts couldn’t record a read", error));
}
export const noteRead = (agentId: string, place: Place, type: StoredFormat, key: string, saw: Saw[]) =>
  note(agentId, address(place, type, key), (known) => afterRead(known, saw));
export async function noteCreated(agentId: string, place: Place, type: StoredFormat, key: string, revision: string) {
  const now = await adapters[type].contents(place, key).catch(() => undefined);
  if (now?.revision === revision)
    await note(agentId, address(place, type, key), () => afterWrite({}, {}, now.parts, Object.keys(now.parts)));
}

// For the tools of a brief or an Ask, which answer in text and read with a tool of their own.
export const readFirst = ({ problems }: InvalidChanges, how: string) =>
  problems.map(({ code, problem }) => `${code}: ${problem}`).join("\n") +
  `\nNothing was saved. ${how}, keep what others changed and send your changes again.`;

export async function guarded<T extends { revision: string }>(
  agentId: string, place: Place, type: StoredFormat, key: string,
  // Undefined when `save` checks its own, narrower revision.
  revision: string | undefined,
  changes: Change[], save: () => Promise<T>,
) {
  const adapter = adapters[type];
  const at = address(place, type, key);
  const before = await adapter.contents(place, key);
  // Such changes can go on a newer revision. `save` decides that, with the file locked.
  const merges = adapter.merges?.(changes);
  const stale = revision !== undefined && before.revision !== revision;
  if (stale && !merges) throw new ChangedDesign();
  const skipped = unseen(await seen(agentId, at), before.parts, adapter.needs(changes, before.parts));
  if (skipped.size && stale) throw new ChangedDesign();
  if (skipped.size)
    throw new InvalidChanges(
      [...new Set(skipped.values())].flatMap((why) =>
        adapter.where([...skipped.keys()].filter((part) => skipped.get(part) === why)).map(({ what, how, ...where }) => ({
          code: "read-first", ...where, problem: `${what}: ${why}, so this could write over someone’s edit.`,
          fix: `${how} (${inspectName}), keep what others changed and send your changes again.`,
        })),
      ),
    );
  const saved = await save();
  const after = await adapter.contents(place, key).catch(() => undefined);
  // Someone may have saved in between. Then this chat hasn't seen what is there now.
  if (after?.revision === saved.revision) {
    const { wrote, moved } = adapter.wrote(changes, before.parts);
    // A merge may include edits saved since `before`. They aren't this chat's, so it learns only what it wrote.
    await note(agentId, at, (known) => afterWrite(known, merges ? after.parts : before.parts, after.parts, wrote, moved));
  }
  return saved;
}
