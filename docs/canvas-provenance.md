# Design Canvas source

Artifacts adapts the published npm package [paseo-design-canvas 0.5.0](https://www.npmjs.com/package/paseo-design-canvas/v/0.5.0) by 961853266hyt. The source was read from that exact installed release. The [upstream project](https://github.com/961853266hyt/paseo-plugins/tree/main/plugins/design-canvas) may have moved on.

| Upstream file | Adaptation in Artifacts |
| --- | --- |
| `client/canvas.ts` | `client/canvas.web.tsx` adapts world transforms, inverse label scaling, wheel zoom, manual viewport control and pointer capture for artboard drags to React and Paseo HtmlFrame. |
| `client/layout.ts` | `client/layout.ts` retains row grouping, bounds, zoom steps, fit and pointer anchoring. Moved boards reserve their original slots. |
| `client/runtime.ts` | `client/runtime.ts` adapts click interception, wheel and keyboard forwarding to a static script in the sandbox. |
| `shared/runtime-protocol.ts` | `shared/runtime-protocol.ts` validates a narrower message set and resolves declared element links against the current design. |
| `shared/design.ts` | `shared/design.ts` adapts board dimensions, position, variant group, slug, file and uniqueness checks to Artifacts manifests. It also adapts the edit and adjustable value types in `shared/edit.ts` and `shared/design.ts`. |
| `server/html-patch.ts` | `server/html-patch.ts` adapts declaration splitting and named-element source patches. Artifacts uses parse5 source offsets to preserve unrelated markup and edits plain text and CSS translation only. |
| `server/store.ts` | `server/store.ts` adapts checked edits and per-design serialization with Artifacts file boundaries in `server/files.ts`. The content-addressed log and manual history in `server/revisions.ts` are specific to Artifacts. |

Artifacts adapts the numbered comment and per-pin resolution conventions from `server/tools.ts` and the board and element context formatting from `shared/prompts.ts` in that same 0.5.0 release. See `server/creation.ts` and `shared/feedback.ts`. Removable native composer attachments, delivery receipts and revision grouping use Artifacts’ own protocol.

The complete upstream license, including its additional notice, is beside the adaptations in [client](../client/LICENSE.canvas), [shared](../shared/LICENSE.canvas) and [server](../server/LICENSE.canvas). All three directories ship in the npm package. Artifacts owns its manifest, tools and workspace root. The reference plugin is not a runtime dependency.
