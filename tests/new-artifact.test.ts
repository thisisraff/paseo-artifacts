import { test } from "node:test";
import assert from "node:assert/strict";
import { formatSchema, formatKeys, formatTable } from "../shared/library";
import {
  chooseProject,
  destinations,
  DispatchFailure,
  retarget,
  startIn,
  submitBrief,
  suggestFormat,
  type BriefState,
} from "../shared/new-artifact";

test("each registered format supplies its own Auto hints and a manual choice always wins", () => {
  for (const format of formatKeys) {
    const phrase = formatTable[format].hints[0];
    assert.equal(suggestFormat(phrase.toUpperCase()), format);
    for (const choice of formatKeys) assert.equal(suggestFormat(phrase, choice), choice);
  }
  assert.equal(suggestFormat("parking checklist"), "document");
  assert.equal(suggestFormat("Create a landing page"), formatSchema.enum.design);
});

test("Auto picks App for something that works, unless the brief names another kind", () => {
  const expected: Record<string, string[]> = {
    app: [
      "A sales dashboard with three charts", "Loan calculator with a table of payments",
      "habit tracker", "A budget tracker with charts", "unit converter for cooking",
      "An interactive tool to compare ferry prices", "A dashboard with a list of notes",
      "a React component for a price picker", "un tableau de bord des ventes",
      "A habit tracker", "A unit converter", "A tip calculator", "A currency converter", "A mood tracker",
      "A calculator page for mortgage payments", "Mortgage calculator with a spreadsheet-like table",
      "An interactive timeline of the project", "A dashboard for our support tickets",
      // Another kind that only describes the App.
      "Interactive dashboard with a nice design", "Build a dashboard from this CSV data",
      "A dashboard on one screen", "A sales dashboard, report style", "Dashboard for our letter delivery",
      // "App" and "tool" when they are what to make.
      "A to-do app", "a timer app", "A React app for split bills", "Build me an app that splits a bill",
      "Create a tool to rename photos", "I need a small packing list app", "a unit converter tool",
      "Make an app that turns notes into a checklist",
    ],
    design: [
      "A mockup of a sales dashboard", "Wireframe for a loan calculator", "Design a habit tracker",
      "An interactive prototype of our landing page", "Onboarding screens for a travel app",
      "A page about our Q3 numbers", "A project timeline",
      "A dashboard mockup for our support tickets", "Mock up an analytics dashboard",
      "High-fidelity dashboard screen for a fintech", "Clickable prototype of the settings page",
      // Made for an app or a tool, not one itself.
      "App icon for a meditation app", "Settings page for a mobile app", "An onboarding flow for a fitness app",
      "Pricing page for our analytics tool", "A login form for our app", "Homepage for an AI tool",
      "Redesign the checkout of our food delivery app", "Empty state for our budgeting tool",
      "A landing page for our booking app", "Create an app logo", "Homepage with an interactive map",
    ],
    document: [
      "A report on our sales dashboard", "Write a guide to the booking app",
      "A README for our CLI tool", "Release notes for the app", "Release notes for version 2 of the app",
      "An FAQ for our app", "Checklist for the app launch", "A plan for launching the app",
      "Meeting notes about the dashboard", "Write a spec for a habit tracker",
    ],
    slides: ["Slides about our new dashboard", "A pitch deck for our app", "Slides with charts about Q3"],
    spreadsheet: [
      "A spreadsheet with charts of Q3 sales", "Invoice table with a total calculator", "A budget tracker",
      "Invoice tracker with client, date and amount", "A spreadsheet for our loan calculator"],
  };
  for (const [format, briefs] of Object.entries(expected))
    for (const brief of briefs) assert.equal(suggestFormat(brief), format, brief);
  for (const { prompt } of formatTable.app.examples) assert.equal(suggestFormat(prompt), "app", prompt);
});

test("a brief for something about an app isn't an App, whatever it asks for", () => {
  const app = [
    "I want to build a dashboard with a clean design",
    "I'd like a loan calculator with a printable report",
    "Can you make a dashboard for my running data?",
    "Make me a mortgage calculator. It should have a design like Stripe.",
    "For our sales team, make a dashboard with a screen per region",
    "Help me create a savings calculator", "A small web app to split restaurant bills",
    "Make a color contrast checker tool", "An app for tracking my reading",
    "Build an interactive map of our ferry routes", "I need a tool for comparing phone plans",
    "Please create a carbon footprint calculator with a guide to the numbers",
    "Turn this CSV into a dashboard", "Dashboard: revenue, churn, signups",
    "A weather dashboard using made-up data", "Eine interaktive Karte / an interactive quiz",
    "Let's build a pace calculator for runners",
    "One dashboard showing orders and a report of refunds", "A Pomodoro timer",
    "A quiz about European capitals", "A memory game for kids", "A kanban board for our team",
    "I'd love to have a timer for my workouts", "A trivia quiz for our game night",
    "Turn my notes into a quiz", "Something with interactive charts",
    "I run a bakery. Build me a dashboard of daily orders", "For kids, make a memory game",
  ];
  const other = [
    "Press release for our calculator app", "Privacy policy for a habit tracker",
    "Email announcing our new dashboard", "Newsletter about our dashboard",
    "Test plan for the loan calculator", "Blog post on building a React app",
    "Roadmap for our analytics dashboard", "User interview questions for a mood tracker",
    "Job description for a React developer", "A tutorial on making charts in Excel",
    "Requirements for a budget calculator", "How to use the new tracker",
    "A changelog for our converter", "Flyer for our React meetup",
    "Business card for a dashboard company", "Hero section for a habit tracker",
    "Onboarding for a unit converter app", "Sign-up flow for our tracker",
    "Empty state for a dashboard", "Navigation bar for a dashboard",
    "Sidebar for our analytics dashboard", "App store screenshots for a tracker",
    "Splash art for a tool company", "Three color palettes for a dashboard",
    "Icons for a dashboard", "Table component for a dashboard",
    "Slide deck pitching a loan calculator", "Budget with charts per month",
    "Excel sheet for a loan calculator", "Poster for a quiz night", "Quiz night poster",
    "Game night invitation", "Box art for a memory game", "Write a guide to kanban",
    "For our dashboard launch, a press release", "Turn this dashboard into a poster",
    "I want to write a report about our dashboard",
    "Flyer for our dashboard. I need a version with charts", "Game plan for Q3",
  ];
  const wrong = (briefs: string[], isApp: boolean) => briefs.filter((brief) => (suggestFormat(brief) === "app") !== isApp);
  assert.deepEqual([wrong(app, true), wrong(other, false)], [[], []]);
});

test("only Create sends, destination switches preserve input and clear incompatible chat, failed requests can retry", async () => {
  const initial: BriefState = {
    key: "press-0123456789",
    brief: "A packing list",
    workspaceId: "studio",
    agentId: "existing",
  };
  assert.deepEqual(retarget(initial, "studio"), initial);
  const next = retarget(initial, "sandbox");
  assert.equal(next.brief, initial.brief);
  assert.equal(next.agentId, undefined);
  assert.equal(next.workspaceId, "sandbox");
  const sent: unknown[] = [];
  const model = { provider: "codex", id: "small", modeId: "auto-review", thinkingOptionId: "low" };
  const send = async (input: unknown) => {
    sent.push(input);
    return sent.length === 1
      ? { status: "failed" as const, reason: "Check the connection" }
      : { status: "created" as const, key: "map", agentId: "existing" };
  };
  assert.deepEqual(sent, []);
  await assert.rejects(submitBrief(initial, model, send), /connection/);
  assert.deepEqual(initial, {
    key: "press-0123456789",
    brief: "A packing list",
    workspaceId: "studio",
    agentId: "existing",
  });
  await submitBrief(initial, model, send);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[0], { ...initial, format: "document", model: undefined });
  await submitBrief(next, model, send);
  assert.deepEqual(sent[2], { ...next, format: "document", model });
});

test("examples stay editable and Restore returns the draft before the first example", async () => {
  const { tryExample, restoreDraft } = await import("../shared/new-artifact");
  const initial: BriefState = { workspaceId: "studio", brief: "Keep my words", choice: "document" };
  const first = tryExample(initial, formatSchema.enum.design, formatTable.design.examples[0].prompt);
  assert.equal(first.choice, formatSchema.enum.design);
  const second = tryExample(
    { ...first, brief: "Edited" },
    "document",
    formatTable.document.examples[0].prompt,
  );
  assert.equal(restoreDraft(second).brief, initial.brief);
  assert.equal(restoreDraft(second).choice, initial.choice);
});
test("retargeting preserves a reachable source, clears a missing one with notice, never loses text", () => {
  const card = {
    id: "studio",
    type: "document" as const,
    artifactId: "id",
    key: "a.md",
    title: "Trip",
    label: "Trip",
    edited: 1,
  };
  const initial: BriefState = {
    workspaceId: "studio",
    agentId: "a",
    brief: "Keep",
    attachment: { card, mode: "reference" },
  };
  assert.deepEqual(retarget(initial, "new", true).attachment, initial.attachment);
  const missing = retarget(initial, "new", false);
  assert.equal(missing.attachment, undefined);
  assert.ok(missing.notice);
  assert.equal(missing.brief, "Keep");
  assert.equal(missing.agentId, undefined);
});

test("a rejected copy keeps the chip and retry sends the same source and destination", async () => {
  const card = {
    id: "studio",
    type: "document" as const,
    artifactId: "id",
    key: "a.md",
    title: "Trip",
    label: "Trip",
    edited: 1,
  };
  const draft: BriefState = {
    key: "press-0123456789",
    workspaceId: "sandbox",
    agentId: "a",
    brief: "Keep",
    choice: formatSchema.enum.design,
    attachment: { card, mode: "copy" },
  };
  const sent: unknown[] = [];
  const create = async (input: unknown) => {
    sent.push(input);
    return sent.length === 1
      ? { status: "failed" as const, reason: "Offline" }
      : { status: "created" as const, key: "b.md", agentId: "a" };
  };
  await assert.rejects(submitBrief(draft, undefined, create), /Offline/);
  assert.equal(draft.attachment?.card, card);
  const result = await submitBrief(draft, undefined, create);
  assert.equal(result.format, card.type);
  assert.deepEqual(sent[0], sent[1]);
  assert.deepEqual(sent[1], {
    key: "press-0123456789",
    workspaceId: "sandbox",
    agentId: "a",
    brief: "Keep",
    format: "document",
    model: undefined,
    start: {
      mode: "copy",
      source: { workspaceId: "studio", type: "document", key: "a.md", artifactId: "id" },
    },
  });
});

test("a new workspace keeps its key through failures and edits, and an archived one starts again once", async () => {
  const open: BriefState = { brief: "A ferry page", workspaceId: "studio", agentId: "chat" };
  const fresh = startIn(open, "ferry");
  assert.equal(fresh.workspaceId, undefined);
  assert.equal(fresh.agentId, undefined);
  assert.equal(fresh.brief, open.brief);
  assert.deepEqual(startIn(fresh, "ferry"), fresh);
  assert.notEqual(startIn(fresh, "plain").newWorkspace?.key, fresh.newWorkspace?.key);
  assert.equal(retarget(fresh, "studio").newWorkspace, undefined);
  const sent: { workspaceId?: string; newWorkspace?: { key: string } }[] = [];
  const kept: unknown[] = [];
  const replies = [
    () => Promise.reject(Error("connection lost")),
    async () => ({ status: "failed" as const, reason: "Not signed in", workspaceId: "w1" }),
    async () => ({ status: "failed" as const, reason: "Archived", archived: true }),
    async () => ({ status: "created" as const, key: "page", agentId: "a", workspaceId: "w2" }),
  ];
  const send = (input: (typeof sent)[number]) => {
    sent.push(input);
    return replies[sent.length - 1]();
  };
  const submit = (state: BriefState) => submitBrief(state, undefined, send, (next) => kept.push(next));
  await assert.rejects(submit(fresh), /connection lost/);
  await assert.rejects(
    submit({ ...fresh, brief: "A bigger ferry page" }),
    (error) => error instanceof DispatchFailure && error.workspaceId === "w1",
  );
  assert.deepEqual(kept, []);
  const result = await submit(fresh);
  assert.equal(result.workspaceId, "w2");
  const keys = sent.map((input) => input.newWorkspace?.key);
  assert.deepEqual(keys.slice(0, 3), Array(3).fill(fresh.newWorkspace?.key));
  assert.notEqual(keys[3], keys[0]);
  assert.deepEqual(kept, [{ project: "ferry", key: keys[3] }]);
  assert.ok(sent.every((input) => input.workspaceId === undefined));
});

test("every project is offered, with its open workspaces in recent order", () => {
  const project = (projectId: string, projectDisplayName: string) => ({ projectId, projectDisplayName });
  assert.deepEqual(
    destinations(
      [project("p", "Plain"), project("f", "Ferry"), project("t", "Travel")],
      [
        { id: "2", project: "t", name: "Studio" },
        { id: "1", project: "f", name: "Summer" },
        { id: "3", project: "t", name: "Winter" },
      ],
    ),
    [
      { id: "t", label: "Travel", workspaces: [{ id: "2", label: "Studio" }, { id: "3", label: "Winter" }] },
      { id: "f", label: "Ferry", workspaces: [{ id: "1", label: "Summer" }] },
      { id: "p", label: "Plain", workspaces: [] },
    ],
  );
});

test("a project clears the workspace and chat, and choosing it again changes nothing", () => {
  const open: BriefState = { brief: "A ferry page", workspaceId: "studio", agentId: "chat", project: "ferry" };
  assert.equal(chooseProject(open, "ferry"), open);
  const moved = chooseProject(open, "plain");
  assert.deepEqual(moved, { brief: "A ferry page", project: "plain" });
  const fresh = startIn(open, "ferry");
  assert.equal(fresh.project, "ferry");
  assert.equal(chooseProject(fresh, "plain").newWorkspace, undefined);
});

test("a workspace that was made stays the target until another new one is asked for", async () => {
  const fresh = startIn({ brief: "A ferry page" }, "ferry");
  const { project, key } = fresh.newWorkspace!;
  const made: BriefState = { ...fresh, newWorkspace: { project, key, made: "w1" } };
  const sent: { newWorkspace?: unknown }[] = [];
  await submitBrief(made, undefined, async (input) => {
    sent.push(input);
    return { status: "created", key: "page", agentId: "a", workspaceId: "w1" };
  });
  assert.deepEqual(sent[0].newWorkspace, { project, key });
  const next = startIn(made, "ferry").newWorkspace!;
  assert.notEqual(next.key, key);
  assert.equal(next.made, undefined);
});

test("every type offers four examples, each with its own picture", () => {
  for (const { examples } of Object.values(formatTable)) {
    assert.equal(examples.length, 4);
    for (const field of ["art", "title", "prompt"] as const)
      assert.equal(new Set(examples.map((example) => example[field])).size, 4);
  }
});
