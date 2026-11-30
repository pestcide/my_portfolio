import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import { articleImageUrl, splitArticleMarkdown } from "@/lib/article-markdown";

import "highlight.js/styles/github.css";
import "katex/dist/katex.min.css";
import "../pages/markdown.css";

function CodeBlock({ children }) {
  const ref = useRef(null);
  const [copied, setCopied] = useState(false);
  const codeEl = Array.isArray(children) ? children[0] : children;
  const lang = codeEl?.props?.className?.match(/language-([\w-]+)/)?.[1];

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(ref.current?.innerText || "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="relative group/code">
      {lang && (
        <span className="absolute top-2.5 right-14 text-[10px] uppercase tracking-widest text-ink-faint select-none">
          {lang}
        </span>
      )}
      <button
        type="button"
        onClick={onCopy}
        className="absolute top-2 right-3 text-[11px] text-ink-faint hover:text-clay-dark transition"
      >
        {copied ? "已复制" : "复制"}
      </button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

function displayArticleTitle({ title, fallbackTitle }) {
  return (tree) => {
    const heading = tree.children.find((node) => node.type === "element" && node.tagName === "h1");
    if (heading && title) {
      heading.children = [{ type: "text", value: title }];
    } else if (!heading && (title || fallbackTitle)) {
      tree.children.unshift({
        type: "element", tagName: "h1", properties: {},
        children: [{ type: "text", value: title || fallbackTitle }],
      });
    }
  };
}

function ArticleImage({ src, alt, title, basePath, imageUrl }) {
  const [resolved, setResolved] = useState(null);

  useEffect(() => {
    if (!imageUrl || !src) return;
    let active = true;
    Promise.resolve(imageUrl(src)).then((url) => {
      if (active) setResolved({ src, url });
    });
    return () => { active = false; };
  }, [imageUrl, src]);

  const url = imageUrl
    ? resolved?.src === src ? resolved?.url : undefined
    : articleImageUrl(src, basePath);
  return <img src={url} alt={alt} title={title} />;
}

export default function ArticleBody({ content, basePath, title, fallbackTitle, imageUrl }) {
  const { body } = splitArticleMarkdown(content);

  return (
    <article className="prose mx-auto max-w-[820px] prose-headings:font-display prose-a:text-clay-dark prose-a:no-underline hover:prose-a:underline prose-strong:font-semibold prose-img:rounded-xl prose-img:shadow-[0_4px_20px_rgba(25,25,25,0.1)] prose-img:max-w-full prose-img:h-auto prose-pre:rounded-xl prose-pre:p-4 prose-pre:bg-paper-raised prose-pre:max-w-full prose-pre:overflow-x-auto prose-code:whitespace-pre">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeHighlight, rehypeKatex, rehypeSlug, [displayArticleTitle, { title, fallbackTitle }]]}
        components={{
          img: ({ src, alt, title }) => (
            <ArticleImage src={src} alt={alt} title={title} basePath={basePath} imageUrl={imageUrl} />
          ),
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children, id, title, ...props }) => {
            const { node: _node, ...attrs } = props;
            return (
              <a {...attrs} href={href?.startsWith("#") ? href.toLowerCase() : href} id={id} title={title}>
                {children}
              </a>
            );
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </article>
  );
}
