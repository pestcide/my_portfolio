import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ChevronDown, Eye, FileText, Settings2 } from "lucide-react";
import ArticleBody from "@/components/ArticleBody";
import RichArticleEditor from "@/components/RichArticleEditor";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { articleImageUrl } from "@/lib/article-markdown";
import { ghostButtonClass, inputClass, primaryButtonClass } from "@/lib/ui-classes";

const articleList = "/api/admin/posts";
const blogAdmin = "/admin?tab=blogs";
const statusLabels = { draft: "草稿", published: "已发布", modified: "待发布更新" };

async function adminRequest(path, token, options = {}) {
  const { body, ...rest } = options;
  const json = body != null && !(body instanceof FormData);
  const headers = { Authorization: `Bearer ${token}` };
  if (json) headers["Content-Type"] = "application/json";

  const response = await fetch(path, {
    ...rest,
    cache: "no-store",
    headers,
    body: json ? JSON.stringify(body) : body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = typeof data.detail === "string" ? data.detail : "请求失败，请重试。";
    throw Object.assign(new Error(detail), { status: response.status });
  }
  return data;
}

function editorFields(post) {
  return {
    title: post.title,
    summary: post.summary ?? "",
    column_id: post.column_id ?? null,
    content: post.content,
  };
}

function formMatches(form, post) {
  const saved = editorFields(post);
  return form.title.trim() === saved.title
    && form.summary.trim() === saved.summary
    && form.column_id === saved.column_id
    && form.content === saved.content;
}

function DraftEditor({ initialPost, columns, postPath, token, returnTo, onReload }) {
  const navigate = useNavigate();
  const toast = useToast();
  const { confirm } = useConfirm();
  const [serverPost, setServerPost] = useState(initialPost);
  const [fields, setFields] = useState(() => editorFields(initialPost));
  const [editorMode, setEditorMode] = useState("visual");
  const [preview, setPreview] = useState(false);
  const [formatNotice, setFormatNotice] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [operation, setOperation] = useState(null);
  const [editorGeneration, setEditorGeneration] = useState(0);
  const [uploads, setUploads] = useState(0);

  const serverRef = useRef(initialPost);
  const richRead = useRef(null);
  const saveRequest = useRef(null);
  const operationLock = useRef(false);
  const activeEditor = useRef(0);
  const pendingUploads = useRef(new Set());
  const draftAssets = useRef(new Map((initialPost.images ?? []).map(({ src, url }) => [src, url])));
  const assetScope = useRef(null);
  const dirty = !formMatches(fields, serverPost);
  const validTitle = Boolean(fields.title.trim());
  const busy = operation !== null;

  useEffect(() => {
    const scope = { abort: new AbortController(), fetched: new Map(), objectUrls: new Set() };
    assetScope.current = scope;
    return () => {
      scope.abort.abort();
      scope.objectUrls.forEach((url) => URL.revokeObjectURL(url));
      if (assetScope.current === scope) assetScope.current = null;
    };
  }, []);

  function resolveImage(src) {
    const fallback = articleImageUrl(src, serverRef.current.asset_base);
    if (!src) return fallback;
    const privateUrl = draftAssets.current.get(src.replace(/^\.\//, ""));
    const scope = assetScope.current;
    if (!privateUrl || !scope) return fallback;

    if (!scope.fetched.has(privateUrl)) {
      const objectUrl = fetch(privateUrl, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: scope.abort.signal,
      }).then(async (response) => {
        if (!response.ok) throw new Error("图片加载失败");
        const blob = await response.blob();
        if (scope.abort.signal.aborted) return fallback;
        const url = URL.createObjectURL(blob);
        scope.objectUrls.add(url);
        return url;
      }).catch(() => {
        scope.fetched.delete(privateUrl);
        return fallback;
      });
      scope.fetched.set(privateUrl, objectUrl);
    }

    return scope.fetched.get(privateUrl);
  }

  function updateField(name, value) {
    setFields((current) => current[name] === value ? current : { ...current, [name]: value });
  }

  function snapshot() {
    return {
      ...fields,
      title: fields.title.trim(),
      summary: fields.summary.trim(),
      content: richRead.current?.() ?? fields.content,
    };
  }

  function updateServer(post) {
    serverRef.current = post;
    setServerPost(post);
  }

  function saveDraft(draft) {
    if (saveRequest.current) return saveRequest.current;
    if (formMatches(draft, serverRef.current)) return Promise.resolve(serverRef.current);

    setError(null);
    setSaving(true);
    const request = adminRequest(postPath, token, {
      method: "PUT",
      body: { ...draft, version: serverRef.current.version },
    }).then((post) => {
      updateServer(post);
      return post;
    }).catch((failure) => {
      setError({ cause: failure, action: "save" });
      return null;
    }).finally(() => {
      saveRequest.current = null;
      setSaving(false);
    });
    saveRequest.current = request;
    return request;
  }

  function saveNow() {
    if (operationLock.current || error?.cause.status === 409) return;
    const draft = snapshot();
    if (!draft.title) return;
    updateField("content", draft.content);
    void saveDraft(draft);
  }

  async function publish() {
    if (operationLock.current || pendingUploads.current.size || error?.cause.status === 409) return;
    operationLock.current = true;
    setOperation("publish");

    try {
      await saveRequest.current;
      const draft = snapshot();
      if (!draft.title) return;
      updateField("content", draft.content);
      const saved = await saveDraft(draft);
      if (!saved) return;

      const published = await adminRequest(`${postPath}/publish`, token, {
        method: "POST",
        body: { version: saved.version },
      });
      updateServer(published);
      setError(null);
      toast(serverPost.md_url ? "文章已更新" : "文章已发布", "success");
    } catch (failure) {
      setError({ cause: failure, action: "publish" });
    } finally {
      operationLock.current = false;
      setOperation(null);
    }
  }

  function uploadImage(file) {
    if (operationLock.current) return Promise.reject(new Error("请等待当前操作完成再插入图片。"));

    const body = new FormData();
    body.set("file", file);
    const request = adminRequest(`${postPath}/images`, token, { method: "POST", body }).then(({ src, url }) => {
      draftAssets.current.set(src, url);
      return src;
    }).catch((failure) => {
      toast(failure.message || "图片上传失败", "error");
      throw failure;
    }).finally(() => {
      pendingUploads.current.delete(request);
      setUploads(pendingUploads.current.size);
    });
    pendingUploads.current.add(request);
    setUploads(pendingUploads.current.size);
    return request;
  }

  async function discard() {
    if (operationLock.current || error?.cause.status === 409) return;
    operationLock.current = true;
    setOperation("discard");

    try {
      const published = Boolean(serverRef.current.md_url);
      const accepted = await confirm({
        title: "放弃更改？",
        description: published
          ? "未发布的修改会被丢弃，包括已经自动保存的内容。文章将恢复到最近一次发布的版本。"
          : "本次打开文章后做的修改会被丢弃，包括已经自动保存的内容。草稿将恢复到打开时的版本。",
        confirmText: "放弃更改",
      });
      if (!accepted) return;

      const savingDraft = saveRequest.current;
      if (savingDraft && !(await savingDraft)) return;
      await Promise.allSettled(pendingUploads.current);

      const restored = await adminRequest(`${postPath}/discard`, token, {
        method: "POST",
        body: { version: serverRef.current.version, draft: published ? undefined : editorFields(initialPost) },
      });
      activeEditor.current += 1;
      richRead.current = null;
      draftAssets.current = new Map((restored.images ?? []).map(({ src, url }) => [src, url]));
      updateServer(restored);
      setFields(editorFields(restored));
      setEditorGeneration(activeEditor.current);
      setFormatNotice("");
      setPreview(false);
      setError(null);
      toast(published ? "已恢复到最近发布的版本" : "已恢复到打开时的草稿", "success");
    } catch (failure) {
      setError({ cause: failure, action: "discard" });
    } finally {
      operationLock.current = false;
      setOperation(null);
    }
  }

  const autosave = useEffectEvent(saveNow);
  const hasUnsavedWork = useEffectEvent(() => !formMatches(snapshot(), serverRef.current) || pendingUploads.current.size > 0);

  useEffect(() => {
    if (!dirty || saving || busy || error || !validTitle) return;
    const timer = setTimeout(() => autosave(), 900);
    return () => clearTimeout(timer);
  }, [dirty, saving, busy, error, validTitle, fields]);

  useEffect(() => {
    function handleKeyboard(event) {
      if ((event.ctrlKey || event.metaKey) && !event.isComposing && event.key.toLowerCase() === "s") {
        event.preventDefault();
        autosave();
      }
    }

    function handleLeave(event) {
      if (hasUnsavedWork()) {
        event.preventDefault();
        event.returnValue = "";
      }
    }

    window.addEventListener("keydown", handleKeyboard);
    window.addEventListener("beforeunload", handleLeave);
    return () => {
      window.removeEventListener("keydown", handleKeyboard);
      window.removeEventListener("beforeunload", handleLeave);
    };
  }, []);

  function switchMode(next) {
    updateField("content", snapshot().content);
    if (next === "visual") setFormatNotice("");
    setEditorMode(next);
    setPreview(false);
  }

  function togglePreview() {
    updateField("content", snapshot().content);
    setPreview(!preview);
  }

  async function returnToList() {
    const draft = snapshot();
    if (!formMatches(draft, serverRef.current) || pendingUploads.current.size) {
      const leave = await confirm({
        title: "离开编辑？",
        description: "尚有修改未保存或图片正在上传。",
        confirmText: "返回文章列表",
      });
      if (!leave) return;
    }
    navigate(returnTo);
  }

  async function reloadDraft() {
    const reload = await confirm({
      title: "重新加载草稿？",
      description: "当前页面的未保存修改将被丢弃，可以先将修改复制到本地。",
      confirmText: "重新加载",
    });
    if (reload) onReload();
  }

  const conflicting = error?.cause.status === 409;
  const publishing = operation === "publish";
  const discarding = operation === "discard";
  const status = publishing ? "正在发布…" : discarding ? "正在恢复…" : saving ? "正在保存…" : error ? "有待处理的操作"
    : dirty ? "尚未保存" : serverPost.status === "published" ? "已发布" : "草稿已保存";
  const publishText = serverPost.md_url ? "更新文章" : "发布文章";
  const canPublish = validTitle && !busy && !uploads && !conflicting
    && (dirty || serverPost.status !== "published");
  const canDiscard = !busy && !conflicting && (dirty || uploads > 0 || (
    serverPost.md_url ? serverPost.status === "modified" : !formMatches(fields, initialPost)
  ));
  const errorAction = {
    save: { label: "重试保存", handler: saveNow },
    publish: { label: "重试发布", handler: publish },
    discard: { label: "重试放弃更改", handler: discard },
  }[error?.action];

  return (
    <div className="min-h-screen bg-paper text-ink">
      <header className="sticky top-0 z-30 border-b border-line bg-paper-raised">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" onClick={returnToList} disabled={busy}
              className="inline-flex items-center gap-1.5 whitespace-nowrap text-sm text-ink-soft hover:text-clay-dark disabled:opacity-40">
              <ArrowLeft size={16} aria-hidden="true" /> 文章列表
            </button>
            <span className="text-sm text-ink-faint" aria-hidden="true">/</span>
            <span role="status" className="truncate text-xs text-ink-soft">{status}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={ghostButtonClass} onClick={discard} disabled={!canDiscard}>
              放弃更改
            </button>
            <button type="button" className={ghostButtonClass} onClick={togglePreview}
              disabled={busy || uploads > 0} aria-pressed={preview}>
              <span className="inline-flex items-center gap-1.5"><Eye size={13} aria-hidden="true" /> {preview ? "返回编辑" : "预览"}</span>
            </button>
            <button type="button" className={primaryButtonClass} onClick={publish} disabled={!canPublish}>
              {publishing ? "正在发布…" : publishText}
            </button>
            <details className="relative">
              <summary className={`${ghostButtonClass} flex cursor-pointer list-none items-center gap-1 marker:content-none`}>
                更多 <ChevronDown size={13} aria-hidden="true" />
              </summary>
              <div className="absolute right-0 z-40 mt-2 grid w-40 gap-1 rounded-xl border border-line bg-paper-raised p-2 shadow-lg">
                <button type="button" className="rounded-md px-2 py-1.5 text-left text-xs hover:bg-paper disabled:opacity-40"
                  disabled={busy || saving || !validTitle || conflicting} onClick={saveNow}>
                  保存草稿
                </button>
                <button type="button" className="rounded-md px-2 py-1.5 text-left text-xs hover:bg-paper disabled:opacity-40"
                  disabled={busy || uploads > 0} onClick={() => switchMode(editorMode === "source" ? "visual" : "source")}>
                  {editorMode === "source" ? "可视编辑" : "Markdown 源码"}
                </button>
                {serverPost.md_url && (
                  <Link className="rounded-md px-2 py-1.5 text-xs hover:bg-paper"
                    target="_blank" to={`/blog?md=${encodeURIComponent(serverPost.md_url)}`}>
                    查看已发布文章
                  </Link>
                )}
              </div>
            </details>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-3 pb-12 pt-5 sm:px-6 sm:pt-8">
        {error && (
          <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-paper-raised px-4 py-3 text-sm text-red-800">
            <span>{conflicting
              ? "后台已有新版本。当前修改仍在页面中，复制后可重新加载草稿。"
              : error.cause.message || "操作失败，当前修改仍在页面中。"}</span>
            <button type="button" className={ghostButtonClass}
              disabled={busy || saving || (!validTitle && !conflicting && error.action !== "discard")}
              onClick={conflicting ? reloadDraft : errorAction.handler}>
              {conflicting ? "重新加载" : errorAction.label}
            </button>
          </div>
        )}
        <div className="rounded-2xl border border-line bg-paper-raised px-4 py-5 sm:px-8 sm:py-8">
          {preview ? (
            <p className="mb-5 text-xs text-ink-soft">预览 · {statusLabels[serverPost.status]}</p>
          ) : (
            <div className="mb-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-paper px-2.5 py-1 text-xs text-ink-soft">
                  <FileText size={13} aria-hidden="true" /> {statusLabels[serverPost.status]}
                </span>
                <button type="button" className={ghostButtonClass} aria-expanded={showSettings}
                  aria-controls="article-settings" onClick={() => setShowSettings(!showSettings)}>
                  <span className="inline-flex items-center gap-1.5"><Settings2 size={13} aria-hidden="true" /> 文章设置</span>
                </button>
              </div>
              <label className="sr-only" htmlFor="draft-title">文章标题</label>
              <input id="draft-title" value={fields.title} readOnly={busy}
                onChange={(event) => updateField("title", event.target.value)}
                placeholder="文章标题"
                className="w-full border-0 bg-transparent py-2 font-display text-3xl font-semibold text-ink outline-none placeholder:text-ink-faint focus-visible:outline-none sm:text-4xl" />
              {showSettings && (
                <fieldset id="article-settings" disabled={busy}
                  className="mt-4 grid gap-4 rounded-xl border border-line bg-paper p-4 sm:grid-cols-[1fr_2fr]">
                  <label className="grid content-start gap-1.5 text-xs font-medium text-ink-soft">
                    专栏
                    <select className={inputClass} value={fields.column_id ?? ""}
                      onChange={(event) => updateField("column_id", event.target.value || null)}>
                      <option value="">未归入专栏</option>
                      {columns.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                    </select>
                  </label>
                  <label className="grid gap-1.5 text-xs font-medium text-ink-soft">
                    摘要
                    <textarea className={inputClass} value={fields.summary} rows={2}
                      placeholder="留空时使用正文开头"
                      onChange={(event) => updateField("summary", event.target.value)} />
                  </label>
                </fieldset>
              )}
            </div>
          )}

          {!preview && formatNotice && <p role="status" className="mb-4 rounded-lg bg-paper px-3 py-2 text-sm text-ink-soft">{formatNotice}</p>}
          {editorMode === "visual" && (
            <div hidden={preview}>
              <RichArticleEditor
                key={editorGeneration}
                value={fields.content}
                readRef={richRead}
                readonly={busy}
                onChange={(content) => {
                  if (activeEditor.current === editorGeneration) updateField("content", content);
                }}
                onIncompatible={(message) => {
                  if (activeEditor.current !== editorGeneration) return;
                  setFormatNotice(message);
                  setEditorMode("source");
                }}
                uploadImage={uploadImage}
                resolveImage={resolveImage}
              />
            </div>
          )}
          {editorMode === "source" && !preview && (
            <textarea className="min-h-[30rem] w-full resize-y rounded-xl border border-line bg-paper p-4 font-mono text-sm leading-relaxed"
              aria-label="Markdown 正文" placeholder="输入 Markdown 正文…" spellCheck={false} readOnly={busy}
              value={fields.content} onChange={(event) => updateField("content", event.target.value)} />
          )}
          {preview && (
            <ArticleBody content={fields.content} basePath={serverPost.asset_base}
              title={fields.title.trim() !== serverPost.folder ? fields.title.trim() : undefined}
              fallbackTitle={fields.title.trim()}
              imageUrl={resolveImage} />
          )}
        </div>
      </main>
    </div>
  );
}

function LoadDraft({ folder, token, returnTo }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const postPath = `${articleList}/${encodeURIComponent(folder)}`;
  const current = result?.attempt === attempt ? result : null;

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal };

    Promise.all([adminRequest(postPath, token, options), adminRequest(articleList, token, options)])
      .then(([post, { columns }]) => setResult({ attempt, post, columns }))
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ attempt, error });
      });
    return () => controller.abort();
  }, [attempt, postPath, token]);

  if (current?.error?.status === 401) return <Navigate replace to="/login" />;

  if (!current?.post) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper px-4 text-center">
        <div>
          <p role={current?.error ? "alert" : "status"} className="text-sm text-ink-soft">
            {current?.error?.message || "正在加载文章…"}
          </p>
          {current?.error && (
            <div className="mt-4 flex justify-center gap-2">
              <Link className={ghostButtonClass} to={returnTo}>返回文章</Link>
              <button type="button" className={ghostButtonClass} onClick={() => setAttempt(attempt + 1)}>重试</button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <DraftEditor key={attempt} initialPost={current.post} columns={current.columns} postPath={postPath}
      token={token} returnTo={returnTo} onReload={() => setAttempt(attempt + 1)} />
  );
}

export default function Editor() {
  const [params] = useSearchParams();
  const location = useLocation();
  const folder = params.get("folder");
  const token = localStorage.getItem("token");
  const source = location.state?.returnTo;
  const returnTo = typeof source === "string" && /^\/admin(?:\?|$)/.test(source) ? source : blogAdmin;

  if (!token) return <Navigate replace to="/login" />;
  if (!folder) return <Navigate replace to={returnTo} />;

  return <LoadDraft key={folder} folder={folder} token={token} returnTo={returnTo} />;
}
