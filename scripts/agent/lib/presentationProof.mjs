import { createRequire } from "node:module";

const requireParser = createRequire(new URL("../parser/package.json", import.meta.url));
const TEXT_TAGS = new Set(["div", "span", "p", "h1", "h2", "h3", "h4", "h5", "h6", "small", "strong", "em", "label", "button", "li", "dt", "dd", "th", "td"]);
const ATTRIBUTE_TAGS = new Set([...TEXT_TAGS, "input", "textarea", "section", "header", "footer", "main", "aside", "nav", "article", "ul", "ol", "table", "form"]);
const COPY_ATTRIBUTES = new Set(["aria-label", "title", "placeholder"]);
const LOCATION = new Set(["start", "end", "loc", "extra", "leadingComments", "innerComments", "trailingComments", "comments"]);
const SAFE_CLASS = /^(?:(?:gap|space-[xy]|p[xytrblse]?|m[xytrblse]?)-(?:0|0\.5|1|1\.5|2|2\.5|3|3\.5|4|5|6|7|8|9|10|12)|text-(?:xs|sm|base|lg|xl|2xl|3xl|left|center|right)|font-(?:normal|medium|semibold|bold)|leading-(?:none|tight|snug|normal|relaxed|loose))$/;
const tagName = node => node?.name?.type === "JSXIdentifier" ? node.name.name : null;
const safeCopy = value => typeof value === "string" && value.trim().length > 0 && !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value);

function normalize(node, parent) {
  if (Array.isArray(node)) return node.map(child => normalize(child, parent));
  if (!node || typeof node !== "object") return node;

  if (node.type === "JSXText" && TEXT_TAGS.has(tagName(parent?.openingElement)) && safeCopy(node.value)) {
    return { type: "JSXText", presentation: true };
  }
  if (node.type === "JSXAttribute" && ATTRIBUTE_TAGS.has(tagName(parent)) && node.name?.type === "JSXIdentifier" && node.value?.type === "StringLiteral") {
    const name = node.name.name;
    const value = node.value.value;
    if (COPY_ATTRIBUTES.has(name) && safeCopy(value)) return { type: "JSXAttribute", name, presentation: true };
    if (name === "className") {
      const fixed = value.trim().split(/\s+/).filter(token => token && !SAFE_CLASS.test(token));
      return { type: "JSXAttribute", name, fixed };
    }
  }

  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (!LOCATION.has(key)) out[key] = normalize(value, node);
  }
  return out;
}

/** Accept only source changes confined to literal presentation on native JSX elements. */
export function provePresentationOnly(before, after) {
  if (typeof before !== "string" || typeof after !== "string" || before === after ||
      Buffer.byteLength(before) > 250_000 || Buffer.byteLength(after) > 250_000) return false;
  try {
    const { parse } = requireParser("@babel/parser");
    const ast = source => parse(source, { sourceType: "module", plugins: ["jsx"] });
    return JSON.stringify(normalize(ast(before))) === JSON.stringify(normalize(ast(after)));
  } catch {
    return false;
  }
}
