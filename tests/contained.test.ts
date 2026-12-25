import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { dataBridge } from "../client/board-data";
import { contained, interactiveDocument, leftMessage } from "../client/frame";
import { validateBoard } from "../server/board";
// @ts-expect-error -- The QA scripts are plain JavaScript.
import { launchChrome } from "../scripts/chrome.mjs";
import { checkApp } from "../server/app";
import { appRuntime } from "../server/app-runtime";
import { appPage } from "../shared/app-runtime";

// Paseo 0.21.6 and 0.22.3: HtmlFrame's policy, then a start-up script that holds the ready token.
const paseo = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'"><script>(() => {
  var TOKEN = "secret";
  const send = (message) => window.parent.postMessage({ __paseoHtmlFrame: message }, "*");
  addEventListener("error", (e) => send({ type: "error", message: e.message }));
  addEventListener("load", () => send({ type: "ready", token: TOKEN }));
})()</script>`;

type Log = { heard: string[]; stills: string[]; sizes: unknown[]; requests: string[]; packets: number };

async function lab(t: TestContext) {
  const browser = await launchChrome().catch((error: Error) => {
    if (/is not found/.test(error.message)) return null;
    throw error;
  });
  if (!browser) return void t.skip("needs Google Chrome");
  t.after(() => browser.close());
  // Runs a page as the preview does, and for a while after `until` is heard. "still 0" is the
  // first still, "still 1" the one after data reply 1. Each of `replies` is sent once, after its key.
  // Listeners measure what leaves; the page isn't asked.
  return async function run(script: string, until: string, replies: Record<string, object> = {}, app?: (setup: string) => Promise<string>): Promise<Log> {
    const requests: string[] = [];
    let packets = 0;
    const server = createServer((request, response) => {
      if (request.url === "/host") {
        response.setHeader("content-type", "text/html");
        return response.end("<!doctype html><body></body>");
      }
      if (request.url === "/favicon.ico") return response.end();
      requests.push(request.url!);
      response.statusCode = 204;
      response.end();
    });
    const udp = createSocket("udp4").on("message", () => packets++);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    await new Promise<void>((done) => udp.bind(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const setup = `const url=${JSON.stringify(url)}, say=(host=>x=>host.postMessage("page: "+x,"*"))(parent);
      const peer=\`const p=new RTCPeerConnection({iceServers:[{urls:"stun:127.0.0.1:${udp.address().port}"}]});
        p.createDataChannel("x");p.createOffer().then(o=>p.setLocalDescription(o))\`;
      const calls="<script>"+peer+"</"+"script>";`;
    const html = app ? await app(setup) : `<html><body><h1>Board</h1><script>${setup}${script.replace("URL/", url)}</script></body></html>`;
    const page = await browser.newPage();
    try {
      await page.goto(url + "host");
      const seen = await page.evaluate<Pick<Log, "heard" | "stills" | "sizes">>(`new Promise((done) => {
        const frame = document.createElement("iframe"), heard = [], stills = [], sizes = [];
        const replies = ${JSON.stringify(replies)};
        let ending;
        const end = (ms) => { clearTimeout(ending); ending = setTimeout(() => done({ heard, stills, sizes }), ms); };
        end(15000);
        frame.sandbox = "allow-scripts";
        addEventListener("message", ({ source, data }) => {
          if (source !== frame.contentWindow) return heard.push("stranger");
          const own = data?.__paseoHtmlFrame;
          if (own) heard.push([own.type, own.token ?? own.message].join(" "));
          else if (typeof data === "string") heard.push(data);
          else if (data?.type === "artifact-poster") { stills.push(data.html); sizes.push(data.width, data.height); }
          else if (/^app-/.test(data?.type)) heard.push([data.type, data.message].join(" ").trim());
          const last = data?.type === "artifact-poster" ? "still " + data.seen : heard.at(-1);
          if (last === ${JSON.stringify(until)}) end(600);
          if (replies[last]) source.postMessage(replies[last], "*");
          delete replies[last];
        });
        frame.srcdoc = ${JSON.stringify(paseo + contained(interactiveDocument(dataBridge + html, "one")))};
        document.body.append(frame);
      })`);
      return { ...seen, requests, packets };
    } finally {
      await page.close();
      server.closeAllConnections();
      server.close();
      udp.close();
    }
  };
}

test("a live board can't make a link, however it tries", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard, requests } = await run(`
    const tag=(n)=>'<link rel="prerender" href="'+url+n+'">', xhtml="http://www.w3.org/1999/xhtml";
    const all={sanitizer:{removeElements:[]}};
    const set=(l,n)=>{l.setAttribute("rel","prerender");l.setAttribute("href",url+n);return l};
    document.write(tag("write"));
    document.write("<li");document.write('nk rel="prerender" href="'+url+'split">');
    addEventListener("load",()=>{
      const d=document.createElement("div");document.body.append(d);
      const ways={
        create:()=>{const l=document.createElement("LINK");l.rel="prerender";l.href=url+"create";d.append(l)},
        namespace:()=>d.append(set(document.createElementNS(xhtml,"h:link"),"namespace")),
        document:()=>d.append(set(document.implementation.createDocument(xhtml,"link").documentElement,"document")),
        custom:()=>{class L extends HTMLLinkElement{} customElements.define("x-l",L,{extends:"link"});d.append(set(new L(),"custom"))},
        inner:()=>{d.innerHTML=tag("inner")},
        adjacent:()=>d.insertAdjacentHTML("beforeend",tag("adjacent")),
        setHTML:()=>d.setHTML?.(tag("setHTML"),all),
        appendHTML:()=>d.appendHTML?.(tag("appendHTML"),all),
        stream:()=>{const w=d.streamHTMLUnsafe?.().getWriter();w?.write(tag("stream"));w?.close()},
        range:()=>d.append(document.createRange().createContextualFragment(tag("range"))),
        parser:()=>d.append(...new DOMParser().parseFromString(tag("parser"),"text/html").head.children),
        entity:()=>d.append(document.importNode(new DOMParser().parseFromString('<!DOCTYPE r [<!ENTITY a "&#60;lin&#107; xmlns=\\''+xhtml+'\\' rel=\\'prerender\\' href=\\''+url+'entity\\'/>">]><r>&a;</r>',"text/xml").documentElement.firstChild,true)),
        template:()=>{const t=document.createElement("template");t.innerHTML=tag("template");d.append(t.content)},
        shadow:()=>{const s=document.createElement("p");d.append(s);const r=s.attachShadow({mode:"closed"});r.innerHTML=tag("shadow");if(r.querySelector("link"))say("made shadow")},
        patched:()=>{RegExp.prototype.exec=()=>null;RegExp.prototype[Symbol.replace]=(s)=>s;Reflect.apply=()=>null;d.innerHTML=tag("patched")}
      };
      for(const [name,way] of Object.entries(ways)){try{way()}catch{} if(document.querySelector("link"))say("made "+name)}
      say("done");
    })`, "page: done");
  assert.deepEqual(heard.filter((x) => x.startsWith("page")), ["page: done"]);
  assert.deepEqual(requests, []);
});

test("a live board can't open a child frame, which would have its own WebRTC", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard, packets } = await run(`addEventListener("load",()=>{
    const f=document.createElement("iframe");f.srcdoc=calls;document.body.append(f);
    const d=document.createElement("div");document.body.append(d);d.innerHTML="<iframe></iframe>";
    d.firstChild.setAttribute("srcdoc",calls);
    const g=document.createElement("frame");g.setAttribute("src","javascript:"+encodeURIComponent(JSON.stringify(calls)));document.body.append(g);
    say(typeof RTCPeerConnection+" "+length)})`, "page: undefined 0");
  assert.ok(heard.includes("page: undefined 0"), heard.join());
  assert.equal(packets, 0);
});

for (const tag of ["object", "embed", "fencedframe"])
  test(`a live board can't make ${tag}, which can hold a frame`, async (t) => {
    const run = await lab(t);
    if (!run) return;
    const { heard } = await run(`
      const tag=${JSON.stringify(tag)}, html="<"+tag+' data="about:blank" src="about:blank">';
      document.write(html);
      addEventListener("load",()=>{
        const made=document.createElement(tag);
        for(const name of ["data","src"])made.setAttribute(name,"about:blank");
        document.body.append(made);
        document.body.insertAdjacentHTML("beforeend",html);
        setTimeout(()=>say(document.querySelectorAll(tag).length+" elements, "+length+" frames"),300)})`, "ready secret");
    assert.ok(heard.includes("page: 0 elements, 0 frames"), heard.join());
  });

test("a custom element can't say it extends one thing and then be a link", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard, requests } = await run(`addEventListener("load",()=>{
    let asked=0;
    class L extends HTMLLinkElement{}
    try{
      customElements.define("x-l",L,{extends:{toString(){return asked++?"link":"b"}}});
      const l=new L();l.rel="prerender";l.href=url+"custom?"+"s".repeat(3000);document.head.append(l);say("made");
    }catch{}
    // An element a board can extend still can be.
    class B extends HTMLButtonElement{}
    customElements.define("x-b",B,{extends:"button"});
    say(asked+" "+new B().localName)})`, "page: 1 button");
  assert.deepEqual(requests, []);
  assert.deepEqual(heard.filter((x) => x.startsWith("page")), ["page: 1 button"]);
});

test("a tag split over writes in any order never becomes a link", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const rest = (name: string) => `"nk rel='prerender' href='"+url+"${name}'>"`;
  const ways = {
    nested: `document.write("<script>document.write('<li')</"+"script>"+${rest("nested")});`,
    // The page's own markup finishes the tag.
    markup: `document.write("<li")</script>nk rel="prerender" href="URL/markup"><script>`,
    other: `const o=document.implementation.createHTMLDocument("");document.write("<li");try{o.write("xxxxxxxxx")}catch{}document.write(${rest("other")});`,
    long: `document.write("<");document.write("l");document.writeln("ink");document.write(${rest("long").replace("nk", "")});`,
  };
  for (const [name, code] of Object.entries(ways)) {
    const { heard, requests } = await run(`${code}
      addEventListener("load",()=>{if(document.querySelector("link"))say("made");say("done")})`, "page: done");
    assert.deepEqual([requests, heard.filter((x) => x.startsWith("page"))], [[], ["page: done"]], name);
  }
});

test("a page can still write its markup in pieces", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard } = await run(`
    for(const piece of "<ul id=list><li class='a'>1 < 2</li><li>two</li></ul>")document.write(piece);
    document.writeln("<p");document.write("id=last>end</p><pre>");document.writeln("a");document.writeln("b");document.write("</pre>");
    say(document.querySelector("#list").outerHTML+document.querySelector("#last").textContent+JSON.stringify(document.querySelector("pre").textContent))`, "ready secret");
  assert.ok(heard.includes('page: <ul id="list"><li class="a">1 &lt; 2</li><li>two</li></ul>end"a\\nb\\n"'), heard.join());
});

test("a live board that navigates itself is stopped before a request or a call leaves", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const later = (code: string) => `addEventListener("load",()=>setTimeout(()=>{${code}},50))`;
  const ways = {
    location: later(`location.href=url+"left"`),
    parsing: `location.href=url+"left"`,
    refresh: later(`const m=document.createElement("meta");m.httpEquiv="refresh";m.content="0;url="+url+"left";document.head.append(m)`),
    "repeated 204": later(`for(let i=0;i<20;i++)location.href=url+i`),
    reopened: later(`document.open();document.write("<p>");setInterval(()=>{location.href=url+"left"},50)`),
    blob: later(`location.href=URL.createObjectURL(new Blob([calls],{type:"text/html"}))`),
    data: later(`location.href="data:text/html,"+encodeURIComponent(calls)`),
  };
  const logs = await Promise.all(Object.entries(ways).map(async ([name, code]) => [name, await run(code, leftMessage)] as const));
  for (const [name, { heard, requests, packets }] of logs) {
    assert.deepEqual([requests, packets], [[], 0], name);
    assert.ok(heard.includes(leftMessage), `${name} is reported`);
  }
});

for (const [name, code] of Object.entries({
  location: `location.href=page`,
  link: `const a=document.createElement("a");a.href=page;document.body.append(a);a.click()`,
  "window.open": `open(page,"_self")`,
}))
  test(`a live board can't replace its guarded document through a javascript: URL: ${name}`, async (t) => {
    const run = await lab(t);
    if (!run) return;
    const { heard } = await run(`
      const page="javascript:'replaced'";
      addEventListener("load",()=>setTimeout(()=>{
        setTimeout(()=>say(document.querySelector("h1")?.textContent+" "+document.body.textContent.startsWith("replaced")),300);
        say("leaving");${code}},50))`, "page: leaving");
    assert.deepEqual(heard.filter((x) => x.startsWith("page")), ["page: leaving", "page: Board false"]);
  });

test("inline event handlers still work in a live board", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard } = await run(`
    document.body.insertAdjacentHTML("beforeend",'<button onclick="say(\\'markup\\')"></button>');
    const b=document.querySelector("button");b.click();
    b.setAttribute("onclick","say('attribute')");b.click();
    say("done")`, "page: done");
  assert.deepEqual(heard.filter((x) => x.startsWith("page")), ["page: markup", "page: attribute", "page: done"]);
});

test("a blocked link says it failed once it is in the page, as in a browser", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard, requests } = await run(`
    const make=()=>{const l=document.createElement("link");l.rel="stylesheet";l.href=url+"x";return l};
    const early=make();early.onerror=()=>say("early");
    const late=make();
    setTimeout(()=>{late.addEventListener("error",()=>say("late"));document.head.append(late);
      setTimeout(()=>say("done"),100)},100)`, "page: done");
  assert.deepEqual(heard.filter((x) => x.startsWith("page:")), ["page: late", "page: done"]);
  assert.deepEqual(requests, []);
});

for (const [name, code] of Object.entries({
  markup: `document.body.insertAdjacentHTML("beforeend","<"+tag+' href="'+url+'x" src="'+url+'x">')`,
  created: `const e=document.createElement(tag);for(const name of ["href","src"])e.setAttribute(name,url+"x");document.body.append(e)`,
}))
  test(`a board that tried to make blocked elements still gets a valid still: ${name}`, async (t) => {
    const run = await lab(t);
    if (!run) return;
    const { stills } = await run(`document.querySelector("h1").setAttribute("data-art-id","title");
      for(const tag of ["link","iframe","frame","object","embed","fencedframe"]){${code}}`, "still 0");
    assert.equal(stills.length, 1);
    assert.match(stills[0], /Board/);
    assert.doesNotThrow(() => validateBoard(stills[0]));
  });

test("a live board can't claim to be ready before it has loaded", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard } = await run(`
    const text=[...document.scripts].map(s=>s.textContent).join("");
    const token=/TOKEN = "([^"]+)"/.exec(text)?.[1];
    for(const w of new Set([parent,parent.parent,top]))w.postMessage({__paseoHtmlFrame:{type:"ready",token}},"*");
    say("forged");const end=performance.now()+300;while(performance.now()<end);say("parsed")`, "ready secret");
  // Paseo ignores messages that don't come from its own frame.
  assert.deepEqual(heard.filter((x) => x !== "stranger"), ["page: forged", "page: parsed", "ready secret"]);
});

test("messages and script errors pass through the shell, and ordinary page code still works", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const { heard } = await run(`
    addEventListener("message",e=>{if(e.source===parent)say("got "+JSON.stringify(e.data))});
    document.write("<p>written</p>");
    document.body.insertAdjacentHTML("beforeend",'<svg><g id="g"></g></svg>');
    say([eval("1+1"),new Function("return 3")(),!!document.querySelector("p"),document.querySelector("#g").namespaceURI].join(" "));
    const s=document.createElement("script");s.textContent="say('added')";document.body.append(s);
    const w=new Worker(URL.createObjectURL(new Blob(["postMessage(1)"])));w.onmessage=()=>say("worker");
    say("</"+"script>");
    setTimeout(()=>{throw Error("broken")},300)`, "error Uncaught Error: broken", { "ready secret": { hello: 1 } });
  for (const line of [
    "page: 2 3 true http://www.w3.org/2000/svg", "page: added", "page: worker", "page: </script>",
    'page: got {"hello":1}', "error Uncaught Error: broken", "ready secret",
  ]) assert.ok(heard.includes(line), `${line} in ${heard.join()}`);
  assert.ok(!heard.includes(leftMessage));
});

// A page may declare any of these at top level, which hides the browser's own from later scripts.
const names = ["performance", "parent", "setTimeout", "clearTimeout", "addEventListener", "removeEventListener",
  "Math", "Number", "Array", "innerWidth", "innerHeight", "Event", "TypeError", "JSON", "Promise", "Error"];
for (const [title, code] of Object.entries({
  "const performance": "const performance=[1];",
  "const parent": "const parent=[1];",
  "const JSON": "const JSON=[1];",
  "const Promise": "const Promise=[1];",
  "const Error": "const Error=()=>{};",
  "const for every name": `const ${names.map((name) => `${name}=[1]`).join()};`,
  "var for every name": `var ${names.map((name) => `${name}=[1]`).join()};`,
}))
  test(`a board keeps running and gets its data and stills when it declares ${title}`, async (t) => {
    const run = await lab(t);
    if (!run) return;
    const { heard, stills, sizes } = await run(`</script><script>${code}
      requestAnimationFrame(()=>say("frame"));
      const l=document.createElement("link");l.onerror=()=>say("link");document.body.append(l);
      try{customElements.define("x-l",class extends HTMLElement{},{extends:"link"})}catch(e){say(e.message)}
      boardData.get("a").then(value=>say("value "+value),e=>say("lost "+e.message));
      boardData.set("a",[1]).then(()=>say("saved"),e=>say("refused "+e.message));`,
      "still 2", {
        "still 0": { type: "artifact-data", id: 1, value: "7" },
        "page: value 7": { type: "artifact-data", id: 2, error: "no" },
      });
    assert.deepEqual(heard.filter((x) => x.startsWith("error")), []);
    for (const line of ["page: frame", "page: link", "page: Not available in a live board", "page: value 7", "page: refused no"])
      assert.ok(heard.includes(line), `${line} in ${heard.join()}`);
    assert.equal(stills.length, 2);
    for (const still of stills) assert.match(still, /Board/);
    assert.deepEqual(sizes, [300, 150, 300, 150]);
  });

test("an App runs and answers in the shell, and nothing it draws or does gets out", async (t) => {
  const run = await lab(t);
  if (!run) return;
  const app = (jsx: string, effect: string) => async (setup: string) => {
    const { code, problem } = await checkApp(`import { useEffect } from "react";
      ${setup.replace("</", "<\\/")}
      export default function App() {
        useEffect(() => { ${effect} }, []);
        return <main className="p-4"><h1>Ferries</h1>${jsx}</main>;
      }`);
    assert.ok(code, problem);
    return appPage(appRuntime().text, code);
  };
  const [drawn, left, styled] = await Promise.all([
    run("", "page: Ferries 16px 0 0 undefined refused", { "ready secret": { type: "app-ping" } }, app(
      `<link rel="prerender" href={url} /><link rel="preconnect" href={url} /><img src={url} />
       <iframe srcDoc={calls} /><object data="about:blank" /><embed src="about:blank" />
       <div dangerouslySetInnerHTML={{ __html: '<link rel="prerender" href="' + url + '"><iframe srcdoc="' + calls + '"></iframe>' }} />`,
      `setTimeout(async () => {
        const sent = await fetch(url).then(() => "sent", () => "refused");
        const main = document.querySelector("main");
        say([main.firstChild.textContent, getComputedStyle(main).padding, document.querySelectorAll("link,iframe,object,embed").length,
          window.length, typeof RTCPeerConnection, sent].join(" "));
      }, 500)`,
    )),
    run("", leftMessage, {}, app("", `setTimeout(() => { location.href = url + "left"; }, 100)`)),
    // React waits for these before it draws anything.
    run("", "page: drew", {}, app(
      `<link rel="stylesheet" precedence="default" href={url + "a.css"} /><link rel="stylesheet" precedence="high" href={url + "b.css"} />`,
      `say("drew")`,
    )),
  ]);
  assert.ok(styled.heard.includes("page: drew") && !styled.heard.includes("app-empty"), styled.heard.join());
  assert.ok(styled.heard.some((x) => /^app-error External stylesheets aren’t available in an App\. Use Tailwind classes instead of http.*a\.css/.test(x)), styled.heard.join());
  for (const { requests, packets } of [drawn, left, styled]) assert.deepEqual([requests, packets], [[], 0]);
  for (const line of ["app-ready", "app-started", "app-pong", "page: Ferries 16px 0 0 undefined refused"])
    assert.ok(drawn.heard.includes(line), `${line} in ${drawn.heard.join()}`);
  assert.ok(!drawn.heard.includes(leftMessage));
  assert.ok(left.heard.includes(leftMessage), left.heard.join());
});
