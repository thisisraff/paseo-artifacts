import type { Controls } from "../shared/design";
export const targetGuide =
  "If the user names a different design than the attached one, do not patch the attached one. Call paseo_artifacts_read with design set to the exact name the user gave for instructions on how to open it. Never infer a design from matching board text. A rename of this same artifact is not a different design: if the user refers to its previous name and read succeeds, continue the requested edit using the returned key.";
export const tellRemoved = "When a change drops a line, name or fact that was there, even to shorten it, end your reply with what you left out. The user may have added it.";
// How an interactive page works and keeps what a person enters, for every tool that takes one.
export const remembering =
  'A request to remember, save or track what a person enters counts as an interactive prototype. A static page can’t remember anything, so never say it does. No dependencies, links, navigation, frames, browser storage, network or messaging. To remember what a person enters, use the built-in boardData, which returns promises and stores JSON: const done = (await boardData.get("done")) ?? []; await boardData.set("done", done). It also has delete(key) and list(). Show an error if saving fails.';
export const slideGuide =
  'For a deck read id with summary:true. For speaker notes or order, patch design and id with deckRevision (not sourceRevision) as baseRevision and a single op {op:"notes",text:"plain text up to 2000 characters"} or {op:"moveSlide",to:1} (one-based position).';
export const revisionGuide =
  "These tools only access the attached design. For any named design, first call paseo_artifacts_read with design set to the user's exact name, omitting id. " +
  targetGuide +
  " After saving, tell the user which design and workspace you changed. For EVERY edit to an existing board first use paseo_artifacts_read with id and summary:true, element (a source data-art-id), or find (visible text). For HTML use paseo_artifacts_patch with design (the user’s exact requested name, or the attached key when unnamed), id, sourceRevision as baseRevision, and ops. Do not resend the board. Preserve every pinned data-art-id. Use render only for new boards or complete rewrites that fit. Never send over 101376 UTF-8 bytes of JSON arguments including escapes.";

const appRules =
  "Its default export must be a component. React 19, recharts and Tailwind classes are available and nothing else: import only from react, recharts and artifacts. Draw charts with recharts and set isAnimationActive={false} on every series. Put sample data in the file. Keep whatever the person adds, ticks or scores with useBoardData, or it is gone when the App closes: import { useBoardData } from \"artifacts\"; const [items, setItems, status] = useBoardData(\"items\", []); setItems((items) => [...items, item]). It saves plain JSON, so no Map or Set, and null reads back as the initial value. Show status.message near the top whenever it isn't empty. No CSS files, network or other storage. Never pass controls. Give every card, chart, KPI and control its own stable data-art-id, including each repeated item, so the user can pin feedback on it. If a save is refused, nothing changed: fix the named line and send it again. When an error says something is undefined or not defined, find every use of that name and fix them all, not just the reported line.";
const appGuide =
  "An App is one TypeScript React file. Render it with screen.mode component and source instead of html. " + appRules + " To edit, read with find, then patch with find and replace. Apps have no element patches.";
// Sent with a read, only for a design that has saved values. Agents can't see otherwise why their CSS has no effect.
export const savedStyle = (controls: Controls | null | undefined) =>
  controls ? {
    controls,
    controlsNote: "On every static screen these saved values replace --accent and --spacing, or the closest named variables. To change one, set that variable to a six-digit hex color or to 0px to 96px. The saved value follows on all static screens. For one screen only, or if the variable already has the value you want, write the value without the variable.",
  } : {};
const appCraft = `Make it work, not just look right: every control does something, and totals are computed from the data. The App opens in a panel about 480px wide and can grow to a full window, so stack cards by default and add columns at sm: and lg:. Numbers must fit their card. Use one accent on neutrals, 4.5:1 text contrast, 16px body text, labelled axes and controls of at least 40px. Put the most useful number or control first. Use specific plausible content.`;

// The same for the tools of any chat, which take a source without a mode.
export const chatApp = (inspect: string, revise: string) =>
  `An App is one TypeScript React file. Send it as a screen with id, title and source. Leave out html and mode. ${appRules} To edit, read it with ${inspect} and find, then change it with ${revise} and op replace. For a rewrite send op screen with the same id and the whole new source.\n${appCraft}`;

// Only for the tools of a brief or an Ask.
export const addApp =
  "\nA Design brief means HTML screens. Later, add an App as a new screen when the user asks for one, or for something that has to work with data or input such as a dashboard, calculator or tracker. Mockups and page layouts stay static HTML, and a clickable prototype of a page stays interactive HTML. " + appGuide;

// Keep visual and editorial direction separate from tool contracts and edit targeting.
export const guidance = {
  design: revisionGuide + "\n" + `Choose the audience, one focal action and a visual direction. Default desktop 1200×800, 12-column grid with 64px margins and 24px gutters. Mobile 390×844, 20px margins and 44px touch targets. Size screen.height for the full page, including the last row and padding. Keep intentional whitespace.
Use gaps of 4, 8, 12, 16, 24, 32, 48, 64 or 96px. Group related items tightly. Use one or two system families, weights 400/600, up to five sizes from 12, 14, 16, 20, 28, 40, 56px. Body 16px at 1.5 line height, tables 14px with tabular numbers. Emphasize the primary action with one accent on neutrals. Aim for 4.5:1 text contrast. Keep corners, borders and inline SVG icons consistent. Use specific plausible copy. Label chart axes and check totals and fit.
Before rendering variants, plan a distinct layout structure for each. Keep content fixed. Use a split layout at most once. Mirroring it still counts as the same structure. For three takes, default to a narrow single column with no side panels, one split with a preview, then stacked full-width bands with inline actions. Vary hierarchy or density too. Keep the primary action visible. Use distinct screen.id values, titles naming each layout and one shared group. For linked steps keep navigation, margins and controls aligned.` + addApp,

  app: revisionGuide + "\n" + `Treat every request in any language as work on the linked App. ` + appGuide + `
${appCraft}`,

  slides: revisionGuide + " " + slideGuide + "\n" + `Build in story order with one takeaway per slide. Follow the requested count, otherwise aim for 8–12 for a full deck. Open with the point, support it with evidence, close with an ask or next step. For pitches cover problem, solution, product, market, traction, business model, team and ask. Label estimates and examples. Never invent actual results. Check numbers and read claim titles in sequence.
On each new render include screen.notes with 2–4 spoken sentences adding detail or a transition unless declined. Keep notes out of HTML. Limit each slide to 35 words beyond the title and four one-line bullets. Cut before shrinking. Use 120px side and 96px vertical margins at 1920×1080, aligned titles 64–88px, body text 36px or larger and labels at least 24px. Keep one family, strong contrast and one accent. Vary at least four layouts across a deck such as statement, big number, comparison, diagram and directly labelled chart. Avoid app chrome and fixed slide numbers.`,

  document: `Write a ready-to-send document. Start with one # title and the answer or purpose in the first paragraph. No chat preamble or closing offer. Use descriptive sentence-case ## sections and ### subsections. Keep paragraphs focused and short, instructions direct, bullets parallel and at most two lines each. Number steps. Use comparison tables with up to five short columns and units in headers. Mark commands and paths as code and name the language on fences. Show a flow or structure as a \`\`\`mermaid block and a drawing as a \`\`\`svg block with a viewBox and a <title>. Start both at the left margin, outside lists. They render as pictures.
For a README give purpose, installation, runnable example, usage, configuration and license if known. Proposals cover problem, recommendation, evidence, costs, risks and decision. Keep one-pagers under 400 words. Lead meeting notes with decisions, owners and dates. Plans need scope, milestones and open questions. For a how-to give prerequisites, steps and a success check. Label assumptions, check facts and preserve unrelated wording on edits.
Keep estimates in one budget table and leave amounts out of the opening. Verify quantity × unit price for each row, sum the rows before writing totals, and check dates, weekdays and durations.`,
};
