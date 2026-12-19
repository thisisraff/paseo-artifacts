import { useId, useState, type CSSProperties } from "react";
import { fromRuntimeSchema, type ElementInfo } from "../shared/runtime-protocol";
import { Frame } from "./canvas.web";
import type { Page } from "./canvas-types";
import { partAt, stepPart, type SlidePart } from "./slide-parts";

const size = (value: number, total: number) => (100 * value) / total + "%";

// People see the still. The invisible frame below only measures where its parts are.
export function SlideParts({
  page,
  html,
  parts,
  selected,
  measure,
  select,
}: {
  page: Page;
  html: string;
  parts: SlidePart[];
  selected?: string;
  measure: (elements: ElementInfo[]) => void;
  select: (element?: string) => void;
}) {
  const id = useId();
  const [hovered, hover] = useState<string>();
  const { width, height } = page;
  const option = (index: number) => id + "-" + index;
  const at = parts.findIndex((part) => part.element === selected);
  const under = (e: React.MouseEvent) =>
    partAt(parts, e.currentTarget.getBoundingClientRect(), width, e.clientX, e.clientY)?.element;
  const fill: CSSProperties = { position: "absolute", inset: 0 };
  return (
    <>
      <div
        inert
        aria-hidden
        style={{ position: "absolute", top: 0, left: 0, display: "flex", width, height, opacity: 0 }}
      >
        <Frame
          key={page.sourceRevision}
          html={html}
          id={page.id}
          zoom={1}
          controls={null}
          sourceIds={page.sourceIds}
          onMessage={(event) => {
            const message = fromRuntimeSchema.safeParse(event).data;
            // Presenting hides the editor, which reports an empty page.
            if (message?.type === "geometry" && message.board === page.id && message.elements.length)
              measure(message.elements);
          }}
        />
      </div>
      {parts.length > 0 && (
        <div
          className="artifacts-slide-parts"
          role="listbox"
          tabIndex={0}
          aria-label="Part of the slide to ask about"
          aria-activedescendant={option(at)}
          style={{ ...fill, cursor: hovered ? "pointer" : "default" }}
          onPointerMove={(e) => hover(under(e))}
          onPointerLeave={() => hover(undefined)}
          onClick={(e) => select(under(e))}
          onKeyDown={(e) => {
            if (!/^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key) || e.altKey || e.ctrlKey || e.metaKey)
              return;
            e.preventDefault();
            select(stepPart(parts, selected, e.key));
          }}
        >
          <style>{`.artifacts-slide-parts:focus{outline:none}.artifacts-slide-parts:focus-visible{outline:2px solid #3984ff;outline-offset:-2px}`}</style>
          <div id={option(-1)} role="option" aria-selected={at < 0} aria-label="Whole slide" style={fill} />
          {parts.map((part, index) => (
            <div
              key={part.element}
              id={option(index)}
              role="option"
              aria-selected={index === at}
              aria-label={part.label}
              style={{
                position: "absolute",
                left: size(part.left, width),
                top: size(part.top, height),
                width: size(part.width, width),
                height: size(part.height, height),
                boxSizing: "border-box",
                outlineOffset: -2,
                outline:
                  index === at
                    ? "2px solid #3984ff"
                    : part.element === hovered
                      ? "2px dashed #3984ff"
                      : undefined,
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}
