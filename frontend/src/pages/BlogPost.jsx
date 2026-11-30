import { useEffect, useMemo, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { toString } from "mdast-util-to-string";
import GithubSlugger from "github-slugger";
import ArticleBody from "@/components/ArticleBody";
import { parseArticleMarkdown, splitArticleMarkdown } from "@/lib/article-markdown";

function articleHeadings(markdown, title) {
  const { body } = splitArticleMarkdown(markdown);
  const tree = parseArticleMarkdown(body);
  const primaryHeading = tree.children.find((node) => node.type === "heading" && node.depth === 1);
  const slugger = new GithubSlugger();
  const headings = [];

  function visit(node) {
    if (node.type === "heading") {
      const text = toString(node);
      headings.push({
        level: node.depth,
        text: node === primaryHeading && title ? title : text,
        id: slugger.slug(text),
      });
    }
    node.children?.forEach(visit);
  }

  visit(tree);
  return headings;
}

export default function BlogPost() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const mdUrl = params.get("md");
  const validUrl = mdUrl?.startsWith("/Blogs/");

  const [article, setArticle] = useState(null);
  const [articleMeta, setArticleMeta] = useState(null);
  const [activeHeading, setActiveHeading] = useState(null);
  const [progress, setProgress] = useState(0);
  const current = article?.url === mdUrl ? article : null;
  const meta = articleMeta?.url === mdUrl ? articleMeta.post : null;
  const content = current?.content ?? "";
  const displayTitle = meta?.title !== meta?.folder ? meta?.title : undefined;
  const toc = useMemo(() => articleHeadings(content, displayTitle), [content, displayTitle]);

  useEffect(() => {
    if (!validUrl) return;
    const controller = new AbortController();
    const { signal } = controller;

    fetch(mdUrl, { cache: "no-store", signal })
      .then((res) => {
        if (!res.ok) throw new Error("文章加载失败。");
        return res.text();
      })
      .then((text) => setArticle({ url: mdUrl, content: text }))
      .catch(() => {
        if (!signal.aborted) setArticle({ url: mdUrl, error: "暂时无法加载这篇文章。" });
      });

    fetch("/api/Columns", { cache: "no-store", signal })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        const post = data?.posts?.find((item) => item.md_url === mdUrl);
        if (post) setArticleMeta({ url: mdUrl, post });
      })
      .catch(() => {});

    return () => controller.abort();
  }, [mdUrl, validUrl]);

  useEffect(() => {
    const onScroll = () => {
      const el = document.documentElement;
      const total = el.scrollHeight - el.clientHeight;
      setProgress(total > 0 ? (el.scrollTop / total) * 100 : 0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => window.removeEventListener("scroll", onScroll);
  }, [content]);

  useEffect(() => {
    if (!toc.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visibleHeading = entries.find((entry) => entry.isIntersecting);
        if (visibleHeading) setActiveHeading(visibleHeading.target.id);
      },
      { rootMargin: "-80px 0px -65% 0px" }
    );

    toc.forEach(({ id }) => {
      const heading = document.getElementById(id);
      if (heading) observer.observe(heading);
    });

    return () => observer.disconnect();
  }, [toc]);

  const basePath = validUrl ? mdUrl.substring(0, mdUrl.lastIndexOf("/") + 1) : "";
  const readMinutes = content
    ? Math.max(1, Math.ceil(splitArticleMarkdown(content).body.replace(/\s/g, "").length / 400))
    : null;

  return (
    <div className="relative min-h-screen bg-paper text-ink overflow-x-hidden">
      <div
        className="fixed top-0 left-0 h-0.5 bg-clay z-50 transition-[width] duration-150"
        style={{ width: `${progress}%` }}
      />
      <button
        type="button"
        onClick={() => navigate("/")}
        className="fixed top-6 left-6 z-20 h-9 px-4 flex items-center gap-2 rounded-full bg-paper-raised border border-line text-sm text-ink-soft transition-all duration-300 hover:text-clay-dark hover:border-clay/50 shadow-[0_2px_10px_rgba(25,25,25,0.06)]"
      >
        ← 返回
      </button>

      <div className="relative z-10 max-w-[1600px] mx-auto flex">
        <div className="hidden 2xl:block w-64" />

        <main className="flex-1 px-6 lg:px-10 py-16 min-w-0 page-enter">
          {(meta?.date || meta?.column || readMinutes) && (
            <div className="max-w-[820px] mx-auto mb-10 flex items-center gap-4 text-xs text-ink-faint">
              {meta?.date && <span className="tabular-nums">{meta.date}</span>}
              {meta?.column && (
                <span className="px-2.5 py-0.5 rounded-full bg-paper-raised border border-line text-ink-soft">
                  {meta.column}
                </span>
              )}
              {readMinutes && <span>约 {readMinutes} 分钟</span>}
            </div>
          )}

          {current && !current.error ? (
            <ArticleBody content={content} basePath={basePath} title={displayTitle} fallbackTitle={meta?.title} />
          ) : (
            <p role="status" className="max-w-[820px] mx-auto text-sm text-ink-soft">
              {validUrl ? current?.error || "正在加载文章…" : "找不到这篇文章。"}
            </p>
          )}
        </main>

        {toc.length > 0 && (
          <aside className="hidden xl:block w-72 border-l border-line px-6 py-16">
            <nav aria-label="文章目录" className="sticky top-16 max-h-[calc(100vh-80px)] overflow-y-auto">
              <h2 className="font-display text-xs font-medium text-ink-faint mb-4 uppercase tracking-[0.2em]">
                Contents
              </h2>
              <ul className="space-y-2 text-sm">
                {toc.map((item) => (
                  <li key={item.id} style={{ marginLeft: (item.level - 1) * 12 }}>
                    <a
                      href={`#${item.id}`}
                      className={`block transition leading-snug border-l-2 -ml-3 pl-3 py-0.5 ${activeHeading === item.id
                        ? "text-clay-dark border-clay font-medium"
                        : "text-ink-soft border-transparent hover:text-ink"}`}
                    >
                      {item.text}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </aside>
        )}
      </div>
    </div>
  );
}
