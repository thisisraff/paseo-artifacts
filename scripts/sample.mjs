import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const screens = [
  ["trips", "My trips", "timeline", "View itinerary", "Kyoto in spring", "Five days in Japan"],
  ["place", "Place detail", "trips", "All trips", "Philosopher’s Path", "Higashiyama · 2 km"],
  ["timeline", "Timeline", "map", "Open map", "Thursday, April 8", "09:30   Coffee at the station"],
  ["map", "Map", "place", "View place", "Walk the canal", "Kyoto · Day 2"],
];
const boards = screens.map(([id, title, to], index) => ({
  id,
  title,
  file: id + ".html",
  width: 960,
  height: 620,
  ...(index >= 2 ? { group: "Itinerary" } : {}),
  links: [{ element: "next", to }],
}));
export const sample = JSON.stringify({
  title: "Travel planner",
  controls: { accent: "#175945", spacing: 24 },
  boards,
});
export async function seed(folder) {
  for (const [i, [id, , , action, name, subtitle]] of screens.entries()) {
    await writeFile(
      join(folder, id + ".html"),
      `<!doctype html><html><head><style>
 :root{--accent:#175945;--spacing:24px}body{margin:0;background:#f8f6ef;color:#173e36;font:22px system-ui}main{padding:calc(26px + var(--spacing))}h1{font:64px Georgia;margin:42px 0 10px}
 button{font:inherit;background:var(--accent);color:white;padding:15px 25px;border:0;border-radius:30px;cursor:pointer}
 svg{border-radius:20px;margin-top:32px;display:block}p{margin:0 0 var(--spacing)}
 </style></head><body><main data-art-id="page">WAYFARER &nbsp; / &nbsp; 0${i + 1} &nbsp; ${boards[i].title}
 <svg data-art-id="landscape" viewBox="0 0 850 180"><rect width="850" height="180" fill="#e5dcbc"/><circle cx="${640 - i * 120}" cy="65" r="48" fill="#e77e56"/><path fill="#709884" d="M0 130L180 38 290 100 510 20 850 160V180H0Z"/><path fill="#215c50" d="M0 88L390 158 720 70 850 104V180H0Z"/></svg>
 <h1 data-art-id="heading">${name}</h1><p data-art-id="subtitle">${subtitle}</p>
 <button data-art-id="next">${action} →</button></main></body></html>`,
    );
  }
}
