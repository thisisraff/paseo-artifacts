import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { chunkSize } from "../shared/slide-export";
import type { importSheet } from "../shared/spreadsheet";

type Send = (input: RpcInput<typeof importSheet>) => Promise<RpcOutput<typeof importSheet>>;
type Imported = Extract<RpcOutput<typeof importSheet>, { status: "imported" }>;
export class ImportFailure extends Error {}

function base64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

// The server checks the name and size before any bytes are read or sent.
export async function uploadSheet(
  file: Blob & { name: string },
  workspaceId: string,
  send: Send,
  step: (label: string) => void,
): Promise<Imported & { workspaceId: string }> {
  async function request(input: RpcInput<typeof importSheet>) {
    const response = await send(input);
    if (response.status === "failed") throw new ImportFailure(response.message);
    return response;
  }
  step("Uploading…");
  const start = await request({ action: "start", workspaceId, name: file.name, size: file.size });
  if (start.status !== "ready") throw Error();
  const { ticket } = start;
  // Slice before base64 so each part is a whole quartet and at most one chunk.
  const span = (chunkSize / 4) * 3;
  try {
    for (let offset = 0; ; offset += span) {
      const last = offset + span >= file.size;
      const data = base64(new Uint8Array(await file.slice(offset, offset + span).arrayBuffer()));
      if (last) step("Importing…");
      const result = await request({ action: "part", ticket, offset: (offset / 3) * 4, data, last });
      if (last) {
        if (result.status !== "imported") throw Error();
        return { ...result, workspaceId };
      }
    }
  } catch (error) {
    void send({ action: "cancel", ticket }).catch(() => {});
    throw error;
  }
}

// New artifact's upload as mutation options. React Query swaps in newer options mid-upload, so
// what happens next reads the workspace from the result, not from the form.
export const sheetUpload = (
  workspaceId: string,
  send: Send,
  step: (label: string) => void,
  imported: (workspaceId: string, key: string, open: boolean) => void,
) => ({
  mutationFn: (file: Blob & { name: string }) => uploadSheet(file, workspaceId, send, step),
  retry: false,
  onSuccess: ({ workspaceId, key, warnings }: Awaited<ReturnType<typeof uploadSheet>>) =>
    imported(workspaceId, key, !warnings.length),
});
