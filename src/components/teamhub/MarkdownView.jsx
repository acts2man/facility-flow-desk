import React from "react";
import ReactMarkdown from "react-markdown";

// Renders KB article markdown with Tailwind-styled elements. The repo has no
// @tailwindcss/typography plugin, so each element is styled explicitly via the
// react-markdown `components` map (keeps light/dark theming via the existing
// foreground / muted-foreground tokens). Images render from kb-images public URLs.
const components = {
  h1: (props) => <h1 className="text-2xl font-bold text-foreground mt-6 mb-3 first:mt-0" {...props} />,
  h2: (props) => <h2 className="text-lg font-semibold text-foreground mt-6 mb-2 border-b border-border pb-1" {...props} />,
  h3: (props) => <h3 className="text-base font-semibold text-foreground mt-4 mb-2" {...props} />,
  p: (props) => <p className="text-sm text-foreground/90 leading-relaxed my-3" {...props} />,
  ul: (props) => <ul className="list-disc pl-6 my-3 space-y-1 text-sm text-foreground/90" {...props} />,
  ol: (props) => <ol className="list-decimal pl-6 my-3 space-y-1 text-sm text-foreground/90" {...props} />,
  li: (props) => <li className="leading-relaxed" {...props} />,
  strong: (props) => <strong className="font-semibold text-foreground" {...props} />,
  em: (props) => <em className="italic" {...props} />,
  a: (props) => <a className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer" {...props} />,
  code: (props) => <code className="rounded bg-muted px-1.5 py-0.5 text-[0.85em] font-mono" {...props} />,
  blockquote: (props) => <blockquote className="border-l-4 border-border pl-4 italic text-muted-foreground my-3" {...props} />,
  hr: () => <hr className="my-6 border-border" />,
  img: (props) => <img className="max-w-full rounded-md border border-border my-3" {...props} />,
  table: (props) => (
    <div className="overflow-x-auto my-3">
      <table className="w-full text-sm border-collapse" {...props} />
    </div>
  ),
  th: (props) => <th className="border border-border px-2 py-1 text-left font-semibold bg-muted" {...props} />,
  td: (props) => <td className="border border-border px-2 py-1" {...props} />,
};

export default function MarkdownView({ children }) {
  return <ReactMarkdown components={components}>{children || ""}</ReactMarkdown>;
}
