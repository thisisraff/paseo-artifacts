import type { PluginComposer } from "@getpaseo/plugin/client";
import type { PluginAttachmentItem } from "@getpaseo/plugin";
import { newPins, source, type Pin } from "../shared/feedback";

type Composer = Pick<PluginComposer, "attachments" | "addAttachment" | "removeAttachment">;

export function attachedDesign(key: string, composer?: Composer) {
  return composer?.attachments.find((a) =>
    a.item.url.startsWith("paseo-artifacts://design/" + key + "/"),
  );
}

// Read from the attachment itself, so it stays true after a reload or a change made elsewhere.
// Undefined without an attachment, 0 when it holds exactly the unsent pins.
export function pinChange(key: string, composer: Composer | undefined, pins: Pin[]) {
  const held = attachedDesign(key, composer);
  return held && newPins(held.item.text, pins.filter((p) => !p.sent));
}

// Makes an unsent attachment of this design hold its current unsent pins. The last call wins.
// Returns whether the chat now holds an updated attachment.
export function createPinSync() {
  let latest = 0;
  return async function sync({
    key,
    left,
    composer,
    prepare,
  }: {
    key: string;
    left: boolean;
    // A composer is a snapshot, so read it again after waiting.
    composer: () => Composer | undefined;
    prepare: (update: string) => Promise<PluginAttachmentItem>;
  }) {
    const turn = ++latest;
    const held = attachedDesign(key, composer());
    if (!held) return false;
    const remove = () =>
      composer()?.removeAttachment({ sourceId: held.sourceId, itemId: held.item.id });
    if (!left) {
      remove();
      return false;
    }
    let item;
    try {
      item = await prepare(held.item.id);
    } catch (error) {
      if (turn === latest) throw error;
      return false;
    }
    // Sent or removed meanwhile: don't bring it back.
    if (turn !== latest || attachedDesign(key, composer())?.item.id !== held.item.id)
      return false;
    remove();
    composer()?.addAttachment({ sourceId: source.id, item });
    return true;
  };
}
