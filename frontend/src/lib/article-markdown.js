import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

export function splitArticleMarkdown(markdown) {
  const header = markdown.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m);
  if (header?.index === 0 && /^\s*[\w-]+\s*:/m.test(header[1])) {
    return { header: header[0], body: markdown.slice(header[0].length) };
  }
  return { header: "", body: markdown };
}

export function parseArticleMarkdown(markdown) {
  return parser.parse(markdown);
}

function comparableMarkdown(value) {
  if (Array.isArray(value)) return value.map(comparableMarkdown);
  if (!value || typeof value !== "object") return value;

  const entries = Object.entries(value)
    .filter(([key, entry]) => key !== "position" && entry != null)
    .sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries.map(([key, entry]) => [key, comparableMarkdown(entry)]));
}

export function sameMarkdownContent(original, serialized) {
  const compare = (value) => JSON.stringify(comparableMarkdown(parser.parse(value)));
  return compare(original) === compare(serialized);
}

export function articleImageUrl(src, basePath) {
  if (!src) return undefined;
  if (src.startsWith("/") || /^https?:/i.test(src)) return src;
  if (/^[a-z][\da-z+.-]*:/i.test(src)) return undefined;
  return `${basePath}${src.replace(/^\.\//, "")}`;
}
