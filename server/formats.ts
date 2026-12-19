import type { StoredFormat as Format } from "../shared/library";
import { listDesigns } from "./designs";
import { designRoot, initialize } from "./store";
import { documentRoot, initializeDocument, listDocuments } from "./documents";
import { initializeSpreadsheet, listSpreadsheets, spreadsheetRoot } from "./spreadsheet";
import { spreadsheetTools } from "./spreadsheet-tools";

type Operations<K extends Format> = {
  list(root: string): Promise<{ key: string; type: K; title: string; broken?: true }[]>;
  root(root: string, create: boolean): Promise<string>;
  initialize(root: string, title: string, project: string, agentId: string): Promise<string>;
  tools: string[];
};

export const operations = {
  design: {
    list: listDesigns,
    root: designRoot,
    initialize,
    tools: [
      "paseo_artifacts_render",
      "paseo_artifacts_read",
      "paseo_artifacts_resolve",
      "paseo_artifacts_patch",
    ],
  },
  document: {
    list: listDocuments,
    root: documentRoot,
    initialize: initializeDocument,
    tools: ["paseo_artifacts_write_document", "paseo_artifacts_read_document"],
  },
  spreadsheet: {
    list: listSpreadsheets,
    root: spreadsheetRoot,
    initialize: initializeSpreadsheet,
    tools: spreadsheetTools.map((tool) => tool.name),
  },
} satisfies { [K in Format]: Operations<K> };
