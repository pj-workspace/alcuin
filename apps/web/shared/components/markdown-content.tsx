"use client";

import type { Components, ExtraProps } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { clsx } from "clsx";
import { createContext, memo, useContext, useMemo, type ComponentProps, type ReactNode } from "react";

import { AnswerCodeBlock } from "./answer-code-block";
import { artifactSourceBlocks } from "@/shared/lib/markdown-source-blocks";
import { prepareArtifactMarkdown, preprocessMarkdown } from "@/shared/lib/markdown";

type LinkRenderer = (link: { href?: string; children: ReactNode }) => ReactNode | undefined;
type MarkdownVariant = "answer" | "thinking" | "artifact" | "transcript";
const LinkRendererContext = createContext<LinkRenderer | undefined>(undefined);
export const MarkdownQuoteAction = createContext<((quote: string) => ReactNode) | undefined>(undefined);
type ParserProps = {
  content: string;
  withSourcePositions?: boolean;
  variant: MarkdownVariant;
  remarkPlugins?: NonNullable<Parameters<typeof ReactMarkdown>[0]["remarkPlugins"]>;
  urlTransform?: Parameters<typeof ReactMarkdown>[0]["urlTransform"];
};
const noPlugins: NonNullable<ParserProps["remarkPlugins"]> = [];

// Keep the component identity stable so an opened citation retains its real DOM anchor.
function MarkdownLink({ node, children, ...props }: ComponentProps<"a"> & ExtraProps) {
  void node;
  const renderLink = useContext(LinkRendererContext);
  return renderLink?.({ href: props.href, children })
    ?? <a target="_blank" rel="noreferrer" {...props}>{children}</a>;
}

type SyntaxNode = NonNullable<ExtraProps["node"]>["children"][number];

// Only prose has an unambiguous reading order. Links, tables and code blocks
// keep their own interactions and cannot contribute a passage accidentally.
function quoteText(node: SyntaxNode): string | undefined {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return undefined;
  if (node.tagName === "br") return "\n";
  if (!["p", "strong", "em", "code"].includes(node.tagName)) return undefined;
  const parts = node.children.map(quoteText);
  if (parts.includes(undefined)) return undefined;
  return parts.join("");
}

function MarkdownBlockquote({ node, children, ...props }: ComponentProps<"blockquote"> & ExtraProps) {
  const action = useContext(MarkdownQuoteAction);
  const text = action && node?.children.map(quoteText);
  const control = text && !text.includes(undefined) ? action(text.join("").trim()) : null;
  return <><blockquote {...props}>{children}</blockquote>{control}</>;
}

const components: Components = {
  table: ({ node, children, ...props }) => {
    void node;
    return <div className="markdown-table-wrap"><table {...props}>{children}</table></div>;
  },
  a: MarkdownLink,
  blockquote: MarkdownBlockquote,
};

const answerComponents: Components = { ...components, pre: AnswerCodeBlock };
// Inherited messages are text snapshots. Media and source interactions belong to the original turn.
const transcriptComponents: Components = {
  ...components,
  img: ({ alt }) => alt || null,
  a: ({ children }) => <>{children}</>,
};
const renderers = { answer: answerComponents, thinking: components, artifact: components, transcript: transcriptComponents };

// Source metadata and popover state flow to MarkdownLink through context. They
// do not invalidate the Markdown syntax tree or replace its existing anchors.
const ParsedMarkdown = memo(function ParsedMarkdown({ content, withSourcePositions, variant, remarkPlugins = noPlugins, urlTransform }: ParserProps) {
  const plugins = useMemo(() => [remarkGfm, ...remarkPlugins], [remarkPlugins]);
  const prepared = useMemo(() => withSourcePositions ? prepareArtifactMarkdown(content) : undefined, [withSourcePositions, content]);
  const sourcePlugins = useMemo(() => prepared ? [artifactSourceBlocks(prepared.sourceOffset, content)] : undefined, [prepared, content]);
  return <ReactMarkdown rehypePlugins={sourcePlugins} remarkPlugins={plugins} urlTransform={urlTransform} components={renderers[variant]}>
    {prepared?.markdown ?? preprocessMarkdown(content)}
  </ReactMarkdown>;
});

export function MarkdownContent({
  content,
  variant = "answer",
  renderLink,
  withSourcePositions = false,
  remarkPlugins = noPlugins,
  urlTransform,
}: {
  content: string;
  variant?: MarkdownVariant;
  renderLink?: LinkRenderer;
  withSourcePositions?: boolean;
  remarkPlugins?: NonNullable<Parameters<typeof ReactMarkdown>[0]["remarkPlugins"]>;
  urlTransform?: Parameters<typeof ReactMarkdown>[0]["urlTransform"];
}) {
  return <LinkRendererContext.Provider value={renderLink}><div className={clsx("markdown-content", `markdown-${variant}`)}>
    <ParsedMarkdown variant={variant} withSourcePositions={withSourcePositions} content={content} remarkPlugins={remarkPlugins} urlTransform={urlTransform} />
  </div></LinkRendererContext.Provider>;
}
