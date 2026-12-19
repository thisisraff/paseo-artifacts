// @ts-expect-error Only the separately checked web module may use the DOM.
export type BrowserDocument = typeof document;
