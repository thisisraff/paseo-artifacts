import { controlsSchema } from "./design";
import { boardIndex } from "./slides";
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const formatTable = {
  design: {
    label: "Design",
    placeholder: "Describe the screens, layout or illustration…",
    examples: [
      {
        title: "Island escape",
        art: "coast",
        prompt:
          "Design a travel poster for a lighthouse island, with a sailboat at sunset and a ferry schedule.",
      },
      {
        title: "Garden journal",
        art: "garden",
        prompt:
          "Design a plant tracker dashboard with watering reminders, illustrated leaves and a weekly progress chart.",
      },
      {
        title: "Trip checklist",
        art: "list",
        prompt:
          "Design a phone checklist for a weekend trip, with grouped items, a progress bar and an empty state.",
      },
      {
        title: "Café menu",
        art: "letter",
        prompt:
          "Design a one-page menu for a seaside café, with breakfast, lunch and a panel for the daily special.",
      },
    ],
    transformation: {
      label: "Make a design",
      prompt: "Design a poster that illustrates the main idea of this reference.",
    },
    hints: [
      "mockup",
      "prototype",
      "landing page",
      "visual",
      "layout",
      "screen",
      "website",
      "interface",
      "design",
      "poster",
      "illustration",
      "wireframe",
      "draw",
      "dessine",
      "maquette",
    ],
  },
  document: {
    label: "Document",
    placeholder: "What should it say, and who will read it?",
    examples: [
      {
        title: "Weekend packing",
        art: "list",
        prompt:
          "Write a packing checklist for a two-day rail trip, grouped by essentials, clothes and food.",
      },
      {
        title: "Studio dispatch",
        art: "letter",
        prompt:
          "Write a short newsletter about a neighborhood print studio, including a workshop schedule and a welcome note.",
      },
      {
        title: "Harbor guide",
        art: "coast",
        prompt:
          "Write a one-page visitor guide to a small harbor, with opening times, walks and places to eat.",
      },
      {
        title: "Planting notes",
        art: "garden",
        prompt:
          "Write month-by-month planting notes for a balcony garden, with short care tips for each plant.",
      },
    ],
    transformation: {
      label: "Write a summary",
      prompt: "Write a concise summary of this reference with the key details and next steps.",
    },
    hints: [
      "checklist",
      "list",
      "document",
      "markdown",
      "memo",
      "report",
      "notes",
      "proposal",
      "letter",
      "essay",
      "guide",
      "outline",
      "summary",
      "article",
      "brief",
      "write",
      "readme",
      "faq",
      "spec",
      "a plan",
      "liste",
      "rapport",
      "rédige",
    ],
  },
  slides: {
    label: "Slides",
    placeholder: "What story will you tell, and to whom?",
    examples: [
      {
        title: "Coastal route",
        art: "coast",
        prompt: "Create four slides pitching a scenic ferry route, from the first stop to sunset.",
      },
      {
        title: "Community garden",
        art: "garden",
        prompt:
          "Create a short slide deck for neighbors about a shared garden, with speaker notes.",
      },
      {
        title: "Project kickoff",
        art: "list",
        prompt:
          "Create a five-slide kickoff for a library reading week, with goals, a schedule and next steps.",
      },
      {
        title: "Studio update",
        art: "letter",
        prompt:
          "Create four slides with a monthly update from a print studio: highlights, numbers and plans.",
      },
    ],
    transformation: {
      label: "Make slides",
      prompt:
        "Make a six-slide presentation from this reference with a clear story and a closing proposal.",
    },
    hints: ["slides", "slide", "deck", "presentation", "slideshow", "pitch deck", "diaporama"],
  },
  // No transformation yet: a spreadsheet chat has no reader for a referenced artifact.
  spreadsheet: {
    label: "Spreadsheet",
    placeholder: "Which rows, columns and totals should it track?",
    examples: [
      {
        title: "Weekend budget",
        art: "list",
        prompt:
          "Make a budget for a three-day Lisbon trip with date, category, item and amount columns, a daily total and a grand total.",
      },
      {
        title: "Reading log",
        art: "garden",
        prompt:
          "Make a reading log with title, author, pages and finish date for eight books, plus total pages and the average per book.",
      },
      {
        title: "Ferry timetable",
        art: "coast",
        prompt:
          "Make a ferry timetable with route, departure, arrival and duration columns for two summer routes.",
      },
      {
        title: "Invoice tracker",
        art: "letter",
        prompt:
          "Make an invoice tracker with client, date, amount, due date and paid columns, plus the total still owed.",
      },
    ],
    hints: [
      "spreadsheet",
      "budget",
      "excel",
      "xlsx",
      "csv",
      "table",
      "totals",
      "expenses",
      "costs",
      "invoice",
      "ledger",
      "formula",
      "formulas",
      "calculate",
      "tableur",
      "dépenses",
    ],
  },
  app: {
    label: "App",
    placeholder: "What should it do, and with which data?",
    examples: [
      {
        title: "Sales dashboard",
        art: "chart",
        prompt:
          "Make a sales dashboard for a small ferry company, with three totals, bookings per weekday and a weekend filter. Use made-up numbers.",
      },
      {
        title: "Loan calculator",
        art: "letter",
        prompt:
          "Make a loan calculator with amount, interest rate and years, showing the monthly payment and a chart of the balance.",
      },
      {
        title: "Habit tracker",
        art: "garden",
        prompt:
          "Make a habit tracker for one week with four habits to tick off, a streak for each and a progress chart.",
      },
      {
        title: "Kitchen converter",
        art: "list",
        prompt:
          "Make a unit converter for cooking, with grams, cups, spoons, ounces and oven temperatures.",
      },
    ],
    // Auto reads these differently. See suggestFormat.
    hints: [
      "dashboard",
      "dashboards",
      "calculator",
      "converter",
      "tracker",
      "timer",
      "quiz",
      "game",
      "kanban",
      "simulator",
      "estimator",
      "interactive",
      "charts",
      "react",
      "recharts",
      "tableau de bord",
      "calculatrice",
      "convertisseur",
      "simulateur",
    ],
  },
} as const;
export type Format = keyof typeof formatTable;
export const formatKeys = Object.keys(formatTable) as Format[];
export const formats = Object.fromEntries(
  formatKeys.map((key) => [key, formatTable[key].label]),
) as { [K in Format]: (typeof formatTable)[K]["label"] };
export const formatSchema = z.enum(formatKeys);

// Creation choices can share one file format, scanner and workspace editor.
export const storedFormat = (format: Format) => (format === "slides" || format === "app" ? "design" : format);
export type StoredFormat = ReturnType<typeof storedFormat>;
export const storageKeys = [...new Set(formatKeys.map(storedFormat))];
export const storageSchema = z.enum(storageKeys);
// A design is named after its first board, which is also its picture.
export const opensApp = (boards?: readonly { mode?: string }[]) =>
  boards?.[0]?.mode === "component" ? { app: true as const } : {};
export const displayFormat = (item: { type: Format; kind?: "deck"; app?: true }) =>
  item.kind === "deck" ? "slides" : item.app ? "app" : item.type;

export const listArtifacts = defineRpc({
  name: "artifacts.list",
  input: z.object({ workspaceId: z.string().min(1) }).strict(),
  output: z.array(
    z.object({
      key: z.string(),
      type: storageSchema,
      kind: z.literal("deck").optional(),
      // Its own field, because an older Artifacts refuses a kind it doesn't know.
      app: z.literal(true).optional(),
      title: z.string().trim().min(1),
      poster: z.string().optional(),
      // A spreadsheet's first rows and totals as displayed, for its Library card.
      still: z.array(z.array(z.string())).optional(),
      broken: z.literal(true).optional(),
      newer: z.literal(true).optional(),
    }),
  ),
});
export const archivedItem = z.object({
  damage: z.object({
    reason: z.string(),
    bytes: z.number().nonnegative().optional(),
    blocked: z.string().optional(),
  }).optional(),
  still: z.array(z.array(z.string().max(24)).max(4)).max(5).optional(),
  starred: z.boolean().optional(),
  updated: z.boolean().optional(),
  type: storageSchema,
  project: z.string(),
  workspace: z.string(),
  name: z.string(),
  artifactId: z.string().uuid(),
  title: z.string(),
  snapshot: z.string().regex(/^[a-f0-9]{64}$/),
  edited: z.number(),
  kind: z.literal("deck").optional(),
  app: z.literal(true).optional(),
  boards: z.number().optional(),
  excerpt: z.string().max(300).optional(),
});
export type ArchiveItem = z.infer<typeof archivedItem>;
export const listArchived = defineRpc({
  name: "artifacts.archived",
  input: z.object({ includeWarnings: z.boolean().optional() }),
  output: z.union([
    z.array(archivedItem),
    z.object({ items: z.array(archivedItem), warnings: z.array(z.string()) }),
  ]),
});
export const restoreArtifact = defineRpc({
  name: "artifacts.restore",
  input: z.object({ workspaceId: z.string().min(1), item: archivedItem }),
  output: z.object({ key: z.string(), renamed: z.boolean().optional() }),
});

// Keep the snapshot title unchanged. Distinguish its restored copy in both file lists.
export function fileTitle(key: string, title: string) {
  return /^restored-[a-f0-9-]{36}$/.test(key) ? title + " · Restored" : title;
}

const live = z.strictObject({
  workspaceId: z.string().min(1),
  key: z.string().min(1),
  type: storageSchema,
  artifactId: z
    .string()
    .uuid()
    .or(z.string().regex(/^[a-f0-9]{64}$/)),
});
export const source = z.union([live, z.strictObject({ archive: archivedItem })]);
export type LibrarySource = z.infer<typeof source>;
export const startingPoint = z.strictObject({ source, mode: z.enum(["copy", "reference"]) });
export type StartingPoint = z.infer<typeof startingPoint>;
export const inspectArchive = defineRpc({
  name: "artifacts.archive.preview",
  input: z.strictObject({
    item: archivedItem,
    board: boardIndex,
    cover: z.boolean().optional(),
  }),
  output: z.object({
    markdown: z.string().optional(),
    still: z.array(z.array(z.string().max(24)).max(4)).max(5).optional(),
    labels: z.array(z.string()).optional(),
    controls: controlsSchema.optional(),
    capture: z
      .object({ html: z.string().max(512000), width: z.number(), height: z.number(), needsFix: z.literal(true).optional() })
      .nullable()
      .optional(),
  }),
});
export const continueArtifact = defineRpc({
  name: "artifacts.continue",
  input: z.strictObject({ source, workspaceId: z.string().min(1) }),
  output: z.object({ key: z.string(), artifactId: z.string().uuid(), renamed: z.boolean() }),
});
// A broken artifact has no readable ID. Its dialog lists the exact files Delete removes.
export const brokenSource = z.strictObject({ workspaceId: z.string().min(1), key: z.string().min(1), type: storageSchema });
export const prepareRemoval = defineRpc({
  name: "artifacts.delete.prepare",
  input: z.union([z.strictObject({ source }), z.strictObject({ broken: brokenSource })]),
  output: z.object({ ticket: z.string().uuid(), files: z.array(z.string()).optional() }),
});
export const removeArtifact = defineRpc({
  name: "artifacts.delete.confirm",
  input: z.strictObject({ ticket: z.string().uuid(), confirm: z.literal("delete-copy") }),
  output: z.literal(true),
});
