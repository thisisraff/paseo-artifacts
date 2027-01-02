import type { ReaderPage } from "./fit-board";

// HtmlFrame disables built-in Android zoom. Keep ordinary one-finger scrolling
// native. A pinch scales the inert document around the two fingers' midpoint.
// Only trusted layout numbers are interpolated, never markup or page data.
export function readerZoom(scale: number, ios: boolean, page: ReaderPage) {
  const { android = false, frame = 0, deviceWidth } = page;
  const viewportScaled = ios && !deviceWidth;
  // Keep the Android WebView at device scale while the document paints the zoom.
  const viewport = android
    ? '<meta name="viewport" content="width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1">'
    : "";
  return `${viewport}<style>html:root,body,body *{touch-action:pan-x pan-y!important}
html:root[data-reader-zoom],html[data-reader-zoom] body,html[data-reader-zoom] body *{touch-action:pan-y!important}</style>
<script>(function(){
 const root = document.documentElement;
 const fit = ${scale}, viewport = ${viewportScaled ? scale : 1};
 let tapTimer, base, previous, level = 1, pair, down, last;
 const nativePan=${android}, responsive=${deviceWidth};
 function point(t){return {x:t.clientX,y:t.clientY};}
 function distance(a,b){ return Math.hypot(a.x-b.x,a.y-b.y); }
 function fingers(t){
   const a=point(t[0]), b=point(t[1]);
   return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,distance(a,b))};
 }
 function anchor(p){
   return {x:(scrollX+p.x)/level,y:(scrollY+p.y)/level,level,d:p.d};
 }
 if(nativePan)window.addEventListener("message",function(e){
   const m=e.data;
   if(!pair&&m&&m.type==="reader-pan"&&m.frame===${frame}&&Number.isFinite(m.left))
     window.scrollTo(m.left,scrollY);
 });
 function zoom(next, p, origin){
   if(!base) {
     base=parseFloat(getComputedStyle(root).zoom)||1;
     const keys=responsive?["scale","transform-origin"]:["zoom","-webkit-text-size-adjust"];
     previous=keys.map(key=>[key,root.style.getPropertyValue(key),root.style.getPropertyPriority(key)]);
   }
   level=Math.max(1,Math.min(Math.max(5,1/(base*viewport)),next));
   root.toggleAttribute("data-reader-zoom",level>1);
   if(level===1) {
     for(const [key,value,priority] of previous)root.style.setProperty(key,value,priority);
   } else if(!responsive) {
     // Recorded widths and viewport units are already fixed. CSS zoom
     // also scales the page background, which a transform leaves behind.
     root.style.setProperty("zoom",String(base*level),"important");
     if(CSS.supports("-webkit-touch-callout","none"))
       root.style.setProperty("-webkit-text-size-adjust","auto","important");
   } else {
     // Scale the painted page without changing the layout viewport or
     // recomputing viewport units, including a full-height cover.
     root.style.setProperty("transform-origin","top left","important");
     root.style.setProperty("scale",String(level),"important");
   }
   window.dispatchEvent(new Event("reader-zoom"));
   window.scrollTo(origin.x*level-p.x,origin.y*level-p.y);
   if(nativePan)window.parent.postMessage({type:"reader-zoom",frame:${frame},level,left:scrollX},"*");
 }
 window.addEventListener("touchstart",function(e){
   if(e.touches.length===1){down=point(e.touches[0]);down.time=Date.now();down.left=scrollX;return}
   clearTimeout(tapTimer);last=down=null;
   if(e.touches.length===2){
     pair=anchor(fingers(e.touches));
     if(e.cancelable)e.preventDefault();
   }
 },{passive:false});
 function drag(p){
   const dx=p.clientX-down.x, dy=p.clientY-down.y;
   if(!down.pan&&Math.hypot(dx,dy)<=5)return;
   last=null;
   if(!down.pan&&(level<=1||Math.abs(dx)<=Math.abs(dy))){down=null;return}
   down.pan=true;
   if(!nativePan)window.scrollTo(down.left-dx,scrollY);
 }
 window.addEventListener("touchmove",function(e){
   if(pair&&e.touches.length===2){
     if(e.cancelable)e.preventDefault();
     const p=fingers(e.touches);
     zoom(pair.level*p.d/pair.d,p,pair);
   } else if(down&&e.touches.length===1){
     drag(e.touches[0]);
     if(!nativePan&&down&&down.pan&&e.cancelable)e.preventDefault();
   }
 },{passive:false});
 window.addEventListener("touchend",function(e){
   if(pair){if(e.touches.length<2)pair=null;down=last=null;return}
   const p=down;
   down=null;
   if(!p||p.pan||e.touches.length||Date.now()-p.time>300)return;
   if(last&&p.time-last.time<340&&distance(p,last)<30){
     if(e.cancelable)e.preventDefault();
     clearTimeout(tapTimer);
     const actual=1/((base||parseFloat(getComputedStyle(root).zoom)||fit)*viewport);
     zoom(level>1.001?1:actual,p,anchor(p));
     last=null;
   } else {
     last=p;
     ${page.comments ? "" : `tapTimer=setTimeout(()=>window.parent.postMessage({type:"reader-tap",frame:${frame}},"*"),350);`}
   }
 },{passive:false});
 window.addEventListener("touchcancel",function(){pair=last=down=null});
})();</script>`;
}
