import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Pressable, Text, type View } from "react-native";
import { ImportFailure, sheetUpload } from "./sheet-upload.web";
import { importSheet } from "../shared/spreadsheet";
import { steady } from "./steady";
import type { Notice } from "./gallery-create";

function pick() {
  return new Promise<File | undefined>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".csv,.xlsx";
    input.onchange = () => resolve(input.files?.[0]);
    input.oncancel = () => resolve(undefined);
    input.click();
  });
}

// New artifact's Import for spreadsheets. The chosen file stays here for Retry until it
// imports or another is chosen; a reload forgets it.
export function useSheetImport({
  workspaceId,
  theme,
  compact,
  busy,
  imported,
}: {
  // Without an open workspace there is nowhere to put the sheet yet.
  workspaceId?: string;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  busy: boolean;
  // Refreshes the Library; open also closes the form and opens the sheet.
  imported: (workspaceId: string, key: string, open: boolean) => void;
}) {
  const send = useRpc(importSheet);
  const [file, setFile] = useState<File>();
  const [step, setStep] = useState("");
  const field = useRef<View>(null);
  const options = sheetUpload(workspaceId ?? "", send, setStep, (...result) => {
    setFile(undefined);
    imported(...result);
  });
  const upload = useMutation({
    // With warnings the form stays to show them, but the Library lists the sheet now.
    ...options,
    mutationFn: steady(options.mutationFn),
  });
  const pending = upload.isPending;
  async function choose() {
    const chosen = await pick();
    if (!chosen) return;
    // “Choose another file” goes away while this one uploads.
    field.current?.focus();
    setFile(chosen);
    upload.mutate(chosen);
  }
  const { colors: c, fontSize } = theme;
  const text = { color: c.foreground, fontSize: fontSize?.base ?? 14 };
  const retry = upload.isError && file;
  // Not while pending: the dialog would move the focus to Close.
  const disabled = busy || !workspaceId;
  const label = pending ? step : retry ? "Retry import" : "Import .csv or .xlsx…";
  const button = (
    <Pressable
      ref={field}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      aria-busy={pending}
      onPress={() => {
        if (pending) return;
        if (retry) upload.mutate(file);
        else void choose();
      }}
      style={{
        borderColor: c.border,
        borderWidth: 1,
        borderRadius: 9,
        // Wide enough for every label, so a new one moves nothing.
        minWidth: (compact ? 8 : 12.2) * text.fontSize,
        alignItems: "center",
        paddingHorizontal: 12,
        paddingVertical: 9,
        opacity: disabled || pending ? 0.5 : 1,
      }}
    >
      <Text numberOfLines={1} style={text}>
        {compact && !pending && !retry ? "Import file…" : label}
      </Text>
    </Pressable>
  );
  const done = upload.data;
  const notice: Notice | undefined = upload.isError
    ? {
        bad: true,
        text: [
          file?.name,
          upload.error instanceof ImportFailure
            ? upload.error.message
            : "Couldn’t upload this file. Check the connection and retry.",
        ]
          .filter(Boolean)
          .join(" · "),
        action: { label: "Choose another file", press: () => void choose() },
      }
    : done?.warnings.length
      ? {
          text: `Imported “${done.title}”. ${done.warnings.join(" ")}`,
          action: {
            label: "Open spreadsheet",
            press: () => imported(done.workspaceId, done.key, true),
          },
        }
      : undefined;
  return { pending, step, button, notice };
}
