// Reuse reviewed Codex copy for repeatable screenshots. --demo --agent regenerates
// just the synthetic content, never the screenshot code or any executable HTML.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import northwind from "../fixtures/northwind.json" with { type: "json" };

export const pinText = northwind.pin;
export const crewQuestion = "When does the platform crew start on Saturday?";
export const playbackProvider = "recorded-agent";
export const playbackLabel = "Recorded agent";

export function privateText(text, host = hostname(), user = userInfo().username) {
  const lower = text.toLowerCase();
  return /\/Users\/|\/private\/|\.local\b|MacBook|localhost|127\.0\.0\.1/i.test(text) ||
    [host, host.split(".")[0], user].some(name => name && lower.includes(name.toLowerCase()));
}

export function forRecording(text) {
  if (privateText(text)) throw Error("Possible private text in the demo. Recording stopped.");
  return text;
}

const briefs = [
  "Design the hero of a Northwind booking page. A breezy headline in two short lines (max 12 characters each), one sentence under 85 characters and a fare button under 18 characters.",
  "Write a practical opening weekend field guide for platform crews in Markdown. Start with one short paragraph. Use two headings, a timed checklist, a passenger announcement quote and a fallback plan. 170 words. Omit the main title.",
  "Forecast 16 departures, eight per day, with varied plausible bookings. Each row has day, departure (24h HH:MM), destination, seats (120), and booked. Fare is $28 each way.",
  "Pitch this route in five slides for station teams. Cover, route, demand, on the platform, next steps. Each has a punchy title (max 27 characters), a takeaway (max 95 characters) and a short speaker note. Use operational specifics.",
];

const line = z.string().trim().min(1).regex(/^[^<>\n]+$/);
const content = z.object({
  design: z.object({ first: line.max(12), second: line.max(12), description: line.max(85), button: line.max(18) }),
  document: z.string().min(350).max(3000).regex(/^[^<[]+$/),
  departures: z.array(z.object({
    day: z.enum(["Sat", "Sun"]), time: z.string().regex(/^\d\d:\d\d$/),
    destination: z.enum(["Port Azure", "Pine Bay"]), seats: z.literal(120), booked: z.int().min(1).max(120),
  })).length(16),
  slides: z.array(z.object({ title: line.max(27), takeaway: line.max(95), notes: z.string().max(500) })).length(5),
});

export const designFormat = content.keyof().enum.design;

export async function generateDemo(studio, env) {
  const schema = join(studio, "schema.json");
  const answer = join(studio, "campaign.json");
  await writeFile(schema, JSON.stringify(z.toJSONSchema(content)));
  const prompt = [
    "Create four related artifacts for the fictional Northwind coastal railway, launching June 12–13, 2027 between Port Azure and Pine Bay. First train 08:15, ticket $28 one way, journey 54 min. Use only these fictional stations. No personal names, links, paths, placeholders or external data. Answer directly without tools.",
    ...briefs,
  ].join("\n");
  console.log("Generating Northwind with Codex…");
  try {
    const run = promisify(execFile)("codex", [
      // --ignore-user-config skips the config.toml where qa.mjs turns apps off.
      "exec", "--ephemeral", "--ignore-user-config", "--disable", "apps", "--sandbox", "read-only",
      "--skip-git-repo-check", "--model", "gpt-6-luna", "--output-schema", schema,
      "--output-last-message", answer, "-",
    ], { cwd: studio, env, timeout: 240000 });
    run.child.stdin.end(prompt);
    await run;
  } catch (err) {
    const reason = err.killed ? "timed out" : "check Codex sign-in and model access";
    throw Error("Demo generation failed (" + reason + "). Omit --agent for the reviewed set.");
  }
  const result = content.parse(JSON.parse(await readFile(answer, "utf8")));
  await mkdir(".qa", { recursive: true });
  await writeFile(".qa/demo-campaign.json", JSON.stringify(result, null, 2) + "\n");
  return result;
}

function forecast(departures) {
  const money = '"$"#,##0';
  const manifest = {
    version: 1,
    artifactId: "9189dc10-8f33-43d9-82a1-6da3dd06dbe5",
    title: "Ticket sales",
    sheets: [{
      name: "Opening weekend", file: "tickets.jsonl",
      columns: {
        A: { width: 15 }, B: { width: 13 }, C: { width: 20 }, D: { width: 12 },
        E: { width: 12 }, F: { width: 15, format: money }, G: { width: 13, format: "0%" },
        H: { width: 13 }, I: { width: 14, format: money },
      },
    }],
  };
  const rows = [
    { A: "Service", B: "Depart", C: "Destination", D: "Seats", E: "Booked", F: "Revenue", G: "Load", H: "Available", I: "Fare" },
    ...departures.map(({ day, time, destination, seats, booked }, index) => {
      const r = index + 2;
      return {
        A: day + (day === "Sat" ? " 12 Jun" : " 13 Jun"), B: "'" + time, C: destination,
        D: String(seats), E: String(booked), F: "=E" + r + "*I" + r, G: "=E" + r + "/D" + r,
        H: "=D" + r + "-E" + r, I: "28",
      };
    }),
    { A: "Weekend", D: "=SUM(D2:D17)", E: "=SUM(E2:E17)", F: "=SUM(F2:F17)", G: "=E18/D18", H: "=SUM(H2:H17)" },
  ];
  return { "spreadsheet.json": JSON.stringify(manifest), "tickets.jsonl": rows.map((r) => JSON.stringify(r)).join("\n") + "\n" };
}

export const reviewId = "d9d97df1-bbd3-48a9-a0c8-81d7652339d0";

export async function seedDemo(root, generated, { video = false } = {}) {
  const campaign = generated ?? content.parse(northwind);
  if (video) forRecording(JSON.stringify(campaign));
  const write = async (path, files) => {
    const directory = join(root, "artifacts", path);
    await mkdir(directory, { recursive: true });
    for (const [name, text] of Object.entries(files))
      await writeFile(join(directory, name), text, { flag: "wx" });
  };
  const titles = ["Overview", "Route", "Demand", "Boarding", "Next steps"];
  const boards = campaign.slides.map(({ notes }, i) => ({
    id: "slide-" + (i + 1), file: "slide-" + (i + 1) + ".html", width: 1280, height: 720, title: titles[i], notes,
  }));
  await write("documents", { "opening.md": "# Crew guide\n\n" + campaign.document.trim() + "\n" });
  await write("spreadsheets/forecast", forecast(campaign.departures));
  await write("designs/launch", {
    ...Object.fromEntries(boards.map(({ file }, i) => [file, slide(campaign, i)])),
    "design.json": JSON.stringify({ kind: "deck", title: "Launch plan", boards }),
  });
  if (video) return; // The recorded New artifact flow creates this design via the render tool.
  await write("designs/coast", {
    "booking.html": booking(campaign.design),
    "design.json": JSON.stringify({
      title: "Seat booking", owner: reviewId,
      boards: [{ id: "booking", file: "booking.html", width: 1024, height: 648, title: "Booking" }],
    }),
  });
}

// Vector scenery stays sharp in both the gallery still and full-screen Present.
function coast(sunset = false) {
  const sky = sunset ? "#ff9259" : "#a2dbe7";
  const trees = (x, y, scale) =>
    '<path fill="#103e42" transform="translate(' + x + " " + y + ") scale(" + scale +
    ')" d="M0 0l13-38H7l9-25h-5l10-34 10 34h-5l9 25h-6L42 0Z"/>';
  return `<svg viewBox="0 0 600 600" data-art-id="coast" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
    <rect width="600" height="600" fill="${sky}"/>
    <circle cx="355" cy="174" r="104" fill="${sunset ? "#ffe7a6" : "#ff6635"}"/>
    <path fill="#fff4d9" d="M-30 161q39-10 81-9 50-59 102-7 35-4 58 10l68 6ZM400 94l50-8q22-17 50-16 60-51 120-17v41Z"/>
    <path stroke="#103e42" stroke-width="4" fill="none" d="M124 93q12-1 19 9 3-12 14-16m22-27q14-1 20 10 3-13 17-18m-4 64q12-1 17 6 4-10 14-11"/>
    <path fill="#569da4" d="M0 277L102 220 131 223 212 183 332 279Z"/>
    <path fill="#277680" d="M0 254l83-18 68 2 124 42H0Z"/>
    <path fill="#197f95" d="M0 276H600V600H0Z"/>
    <path fill="#56bac2" d="M0 293h320l-50 7 190 11-246 5 51 8-265-9zm0 56 350-8-175 12 167 7-315 26z"/>
    <path fill="#fff0ce" d="M300 282h98l-52 5 31 3h-71l38-4zm-32 15h111l-41 5h-48l34-2zm-98 15h86l-10 3h-67zm-82 25h100l-34 4H88z"/>
    <path fill="#11434a" d="M600 193l-52 10-27 21-93 23-31 33-33 12 72 10-29 13-86 18 80 12-98 19-36 41 333 13Z"/>
    <path fill="#88a955" d="M600 192l-52 11-27 21-93 23-32 31 75-17 19-16 110 2ZM600 287l-154 23-71 21 225-12Z"/>
    <path fill="#ffefce" d="M433 247l12-91h20l11 81Z"/><path fill="#ff572d" d="M439 202h32l2 14h-36zm2-24h27l2 13h-30z"/>
    <path fill="#102f39" d="M435 155h40v7h-40zm6-22h28v22h-28zm-6 0 20-14 20 14zm18-21h4v12h-4z"/><path fill="#fff6bc" d="M447 137h16v13h-16z"/>
    ${northwind.trees.map(([x, y, scale]) => trees(x, y, scale)).join("")}
    <path fill="#fff3d7" d="M118 327l32-52v52zm37-39v39h16z"/><path fill="#f6451c" d="M112 330h64l-8 6h-47z"/>
    <path fill="#ffcc6d" d="M0 390q85-27 190-8l410-3v221H0Z"/>
    <path fill="#173f41" d="M-1 446H601V600H-1Z"/>
    <path stroke="#f6b159" stroke-width="15" fill="none" d="M26 600V550a70 70 0 0 1 140 0v50m58 0v-50a70 70 0 0 1 140 0v50m58 0v-50a70 70 0 0 1 140 0v50"/>
    <path d="M0 450H600" stroke="#f9e8c4" stroke-width="8"/>
    <path fill="#ff582b" d="M32 441q32-66 93-66h475v66Z"/><path fill="#fff1cd" d="M43 421q35-41 81-41h476v41Z"/>
    <path fill="#153840" d="M65 410q24-21 51-21h13v21Z"/>
    ${Array.from({ length: 13 }, (_, i) => `<rect fill="#153840" x="${143+i*37}" y="389" width="28" height="21" rx="4"/>`).join("")}
    <path d="M39 435H600" stroke="#103e42" stroke-width="5"/>
  </svg>`;
}

const logo = '<strong style="letter-spacing:-1px;font-size:25px">◒ &nbsp;Northwind</strong>';
const page = (background, body) => `<!doctype html><html><head><meta charset="utf-8"><style>
 *{box-sizing:border-box}body{margin:0;background:${background};color:#103b3d;font:17px Arial,sans-serif}
 header,footer{display:flex;align-items:center;justify-content:space-between}
 h1,p{margin:0}h1::first-line{font-style:normal}small{font:700 14px Arial;letter-spacing:2px}svg{display:block}
 </style></head><body>${body}</body></html>`;

export function booking({ first, second, description, button }) {
  return page("#fff8e9", `
    <style>
      @media(max-width:880px){
        header,footer{padding:0 22px!important}header span{display:none}footer{font-size:12px!important}
        main{height:528px;flex-direction:column-reverse;justify-content:center;padding:12px 22px!important;gap:16px}
        main>div{width:100%!important;height:208px!important;border-radius:14px!important}
        main svg{width:100%;height:auto;transform:translateY(-26%)}
        section{width:100%!important;padding:0!important}
        h1{font-size:48px!important;letter-spacing:-2px!important;margin:10px 0!important}
        p{font-size:17px!important;width:auto!important}
        button{margin-top:14px!important;padding:12px 20px!important}
      }
    </style>
    <header style="padding:0 38px;height:72px;border-bottom:1px solid #103b3d33">${logo}
      <span data-art-id="navigation">Plan a trip　 &nbsp; Routes　 &nbsp; On board</span><b>My tickets ↗</b></header>
    <main style="display:flex;align-items:center;padding:26px 32px 26px 42px">
      <section style="width:474px;padding-right:14px">
        <small data-art-id="eyebrow" style="color:#b73814">THE COAST LINE　 /　 SUMMER</small>
        <h1 data-art-id="headline" style="margin:26px 0 20px;font:normal 78px/.98 Georgia;letter-spacing:-4px;white-space:pre-line;font-style:italic">${first}\n${second}</h1>
        <p data-art-id="description" style="font-size:21px;line-height:1.4;width:380px">${description}</p>
        <button data-art-id="tickets" style="margin-top:28px;font:600 17px Arial;padding:17px 26px;border:none;border-radius:40px;color:white;background:#103b3d">${button}　　 →</button>
      </section>
      <div style="width:476px;height:476px;overflow:hidden;border-radius:240px 240px 12px 12px">${coast()}</div>
    </main>
    <footer style="height:48px;padding:0 42px;background:#f5eacb;font-size:16px"><b>Port Azure　 →　 Pine Bay</b><span>54 minutes　 ·　 Direct service　 ·　 From $28</span></footer>`);
}

function slide({ slides, departures }, i) {
  const { title, takeaway } = slides[i];
  const label = ["LAUNCH BRIEFING", "THE ROUTE", "BOOKINGS", "PLATFORM CREW", "NEXT STEPS"][i];
  const dark = i === 0 || i === 3;
  const booked = departures.reduce((n, row) => n + row.booked, 0);
  const cards = ["08:15", "54 min", "$28"].map((stat, j) =>
    `<div><small>${["FIRST TRAIN", "END TO END", "ONE WAY"][j]}</small><div style="margin-top:16px;font:90px Georgia">${stat}</div></div>`).join("");
  const chart = departures.map(({ booked: count, seats, day }) =>
    `<div style="height:${(count / seats) * 100}%;background:${day === "Sat" ? "#ed5028" : "#126862"};flex:1;border-radius:5px 5px 0 0"></div>`).join("");
  const art = [
    `<div style="width:515px;border-radius:285px 285px 0 0;overflow:hidden">${coast(true)}</div>`,
    `<div style="display:flex;justify-content:space-between;width:100%;border-top:4px solid;padding-top:25px">${cards}</div>`,
    `<div style="width:530px"><b style="font-size:76px">${booked.toLocaleString("en-US")}</b> &nbsp; seats booked
    <div style="height:232px;display:flex;gap:8px;align-items:end;border-bottom:2px solid">${chart}</div><footer style="margin-top:22px"><small>SATURDAY</small><small>SUNDAY</small></footer></div>`,
    '<div style="width:442px;height:442px;background:#ffbe51;border-radius:50%;display:grid;place-items:center;color:#103b3d;font:bold 265px Arial">↗</div>',
    `<div style="width:495px;height:495px;border-radius:50%;overflow:hidden">${coast()}</div>`,
  ][i];
  return page(["#0c3959", "#ffc558", "#fff6df", "#10534f", "#fc9367"][i], `
    <main style="padding:48px 65px;color:${dark ? "#fff5db" : "#103b3d"}">
    <header>${logo}<small>${label}　　 0${i+1} / 05</small></header>
    <section style="height:558px;display:flex;justify-content:space-between;align-items:center;${i === 1 ? "flex-direction:column;padding:60px 0;align-items:start" : ""}">
    <div style="width:${i === 1 ? "100%" : "568px"}">
      <h1 data-art-id="title" style="font:normal ${i === 1 ? 78 : 87}px/1.02 Georgia;letter-spacing:-3px;text-wrap:balance">${title}</h1>
      <p data-art-id="takeaway" style="max-width:${i === 1 ? 1080 : 500}px;font:29px/1.36 Arial;margin-top:32px">${takeaway}</p>
    </div>${art}</section>
    <footer style="border-top:1px solid;padding-top:15px"><small>PORT AZURE　 ↔　 PINE BAY</small><small>12–13 JUNE 2027</small></footer>
    </main>`);
}
