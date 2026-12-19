import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const output = ".qa/demo/video";
// Long enough to read what both loaders say.
const longest = 4;
const image = index => String(index).padStart(6, "0") + ".png";

// CDP emits a frame when the page changes. A numbered image sequence alone
// would remove all reading time. Repeat the final file to apply its duration.
export function frameList(times, end) {
  if (!times.length) throw Error("Chrome returned no frames.");
  const entries = times.map((time, i) => {
    const duration = (times[i + 1] ?? end) - time;
    return "file " + image(i) + "\noption framerate 1000\nduration " + duration.toFixed(6);
  });
  return ["ffconcat version 1.0", ...entries, "file " + image(times.length - 1), "option framerate 1000", ""].join("\n");
}

// Keep the order of every frame, but spend at most this many seconds waiting
// for the first board. CDP timestamps are seconds since the Unix epoch.
export function trimWait(time, start, finish, most = 1) {
  if (finish - start <= most || time <= start) return time;
  if (time >= finish) return time - (finish - start - most);
  return start + (time - start) * most / (finish - start);
}

export async function screencast(page, walk) {
  await mkdir(output, { recursive: true });
  const cwd = await mkdtemp(join(output, "frames-"));
  const cdp = await page.context().newCDPSession(page);
  const captured = [];
  const writes = [];
  let error;
  cdp.on("Page.screencastFrame", ({ data, sessionId, metadata }) => {
    const file = image(captured.length);
    captured.push(metadata.timestamp);
    writes.push(writeFile(join(cwd, file), data, "base64").catch(e => { error = e; }));
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1 });
  let start, finish, stopped;
  try {
    await walk(async wait => {
      start = Date.now() / 1000;
      await wait();
      finish = Date.now() / 1000;
    });
    stopped = Date.now() / 1000;
  } finally {
    await cdp.send("Page.stopScreencast");
    await Promise.all(writes);
  }
  if (error) throw error;
  const times = captured.map(time => trimWait(time, start, finish, longest));
  const end = trimWait(stopped, start, finish, longest);
  const duration = end - times[0];
  await writeFile(join(cwd, "frames.ffconcat"), frameList(times, end));
  console.log(times.length, "frames,", duration.toFixed(1), "seconds in", cwd);
  const run = promisify(execFile);
  try {
    await run("ffmpeg", ["-version"]);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    console.log("ffmpeg not installed. Stopped at the frames and timing manifest.");
    return;
  }
  // Normalize minor variations in machine speed to a 79-second cut.
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-safe", "0",
    "-f", "concat", "-i", "frames.ffconcat", "-t", "79", "-an", "-pix_fmt", "yuv420p"];
  const clock = "setpts=PTS*" + (79 / duration).toFixed(8);
  await run("ffmpeg", [
    ...args, "-vf", clock + ",fps=30", "-c:v", "libx264", "-preset", "fast", "-crf", "16",
    "-movflags", "+faststart", "northwind.mp4",
  ], { cwd });
  await run("ffmpeg", [
    ...args, "-vf", clock + ",fps=20,scale=960:600:flags=lanczos",
    "-c:v", "libvpx-vp9", "-b:v", "650k", "-crf", "30", "-cpu-used", "5",
    "-threads", "4", "-row-mt", "1", "northwind.webm",
  ], { cwd });
  if ((await stat(join(cwd, "northwind.webm"))).size > 10_000_000)
    throw Error("Preview exceeded 10 MB. Frames retained in " + cwd);
  for (const name of ["northwind.mp4", "northwind.webm"]) {
    const file = join(output, name);
    await rename(join(cwd, name), file);
    console.log(file, (await stat(file)).size, "bytes");
  }
  await rm(cwd, { recursive: true });
}
