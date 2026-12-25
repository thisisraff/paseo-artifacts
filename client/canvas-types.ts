import type { Controls } from "../shared/design";
import type { Edit } from "../shared/edit";
import type { CanvasState } from "./workspace";
import type { PluginTheme } from "@getpaseo/plugin";
import type { Artboard } from "../shared/design";

export type Page = Artboard & { sourceIds?: string[]; html: string | null; error: string | null; source?: string };
export type Move = { id: string; x: number; y: number };
export type PosterRef = import("../shared/poster").PosterAddress & { hostId: string };
export type CanvasProps = {
  hostId: string;
  undoAgent: boolean;
  redoAgent: boolean;
  owner?: string;
  changeSource: "agent" | "studio" | "disk";
  replacement?: string;
  chooseReplacement: (id: string) => void;
  workspaceId: string;
  fileKey: string;
  pins: (import("../shared/feedback").Pin & { missing: boolean })[];
  refresh: () => Promise<string | undefined>;
  controls: Controls | null;
  undo: boolean;
  redo: boolean;
  edit: (
    action: Edit,
    revision: string,
  ) => Promise<{ status: "saved" | "conflict" | "failed"; message: string; revision?: string }>;
  picker: React.ReactNode;
  status: React.ReactNode;
  initial?: CanvasState;
  remember: (state: CanvasState) => void;
  boards: Page[];
  // The design's Apps, which its HTML screens can link to. They open outside the canvas.
  apps?: Page[];
  openApp?: (id: string, pin?: number) => void;
  // A pin chosen in another view's list, which opened this one.
  openedPin?: number;
  theme: PluginTheme;
  revision: string;
  save: (move: Move, revision: string) => Promise<void>;
};

export type PickerProps = {
  theme: PluginTheme;
  value: string;
  options: { value: string; label: string; disabled?: boolean; poster?: PosterRef }[];
  onSelect: (value: string) => void;
};
