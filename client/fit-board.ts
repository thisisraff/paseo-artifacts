import { variables } from "../shared/controls";
import type { Controls } from "../shared/design";
import type { Snapshot } from "../shared/poster";

// HtmlFrame supplies the viewport and CSP. CSS zoom scales layout as well as
// paint so a long page scrolls without a full-size, invisible overflow area.
export function fitBoard(board: Snapshot, paneWidth: number, controls?: Controls) {
  if (!Number.isFinite(paneWidth) || paneWidth <= 0) return null;
  const scale = paneWidth / board.width;
  let tweaks = "";
  if (controls) {
    const vars = variables(board.html);
    for (const name of new Set(["--accent", vars.accent?.name]))
      if (name) tweaks += name + ":" + controls.accent + "!important;";
    for (const name of new Set(["--spacing", vars.spacing?.name]))
      if (name) tweaks += name + ":" + controls.spacing + "px!important;";
  }
  const css = `html:root{${tweaks}width:${board.width}px!important;height:${board.height}px!important;zoom:${scale}!important;overflow-x:clip!important}
body{pointer-events:none!important;interactivity:inert!important}
*,*::before,*::after{animation:none!important;transition:none!important;pointer-events:none!important}`;
  return {
    scale,
    height: Math.ceil((paneWidth * board.height) / board.width),
    html: "<style>" + css + "</style>" + board.html,
  };
}
