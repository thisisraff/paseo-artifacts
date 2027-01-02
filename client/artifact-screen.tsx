import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { useGalleryOpen } from "./gallery-open";
import type { CommentDraft } from "./phone-comments";
import { BoardReader } from "./board-reader";
import { DocumentEditor } from "./document";
import { SpreadsheetEditor } from "./spreadsheet";
import { changeDocument, type DocumentView, type SheetView } from "./workspace";

// Screens have no tab state. Keep pending edits through Back in this registration only.
export function artifactScreen() {
  const comments = new Map<string, CommentDraft[]>();
  const documents = new Map<string, DocumentView>();
  const sheets = new Map<string, SheetView>();
  function Artifact(props: PluginScreenProps) {
    const { workspaceId, type, file, chat } = props.params;
    const [name, published] = useState(file);
    const key = JSON.stringify([props.host.id, workspaceId, type, name]);
    const [drafts, edit] = useState(() => comments.get(key));
    const [doc, update] = useState<DocumentView>(
      () => documents.get(key) ?? { mode: "preview", preview: 0, source: 0 },
    );
    const [sheet, change] = useState<SheetView>(() => sheets.get(key) ?? {});
    useGalleryOpen(
      workspaceId,
      type === "design" ? name : undefined,
      type === "document" ? name : undefined,
      0,
      type === "spreadsheet" ? name : undefined,
      props.host.id,
    );
    const common = { ...props, workspaceId, name, picker: null, listError: false };
    if (type === "document")
      return (
        <DocumentEditor
          {...common}
          view={doc}
          published={published}
          phone
          remember={(patch) => {
            const next = changeDocument(documents.get(key) ?? doc, patch);
            documents.set(key, next);
            update(next);
          }}
        />
      );
    if (type === "spreadsheet")
      return (
        <SpreadsheetEditor
          {...common}
          view={sheet}
          agentId={chat}
          remember={(patch) => {
            const current = sheets.get(key) ?? sheet;
            const next = { ...current, ...(typeof patch === "function" ? patch(current) : patch) };
            sheets.set(key, next);
            change(next);
          }}
        />
      );
    return (
      <BoardReader
        allowComments
        drafts={drafts}
        remember={(value) => {
          if (value.length) comments.set(key, value);
          else comments.delete(key);
          edit(value);
        }}
        chat={chat}
        file={name}
        workspaceId={workspaceId}
        hostId={props.host.id}
        theme={props.theme}
      />
    );
  }
  return (props: PluginScreenProps) => (
    <Artifact key={JSON.stringify([props.host.id, props.params])} {...props} />
  );
}
