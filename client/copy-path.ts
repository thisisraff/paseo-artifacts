import { copyText } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";

// Copy path for an export notice. The label says Copied or Couldn’t copy for two seconds;
// the path itself stays on screen and selectable either way.
export function useCopyPath() {
  const [state, setState] = useState<"copy" | "copied" | "failed">("copy");
  useEffect(() => {
    if (state === "copy") return;
    const timer = setTimeout(() => setState("copy"), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  return {
    label: { copy: "Copy path", copied: "Copied", failed: "Couldn’t copy" }[state],
    copy: (path: string) => void copyText(path).then(() => setState("copied"), () => setState("failed")),
  };
}
