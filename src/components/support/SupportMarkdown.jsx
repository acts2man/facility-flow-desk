import React from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";

// Renders a support ticket message / description as sanitized markdown.
//
// Safety model (this is user-generated content):
//  - react-markdown v9 does NOT parse raw HTML unless rehype-raw is added — we
//    don't add it, so any <script>/<img onerror>/etc. in the text is inert.
//  - `allowedElements` whitelists only light formatting; anything else (headings,
//    images, tables, html) is dropped. `unwrapDisallowed` keeps the inner text.
//  - `urlTransform` restricts link/any URLs to http(s) and mailto — javascript:,
//    data:, etc. are stripped. Links open in a new tab with rel=noopener.
//  - remark-breaks turns single newlines into <br> so line breaks stay meaningful
//    (plain text is valid markdown, so old plain-text messages render unchanged).
//
// No remark-gfm: keeps the surface minimal (no tables/autolinks/raw HTML). Bold,
// italic, lists, blockquote, inline code, and [text](url) links all work via
// CommonMark.

const ALLOWED_ELEMENTS = [
  "p", "br", "strong", "em", "b", "i", "a",
  "code", "pre", "ul", "ol", "li", "blockquote",
];

function safeUrl(url) {
  const u = String(url || "").trim();
  return /^(https?:|mailto:)/i.test(u) ? u : "";
}

const components = {
  a: ({ href, children, ...props }) => {
    const safe = safeUrl(href);
    if (!safe) return <span {...props}>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer" {...props}>
        {children}
      </a>
    );
  },
  // Belt-and-suspenders: even though `img` isn't whitelisted, never render one.
  img: () => null,
};

// Compact, chat-friendly styling via arbitrary child selectors so we don't need a
// typography plugin. Inherits color from the surrounding bubble.
const WRAP =
  "text-sm leading-relaxed break-words " +
  "[&_p]:my-0 [&_p+p]:mt-2 " +
  "[&_ul]:my-1 [&_ul]:pl-5 [&_ul]:list-disc [&_ol]:my-1 [&_ol]:pl-5 [&_ol]:list-decimal [&_li]:my-0.5 " +
  "[&_blockquote]:border-l-2 [&_blockquote]:border-black/20 [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:opacity-90 " +
  "[&_code]:rounded [&_code]:bg-black/10 [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.85em] [&_code]:font-mono " +
  "[&_pre]:rounded [&_pre]:bg-black/10 [&_pre]:p-2 [&_pre]:overflow-x-auto [&_pre]:text-[0.85em] " +
  "[&_a]:underline [&_a]:underline-offset-2";

export default function SupportMarkdown({ children, className = "" }) {
  return (
    <div className={`${WRAP} ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={[remarkBreaks]}
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        urlTransform={safeUrl}
        components={components}
      >
        {children || ""}
      </ReactMarkdown>
    </div>
  );
}
