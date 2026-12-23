import type { Snapshot } from "../shared/poster";

// Fill the board, whatever size, frame or effects the page gives this element.
const fill =
  "position:absolute;z-index:-2147483648;inset:0;display:block;width:auto;height:auto;min-width:0;min-height:0;max-width:none;max-height:none;margin:0;padding:0;border:0;border-radius:0;box-shadow:none;transform:none;filter:none;opacity:1;visibility:visible";
const important = (css: string) => css.replace(/;|$/g, "!important$&");

// Inside the image the page isn't the document root, so a browser neither paints its canvas nor
// spreads the page's colour over it. Put both behind the page: the canvas, white unless the page
// asks for a dark one, then the body's colour, then html's, which wins when both are set.
function backdrop({ documentElement, body }: Document) {
  function layer(element: HTMLElement, css = "") {
    const copy = element.cloneNode() as HTMLElement;
    copy.setAttribute("style", (element.getAttribute("style") ?? "") + ";" + important(fill + css));
    copy.setAttribute("data-still", "");
    return copy;
  }
  const canvas = layer(documentElement, ";background:Canvas");
  canvas.append(layer(body));
  return [canvas, layer(documentElement)];
}

// Note beside each background whether it paints, so the cascade can tell `behind` what html ends up
// with. Comments and quoted text are passed over.
const noteColour = (css: string) =>
  css.replace(/"(?:\\[^]|[^"\\\n])*"?|'(?:\\[^]|[^'\\\n])*'?|(\/\*[^]*?(?:\*\/|$)|^|[{};])(\s*)(background(?:-color|-image)?\s*:\s*((?:none|transparent|initial|unset)(?=\s*(?:[!;}]|$)))?)?/gi,
    (all, start, space, colour, empty) => colour ? `${start}${space}--still-colour:${empty ? 0 : 1};${colour}` : all);

// The backdrop has already painted html's colour, and body's too unless html has one. Painting it
// again in the page would cover content at a negative z-index, which the live view shows.
const behind =
  "html:not([data-still],#_){background:none!important}" +
  "@container not style(--still-colour:1){body:not([data-still],#_){background:none!important}}";

// Text starts in the colour for the page's own scheme, as at a document's root. Any page rule wins.
const ink = "@layer{:where(html){color:CanvasText}}";

// An image has to be XML, which draws nothing at all over one name, comment or character that HTML
// lets pass. Names the parser put in a namespace, such as an svg's xlink:href, are sound.
function dropUnsound(doc: Document) {
  const sound = (name: string) => /^[a-z_][\w.-]*$/i.test(name) && name !== "xmlns";
  const comments = doc.createNodeIterator(doc, NodeFilter.SHOW_COMMENT);
  for (let node; (node = comments.nextNode()); ) (node as Comment).remove();
  doc.querySelectorAll("*").forEach((element) => {
    const attrs = Array.from(element.attributes).filter((attr) => {
      const keep = attr.namespaceURI || sound(attr.name);
      if (!keep) element.removeAttributeNode(attr);
      return keep;
    });
    if (sound(element.localName)) return;
    const plain = doc.createElementNS(element.namespaceURI, "still-tag");
    attrs.forEach((attr) => plain.setAttribute(attr.name, attr.value));
    plain.append(...Array.from(element.childNodes));
    element.replaceWith(plain);
  });
}

// Serialize validated HTML in a detached document with no browsing context.
// SVG image mode cannot run code, follow links or fetch nested resources.
// Unlike even a script-disabled iframe, an image cannot retain a hung renderer.
export function still({ html, width, height }: Snapshot) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  dropUnsound(doc);
  // The image's own root takes the page's :root rules, so let html have them too.
  doc.querySelectorAll("style").forEach((sheet) => {
    sheet.textContent = noteColour(sheet.textContent.replace(/:root\b/g, ":is(:root,html)"));
  });
  const inline = doc.documentElement.getAttribute("style");
  if (inline) doc.documentElement.setAttribute("style", noteColour(inline));
  const xml = new XMLSerializer();
  const page = [...backdrop(doc), doc.documentElement].map((part) => xml.serializeToString(part)).join("")
    .replace(/[^\t\n\r\x20-\uFFFD]/g, "");
  // A board's svg rules for icons also match this outer image. Keep the
  // viewport fixed while leaving every SVG inside the board untouched.
  const style = `all:initial!important;display:block!important;width:${width}px!important;height:${height}px!important`;
  const svg = `<svg style="${style}" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><style>${ink}[data-still]::before,[data-still]::after{display:none!important}${behind}</style><foreignObject width="${width}" height="${height}">${page}</foreignObject></svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}
