// HtmlFrame disables built-in Android zoom. Keep ordinary one-finger scrolling
// native. A pinch scales the inert document around the two fingers' midpoint.
// Only trusted layout numbers are interpolated, never markup or page data.
export function readerZoom(scale: number, viewportScaled: boolean, tapFrame?: number, android = false) {
  return `<style>html:root,body,body *{touch-action:pan-x pan-y!important}
html:root[data-reader-zoom],html[data-reader-zoom] body,html[data-reader-zoom] body *{touch-action:pan-y!important}</style>
<script>(function(){
 const root = document.documentElement;
 const fit = ${scale}, viewport = ${viewportScaled ? scale : 1};
 let tapTimer, base, width, previousWidth, priority, level = 1, pair, down, last;
 // Android can clamp horizontal scroll to zero even when the scaled page
 // overflows. Translate that axis in page units and leave vertical scroll native.
 const translated=${android};
 let left=0, priorTranslate, translatePriority;
 function horizontal(){return translated?left:scrollX}
 function move(x,y){
   if(!translated)return window.scrollTo(x,y);
   left=Math.max(0,Math.min(x,width*base*(level-1)));
   root.style.setProperty("translate",level===1?priorTranslate:(-left/(base*level))+"px",level===1?translatePriority:"important");
   window.scrollTo(0,y);
 }
 function point(t){ return {x:t.clientX,y:t.clientY}; }
 function distance(a,b){ return Math.hypot(a.x-b.x,a.y-b.y); }
 function fingers(t){
   const a=point(t[0]), b=point(t[1]);
   return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,d:Math.max(1,distance(a,b))};
 }
 function anchor(p){
   return {x:(horizontal()+p.x)/level,y:(scrollY+p.y)/level,level:level,d:p.d};
 }
 function zoom(next, p, origin){
   if(!base) {
     base=parseFloat(getComputedStyle(root).zoom)||1;
     priorTranslate=root.style.getPropertyValue("translate");
     translatePriority=root.style.getPropertyPriority("translate");
     width=root.getBoundingClientRect().width/base;
     previousWidth=root.style.getPropertyValue("width");
     priority=root.style.getPropertyPriority("width");
   }
   level=Math.max(1,Math.min(Math.max(5,1/(base*viewport)),next));
   root.toggleAttribute("data-reader-zoom",level>1);
   if(level===1) {
     root.style.setProperty("width",previousWidth,priority);
     root.style.setProperty("zoom",String(base),"important");
   } else {
     // Lock a responsive page at its unzoomed width so text does not reflow.
     root.style.setProperty("width",width+"px","important");
     root.style.setProperty("zoom",String(base*level),"important");
     if(CSS.supports("-webkit-touch-callout","none"))
       root.style.setProperty("-webkit-text-size-adjust","auto","important");
   }
   move(origin.x*level-p.x,origin.y*level-p.y);
 }
 window.addEventListener("touchstart",function(e){
   if(e.touches.length===1){down=point(e.touches[0]);down.time=Date.now();down.left=horizontal();return}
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
   move(down.left-dx,scrollY);
 }
 // Pointer events arrive before Android's touch slop threshold.
 if(translated)window.addEventListener("pointermove",function(e){
   if(down&&level>1&&e.pointerType==="touch")drag(e);
 });
 window.addEventListener("touchmove",function(e){
   if(pair&&e.touches.length===2){
     if(e.cancelable)e.preventDefault();
     const p=fingers(e.touches);
     zoom(pair.level*p.d/pair.d,p,pair);
   } else if(down&&e.touches.length===1){
     drag(e.touches[0]);
     if(down&&down.pan&&e.cancelable)e.preventDefault();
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
     ${tapFrame === undefined ? "" : `tapTimer=setTimeout(()=>window.parent.postMessage({type:"slide-tap",frame:${tapFrame}},"*"),350);`}
   }
 },{passive:false});
 window.addEventListener("touchcancel",function(){pair=last=down=null});
})();</script>`;
}
