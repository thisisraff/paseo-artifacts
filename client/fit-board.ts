import { freezeUnits } from "./reader-units";
import type { ReaderComments } from "../shared/board-view";
import { readerPicks } from "./reader-picks";
import { readerZoom } from "./reader-zoom";
import { variables } from "../shared/controls";
import type { Controls } from "../shared/design";
import type { Snapshot } from "../shared/poster";

// Resolve viewport units against the original pane (or slide), never a frame
// that grows around the page. Touch Inspect also opens trapped scrollers.
export function readerScript(width: number, height: number, mode: "fixed" | "inspect") {
  return String.raw`<script>
(function () {
  const root = document.documentElement;
  const width = ${width}, height = ${height};
  ${freezeUnits}
  document.addEventListener("DOMContentLoaded", function () {
    freezeUnits(root, width, height);
    if (${mode === "fixed"}) return;

    // Touch Inspect scrolls the whole frame from outside, so each inner
    // scroller it can reach is opened to its full height. A scroller in a
    // closed menu or sheet stays as authored. Nothing visible is hidden or moved.
    const body = root.querySelector("body");
    const beyond = r => r.right <= 0 || r.left >= width || r.bottom <= 0 || r.top >= height;
    // Whether a box that contains this positioned element cuts it off. A
    // scroller on the way could bring it into view, so that counts as reachable.
    function clipped(el, r, side) {
      let holder = el.offsetParent;
      for (let box = el.parentElement; box && box !== root; box = box.parentElement) {
        const style = getComputedStyle(box), overflow = side ? style.overflowX : style.overflowY;
        if (/^(auto|scroll)$/.test(overflow)) return false;
        if (box !== holder) continue;
        holder = box.offsetParent;
        const edge = box.getBoundingClientRect();
        if ((style.position === "fixed" || overflow !== "visible") &&
          (side ? r.left >= edge.right : r.top >= edge.bottom)) return true;
      }
      return false;
    }
    // Expects the body to be exactly one pane. Content the reader could still
    // scroll to is no menu, such as a list further down or a sideways column.
    function closedMenu(el) {
      const rtl = getComputedStyle(root).direction === "rtl";
      for (let p = el; p !== body; p = p.parentElement) {
        const r = p.getBoundingClientRect(), { position } = getComputedStyle(p);
        if (!beyond(r)) break;
        const holder = p.offsetParent || body, h = holder.getBoundingClientRect();
        const fixed = position === "fixed" && holder === body;
        if (!fixed && !p.offsetHeight) continue; // An empty wrapper says nothing about its children.
        const side = r.right <= 0 || r.left >= width;
        const unreachable = fixed || r.bottom <= 0 || (rtl ? r.left >= width : r.right <= 0) ||
          position === "absolute" && clipped(p, r, side);
        // Offsets ignore transforms, so they tell where the page laid it out.
        const x = h.left + p.offsetLeft, y = h.top + p.offsetTop;
        const moved = side ? x < width && x + p.offsetWidth > 0 : y < height && r.top - y >= p.offsetHeight;
        if (unreachable || moved) return true;
      }
      return false;
    }

    function fit() {
      const scrollers = [], locked = new Set();
      for (const el of root.querySelectorAll("body, body *")) {
        // Inspect can inherit a tall frame from the previous still until
        // the first height report. Check against the visible pane as well.
        if (el.scrollHeight <= Math.min(el.clientHeight, height) + 1 || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) continue;
        if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        scrollers.push(el);
      }
      // Fixed to the viewport, so no scrolling ever brings them into view.
      const pinned = Array.from(root.querySelectorAll("body *")).filter(el => el.offsetParent === null && getComputedStyle(el).position === "fixed");
      let unseen = [];
      if (scrollers.length || pinned.length) {
        // The frame may be one pixel or a whole page tall. Give fixed and
        // absolute elements a real pane while looking for closed menus.
        const authored = body.style.cssText;
        for (const [property, value] of Object.entries({ margin: "0", border: "0", "box-sizing": "border-box",
          width: width + "px", "min-width": "0", "max-width": "none",
          height: height + "px", "min-height": "0", "max-height": "none", transform: "translate(0)" }))
          body.style.setProperty(property, value, "important");
        const menus = scrollers.map(closedMenu);
        unseen = pinned.filter(el => { const r = el.getBoundingClientRect(); return (r.width || r.height) && beyond(r); });
        body.style.cssText = authored;
        scrollers.forEach(function (el, i) {
          if (!menus[i]) for (let p = el; p !== root && !locked.has(p); p = p.parentElement) locked.add(p);
        });
      }
      // An out-of-flow shell contributes no height, so auto alone still clips it.
      const detached = Array.from(locked).filter(el => /^(fixed|absolute)$/.test(getComputedStyle(el).position));
      for (const el of detached) {
        el.style.setProperty("position", "relative", "important");
        el.style.setProperty("inset", "auto", "important");
      }
      for (const el of locked) {
        el.style.setProperty("height", "auto", "important");
        el.style.setProperty("max-height", "none", "important");
      }
      // A fixed box outside a pane-sized viewport never shows in a browser.
      // The host still counts it as page height, which would grow the frame
      // on every update, so it waits above the page instead.
      for (const el of unseen) el.style.setProperty("transform", "translateY(-200000px)", "important");
      // The canvas owns zoom and hit testing. The bridge measures again on this event.
      window.dispatchEvent(new Event("resize"));
    }
    // The viewport can have its width a frame before the page does. Fit once
    // both do. The observer waits for a size change, so an unsized frame idles.
    let done = false;
    const watch = new ResizeObserver(() => requestAnimationFrame(ready));
    function ready() {
      if (done || !root.clientWidth || !root.getBoundingClientRect().width) return;
      done = true;
      watch.disconnect();
      window.removeEventListener("resize", ready);
      fit();
    }
    function start() {
      watch.observe(root);
      window.addEventListener("resize", ready);
      ready();
    }
    if (document.fonts && document.fonts.status === "loading") document.fonts.ready.then(start);
    else start();
  }, { once: true });
})();
</script>`;
}

function tweaks(board: Snapshot, controls?: Controls) {
  let css = "";
  if (!controls) return css;
  const vars = variables(board.html);
  for (const name of new Set(["--accent", vars.accent?.name]))
    if (name) css += name + ":" + controls.accent + "!important;";
  for (const name of new Set(["--spacing", vars.spacing?.name]))
    if (name) css += name + ":" + controls.spacing + "px!important;";
  return css;
}

const viewportUnits = /[0-9]([dsl]?v(h|w|i|b|min|max))\b/i;

/** Where a page is read: the page's own scroll and its scrolled inner lists. */
export type Place = {
  range?: number;
  top: number;
  inner: number[][];
  zoom?: { level: number; left: number };
};
/** An interactive still: laid out at the phone's width or its own, and where reading resumes. */
export type ReaderPage = { deviceWidth: boolean; android?: boolean; slide?: boolean; comments?: ReaderComments; touch?: boolean; fixed?: boolean; trackRange?: boolean; frame?: number } & Partial<Place>;
const placeType = "artifacts-place";

// Fits a page laid out at its own width into the pane. Unlike a transform, both ways
// also scale the body's margin and the page background, and keep fixed elements
// attached to the viewport. Under Paseo's text-size-adjust, iOS skips text when it
// zooms, so there the browser scales the finished page. Android's web view ignores a
// viewport scale below 1, so there it's zoom. The last viewport tag counts, so a page
// with its own gets ours again after it.
function scaled(board: Snapshot, scale: number, ios: boolean) {
  const width = `width:${board.width}px!important;`;
  if (!ios) return { css: `${width}zoom:${scale}!important;`, html: board.html };
  const tag = `<meta name="viewport" content="width=device-width,initial-scale=${scale},minimum-scale=${scale},maximum-scale=${scale},viewport-fit=cover">`;
  return { css: width, html: tag + board.html + (/viewport/i.test(board.html) ? tag : "") };
}

// A slide or fixed artboard keeps its own size for bottom anchors. HtmlFrame supplies the CSP.
export function fitBoard(board: Snapshot, paneWidth: number, controls?: Controls, page?: ReaderPage, ios = false) {
  if (!Number.isFinite(paneWidth) || paneWidth <= 0) return null;
  if (page) return scrollingPage(board, paneWidth, controls, page, ios);
  const scale = paneWidth / board.width;
  const fitted = scaled(board, scale, ios);
  const css = `html:root{${tweaks(board, controls)}${fitted.css}height:${board.height}px!important;overflow:hidden!important}
body{touch-action:pan-y!important;user-select:none!important}
a,button,input,select,textarea,summary,[contenteditable],audio,video{interactivity:inert!important;pointer-events:none!important}
*,*::before,*::after{animation:none!important;transition:none!important}`;
  const script = viewportUnits.test(board.html) ? readerScript(board.width, board.height, "fixed") : "";
  return {
    scale,
    height: Math.ceil((paneWidth * board.height) / board.width),
    html: "<style>" + css + "</style>" + script + fitted.html,
  };
}

// The frame fills the pane and scrolls itself, as in a browser. Viewport
// units, fixed shells, inner lists and closed menus behave as authored, so
// nothing is moved, opened or hidden. Controls stay inert, so a tap does
// nothing and a swipe that starts on one still scrolls.
function scrollingPage(board: Snapshot, paneWidth: number, controls: Controls | undefined, page: ReaderPage, ios: boolean) {
  const scale = page.deviceWidth ? 1 : paneWidth / board.width;
  // A page without the device-width tag keeps its recorded width and viewport units.
  const fitted = page.deviceWidth ? { css: "", html: board.html } : scaled(board, scale, ios);
  const fixed = page.fixed ? "position:relative!important;height:" + board.height + "px!important;overflow:visible!important;" : "";
  const css = `html:root{${tweaks(board, controls)}${fitted.css}${fixed}}body{user-select:none!important}
a,button,input,select,textarea,summary,label,[tabindex],[contenteditable],audio,video{interactivity:inert!important;pointer-events:none!important}
*,*::before,*::after{animation:none!important;transition:none!important}`;
  const units = !page.deviceWidth && viewportUnits.test(board.html) ? readerScript(board.width, board.height, "fixed") : "";
  // WebKit resolves viewport units against a smaller viewport at CSS zoom.
  const freeze = page.deviceWidth && viewportUnits.test(board.html);
  const gestures = page.touch ? readerZoom(scale, ios, page, freeze) : "";
  const picks = page.comments ? readerPicks(page.comments, page.frame ?? 0) : "";
  return { scale, height: page.slide ? Math.round(board.height * scale) : undefined, html: "<style>" + css + "</style>" + units + placeScript(page) + gestures + picks + fitted.html };
}

// Reading position in a phone page. A page at the phone's width that is still
// wider than the pane is zoomed out once, like a phone browser's overview;
// inner sideways scrollers and fixed elements don't count. The page reports
// where it is read, including the inner lists last scrolled, by their
// position in the tree. The next still of the board resumes there before
// its first paint. References are taken before the page's own named
// elements can replace document properties.
function placeScript({ deviceWidth, trackRange, frame = 0, ...read }: ReaderPage) {
  const place = readPlace({
    type: placeType, frame, top: read.top ?? 0, inner: read.inner ?? [], zoom: read.touch && read.zoom,
  }, frame) ?? { top: 0, inner: [] };
  return `<script>(function(){
 var root=document.documentElement,doc=document,fonts=document.fonts,top=${Math.round(place.top)},inner=${JSON.stringify(place.inner)},moved=false,timer=0,seen=[];
 // Restore zoom after the page has its fit width. The saved offsets are
 // in the zoomed viewport, including the scroll range of a fixed list.
 let resume=${JSON.stringify(place.zoom ?? null)};
 function restore(){
  if(resume&&!moved){
   window.dispatchEvent(new CustomEvent("reader-resume",{detail:resume}));
   resume=null;
  }
  place();
 }
 function place(){
  if(moved||resume)return;
  inner.forEach(function(entry){
   var el=root;
   for(var i=0;i<entry.length-1&&el;i++)el=el.children[entry[i]];
   if(el&&el!==root)el.scrollTop=entry[entry.length-1];
  });
  if(top||${!!place.zoom})window.scrollTo(${place.zoom?.left ?? 0},top * ${read.range && offset(read.range) ? "(Math.max(0,root.scrollHeight-innerHeight)/"+read.range+")" : "1"});
 }
 function path(el){
  var steps=[];
  for(;el&&el!==root&&el.parentElement;el=el.parentElement)steps.unshift(Array.prototype.indexOf.call(el.parentElement.children,el));
  return el===root&&steps.length<=${maxDepth}?steps:null;
 }
 function fit(){
  var width=root.clientWidth,full=root.scrollWidth;
  if(!width)return window.addEventListener("resize",fit,{once:true});
  if(full>width+2&&full<=1e6){
   root.style.setProperty("zoom",String(width/full),"important");
   // Paseo's own value makes iOS keep the text at full size inside the smaller boxes.
   if(CSS.supports("-webkit-touch-callout","none"))root.style.setProperty("-webkit-text-size-adjust","auto","important");
  }
  restore();
 }
 // A zoom scrolls to hold the point under the fingers. Keep reporting
 // that position, but leave the toolbar alone until the next gesture.
 let zooming=false,level=1;
 window.addEventListener("reader-zoom",e=>{
  zooming=true;
  level=e.detail;
  schedule();
 });
 for(const type of ["touchstart","wheel"])window.addEventListener(type,()=>{moved=true;zooming=false},{passive:true});
 // Preserve the final line when a reader toolbar returns. Keep ordinary
 // scroll offsets unchanged away from the bottom.
 // A resize can run before the pending scroll event. Check the actual
 // offset against the previous viewport while it still describes the end.
 const atEnd=new WeakSet();
 let priorHeight=innerHeight;
 window.addEventListener("resize",function(){
   if(innerHeight<priorHeight && scrollY>0 && scrollY+priorHeight>=root.scrollHeight-2)
     window.scrollTo(scrollX,root.scrollHeight);
   // A fixed shell scrolls its own list. Keep the end attached when
   // the toolbar takes back space, without treating the correction as input.
   if(innerHeight<priorHeight)for(const el of seen){
     if(!atEnd.has(el)||el.scrollTop+el.clientHeight>=el.scrollHeight-1)continue;
     zooming=true;
     el.scrollTop=el.scrollHeight;
   }
   priorHeight=innerHeight;
 });
 window.addEventListener("scroll",function(event){
  var el=event.target;
  if(el&&el.nodeType===1&&el!==root){
   if(el.scrollTop>0&&el.scrollTop+el.clientHeight>=el.scrollHeight-1)atEnd.add(el);
   else atEnd.delete(el);
   seen=seen.filter(function(x){return x!==el});seen.push(el);if(seen.length>${maxInner})seen.shift();
  }
  schedule();
 },{passive:true,capture:true});
 function schedule(){
  if(!timer)timer=setTimeout(report,150);
 }
 function report(){
   clearTimeout(timer);
   timer=0;
   var lists=[];
   seen.forEach(function(el){var steps=path(el);if(steps)lists.push(steps.concat(Math.round(el.scrollTop)))});
   const message={type:"${placeType}",frame:${frame},top:Math.round(window.scrollY),inner:lists};
   ${trackRange ? "message.range=Math.max(0,root.scrollHeight-innerHeight);" : ""}
   if(level>1)message.zoom={level,left:Math.max(0,Math.round(scrollX))};
   if(zooming)message.zooming=true;
   window.parent.postMessage(message,"*");
 }
 // A mode switch can follow a pinch before the next scroll report.
 window.addEventListener("touchend",()=>{if(timer)report()},{passive:true});
 doc.addEventListener("DOMContentLoaded",function(){
  place();
  if(${deviceWidth}){if(fonts&&fonts.status==="loading")fonts.ready.then(fit);else fit()}else restore();
 },{once:true});
 window.addEventListener("load",place,{once:true});
})()</script>`;
}

const maxInner = 8, maxDepth = 64, maxTop = 1e6;
const offset = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= maxTop;

/** The reading place a phone page reported, or undefined for any other message. */
export function readPlace(message: unknown, frame: number): (Place & { zooming?: boolean }) | undefined {
  if (typeof message !== "object" || message === null) return;
  const { type, frame: from, top, range, zooming, inner = [] } = message as Record<string, unknown>;
  if (type !== placeType || from !== frame || !Number.isSafeInteger(frame)) return;
  if (typeof top !== "number" || !Number.isFinite(top) || top < 0) return;
  if (!Array.isArray(inner) || inner.length > maxInner) return;
  for (const entry of inner)
    if (!Array.isArray(entry) || entry.length < 2 || entry.length > maxDepth + 1 || !entry.every(offset)) return;
  const zoom = (message as { zoom?: { level?: unknown; left?: unknown } }).zoom;
  const { level, left } = zoom ?? {};
  return {
    ...(zooming === true ? { zooming } : {}),
    ...(offset(range) ? { range } : {}),
    ...(typeof level === "number" && level > 1 && level <= 100 && offset(left) ? { zoom: { level, left } } : {}),
    top: Math.min(Math.round(top), maxTop),
    inner: inner as number[][],
  };
}
