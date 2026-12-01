import type { ExtraProps } from "react-markdown";

type Element = NonNullable<ExtraProps["node"]>;
const blockTags = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ol", "ul", "li", "blockquote", "pre", "table", "tr", "td", "th", "hr"]);

// Each text run belongs only to its nearest positioned block. Child-node
// paths address repeated text and bypass generated citation controls.
export function artifactSourceBlocks(sourceOffset: (offset: number) => number, content: string) {
  return () => (root: Pick<Element, "children">) => {
    function visit(parent: Pick<Element, "children">, entries: string[], base: number, path: string) {
      parent.children.forEach((node, index) => {
        const address = path ? path + "." + index : String(index);
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        const from = start === undefined ? undefined : sourceOffset(start);
        const to = end === undefined ? undefined : sourceOffset(end);
        if (node.type === "text") {
          if (from !== undefined && to !== undefined) entries.push(`${address}:${from-base}:${to-base}`);
          return;
        }
        if (node.type !== "element") return;
        if (blockTags.has(node.tagName) && from !== undefined && to !== undefined) {
          node.properties["data-source-start"] = from;
          node.properties["data-source-end"] = to;
          const runs: string[] = [];
          visit(node, runs, from, "");
          // The default is one text child covering the entire block.
          if (runs.length !== 1 || runs[0] !== `0:0:${to-from}`) {
            node.properties["data-source-runs"] = runs.join(" ");
          }
        } else if (node.tagName === "code" && from !== undefined && to !== undefined &&
            node.children.length === 1 && node.children[0]?.type === "text") {
          // mdast-to-hast positions the code element, not its text child.
          // Prove a literal payload against the parser's bounded code span.
          const raw = content.slice(from, to);
          const fenced = "tagName" in parent && parent.tagName === "pre";
          const prefix = fenced ? /^(?:`{3,}|~{3,})[^\r\n]*(?:\r\n|\n|\r)/.exec(raw) : /^`+/.exec(raw);
          const value = node.children[0].value;
          const payload = fenced && value.endsWith("\n") ? value.slice(0, -1) : value;
          if (prefix && payload && raw.startsWith(payload, prefix[0].length)) {
            const begin = from + prefix[0].length - base;
            entries.push(`${address}.0:${begin}:${begin + payload.length}`);
          } else {
            entries.push(`?:${from-base}:${to-base}`);
          }
        } else {
          visit(node, entries, base, address);
        }
      });
    }
    visit(root, [], 0, "");
  };
}
