import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Ellipsis } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import {
  inputClass,
  primaryButtonClass,
  ghostButtonClass,
  dangerButtonClass,
} from "../lib/ui-classes";

const POST_STATES = {
  draft: { label: "草稿", className: "border-line text-ink-soft" },
  published: { label: "已发布", className: "border-green-700/20 text-green-800" },
  modified: { label: "待发布更新", className: "border-clay/30 text-clay-dark" },
};
const UNASSIGNED = "__none__";
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });
const menuItemClass =
  "block w-full cursor-default rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-paper data-[disabled]:opacity-50";

async function request(path, token, { method = "GET", body, signal } = {}) {
  const headers = { Authorization: "Bearer " + token };
  if (body) headers["Content-Type"] = "application/json";

  const response = await fetch(path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.detail || "请求失败，请重试");
  if (!data) throw new Error("无法读取服务端响应，请重试");
  return data;
}

function editorPath(folder) {
  return "/editor?folder=" + encodeURIComponent(folder);
}

export default function BlogAdmin({ token }) {
  const [data, setData] = useState(null);
  const [loadingError, setLoadingError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState(() => searchParams.get("q") || "");
  const composingSearch = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const { confirm } = useConfirm();

  const filterColumn = searchParams.get("column") || "";
  const filterStatus = searchParams.get("status") || "";
  const returnParams = new URLSearchParams(searchParams);
  if (search) returnParams.set("q", search);
  else returnParams.delete("q");
  const returnQuery = returnParams.toString();
  const returnTo = location.pathname + (returnQuery ? "?" + returnQuery : "");
  const scrollKey = "portfolio.blog-list.scroll:" + returnTo;

  const refresh = useCallback((signal) => {
    return request("/api/admin/posts", token, { signal })
      .then((result) => {
        if (signal?.aborted) return;
        setData(result);
        setLoadingError("");
      })
      .catch((error) => {
        if (signal?.aborted) return;
        setLoadingError(error.message);
      });
  }, [token]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [loadAttempt, refresh]);

  useEffect(() => {
    if (!data) return;
    const position = sessionStorage.getItem(scrollKey);
    if (position === null) return;
    const frame = requestAnimationFrame(() => {
      sessionStorage.removeItem(scrollKey);
      window.scrollTo(0, Number(position));
    });
    return () => cancelAnimationFrame(frame);
  }, [data, scrollKey]);

  function rememberScroll() {
    sessionStorage.setItem(scrollKey, String(window.scrollY));
  }

  function setFilter(name, value) {
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (value) next.set(name, value);
      else next.delete(name);
      return next;
    }, { replace: true });
  }

  async function handleCreate(event) {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title || creating) return;

    setCreating(true);
    try {
      const post = await request("/api/admin/posts", token, {
        method: "POST",
        body: { title },
      });
      rememberScroll();
      navigate(editorPath(post.folder), { state: { returnTo } });
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setCreating(false);
    }
  }

  async function handleDelete(post) {
    const accepted = await confirm({
      title: "删除文章",
      description: "确定删除「" + post.title + "」？文章正文、配图和已发布版本将一并删除。",
      confirmText: "删除文章",
    });
    if (!accepted) return;

    setDeleting(true);
    try {
      await request("/api/admin/posts/" + encodeURIComponent(post.folder), token, { method: "DELETE" });
      setData((current) => current && {
        ...current,
        posts: current.posts.filter((item) => item.folder !== post.folder),
      });
      toast("文章已删除", "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setDeleting(false);
    }
  }

  const columns = data?.columns || [];
  const posts = data?.posts || [];
  const columnNames = new Map(columns.map(({ id, name }) => [id, name]));
  const postCounts = new Map();
  for (const post of posts) {
    postCounts.set(post.column_id, (postCounts.get(post.column_id) || 0) + 1);
  }

  const keyword = search.trim().toLocaleLowerCase();
  const filtered = posts.filter((post) => {
    const matchesColumn = !filterColumn ||
      (filterColumn === UNASSIGNED ? !post.column_id : post.column_id === filterColumn);
    const matchesStatus = !filterStatus || post.status === filterStatus;
    const matchesSearch = !keyword ||
      post.title.toLocaleLowerCase().includes(keyword) ||
      post.summary?.toLocaleLowerCase().includes(keyword);
    return matchesColumn && matchesStatus && matchesSearch;
  });

  return (
    <section aria-labelledby="admin-posts-title">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="admin-posts-title" className="text-xl font-semibold text-ink">文章</h2>
        <div className="flex flex-wrap items-center gap-2">
          <ColumnsDialog
            columns={columns}
            postCounts={postCounts}
            token={token}
            onChanged={refresh}
            onRemoved={(id) => {
              if (filterColumn === id) setFilter("column", "");
            }}
            disabled={!data || Boolean(loadingError)}
          />
          <Dialog
            open={createOpen}
            onOpenChange={(open) => {
              if (creating) return;
              setCreateOpen(open);
              if (!open) setNewTitle("");
            }}
          >
            <DialogTrigger asChild>
              <button className={primaryButtonClass}>写文章</button>
            </DialogTrigger>
            <DialogContent aria-describedby={undefined} className="w-[calc(100%-2rem)] rounded-2xl bg-paper-raised">
              <DialogTitle>新建文章</DialogTitle>
              <form onSubmit={handleCreate} className="grid gap-4">
                <label className="grid gap-2 text-sm text-ink">
                  文章标题
                  <input
                    autoFocus
                    value={newTitle}
                    onChange={(event) => setNewTitle(event.target.value)}
                    className={inputClass}
                    disabled={creating}
                    required
                  />
                </label>
                <button disabled={creating || !newTitle.trim()} className={primaryButtonClass + " justify-self-end"}>
                  {creating ? "创建中…" : "创建草稿"}
                </button>
              </form>
            </DialogContent>
          </Dialog>
        </div>
      </header>

      <div className="my-5 grid gap-2 sm:grid-cols-[minmax(12rem,1fr)_minmax(8rem,auto)_minmax(8rem,auto)]">
        <input
          type="search"
          aria-label="搜索文章"
          placeholder="搜索标题或摘要"
          value={search}
          onCompositionStart={() => { composingSearch.current = true; }}
          onCompositionEnd={(event) => {
            composingSearch.current = false;
            setFilter("q", event.currentTarget.value);
          }}
          onChange={(event) => {
            const value = event.target.value;
            setSearch(value);
            if (!composingSearch.current) setFilter("q", value);
          }}
          className={inputClass + " min-w-0"}
        />
        <select
          aria-label="按专栏筛选"
          value={filterColumn}
          onChange={(event) => setFilter("column", event.target.value)}
          className={inputClass + " min-w-0"}
        >
          <option value="">全部专栏</option>
          <option value={UNASSIGNED}>未归入专栏</option>
          {columns.map((column) => <option key={column.id} value={column.id}>{column.name}</option>)}
        </select>
        <select
          aria-label="按状态筛选"
          value={filterStatus}
          onChange={(event) => setFilter("status", event.target.value)}
          className={inputClass + " min-w-0"}
        >
          <option value="">全部状态</option>
          {Object.entries(POST_STATES).map(([id, status]) => <option key={id} value={id}>{status.label}</option>)}
        </select>
      </div>

      {loadingError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-700/20 px-4 py-3 text-sm text-red-700">
          <span>文章加载失败。{loadingError}</span>
          <button
            type="button"
            onClick={() => {
              setLoadingError("");
              setLoadAttempt((attempt) => attempt + 1);
            }}
            className={ghostButtonClass}
          >
            重试
          </button>
        </div>
      )}
      {!data && !loadingError && <p role="status" className="py-12 text-center text-sm text-ink-soft">正在加载…</p>}
      {data && (filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-line py-14 text-center text-sm text-ink-soft">
          {posts.length ? "没有匹配的文章" : "还没有文章"}
        </div>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line bg-paper-raised">
          {filtered.map((post) => {
            const state = POST_STATES[post.status];
            const updated = post.updated_at && new Date(post.updated_at);
            return (
              <li key={post.folder} className="flex min-w-0 items-start justify-between gap-3 px-4 py-4 sm:px-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link
                      to={editorPath(post.folder)}
                      state={{ returnTo }}
                      onClick={rememberScroll}
                      className="min-w-0 break-words font-semibold text-ink hover:text-clay-dark"
                    >
                      {post.title}
                    </Link>
                    {state && <span className={"shrink-0 rounded-full border px-2 py-0.5 text-xs " + state.className}>{state.label}</span>}
                  </div>
                  {post.summary && <p className="mt-1 truncate text-sm text-ink-soft">{post.summary}</p>}
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-soft">
                    <span>{columnNames.get(post.column_id) || "未归入专栏"}</span>
                    {updated && !Number.isNaN(updated.getTime()) && (
                      <time dateTime={post.updated_at}>更新于 {dateFormat.format(updated)}</time>
                    )}
                  </div>
                </div>
                <DropdownMenu.Root modal={false}>
                  <DropdownMenu.Trigger asChild>
                    <button type="button" aria-label={post.title + "的更多操作"} className={ghostButtonClass + " shrink-0 p-2"}>
                      <Ellipsis size={18} aria-hidden="true" />
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="end" sideOffset={5} className="z-30 min-w-36 rounded-xl border border-line bg-paper-raised p-1 shadow-lg">
                      <DropdownMenu.Item asChild>
                        <Link to={editorPath(post.folder)} state={{ returnTo }} onClick={rememberScroll} className={menuItemClass}>编辑</Link>
                      </DropdownMenu.Item>
                      {post.md_url && (
                        <DropdownMenu.Item asChild>
                          <Link to={"/blog?md=" + encodeURIComponent(post.md_url)} className={menuItemClass}>查看已发布版本</Link>
                        </DropdownMenu.Item>
                      )}
                      <DropdownMenu.Item
                        disabled={deleting}
                        onSelect={() => void handleDelete(post)}
                        className={menuItemClass + " text-red-700"}
                      >
                        删除文章
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              </li>
            );
          })}
        </ul>
      ))}
    </section>
  );
}

function ColumnsDialog({ columns, postCounts, token, onChanged, onRemoved, disabled }) {
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { confirm } = useConfirm();

  async function save(event, columnId) {
    event.preventDefault();
    const name = (columnId ? editName : newName).trim();
    if (!name || busy) return;

    setBusy(true);
    try {
      const suffix = columnId ? "/" + encodeURIComponent(columnId) : "";
      await request("/api/Columns" + suffix, token, {
        method: columnId ? "PATCH" : "POST",
        body: { name },
      });
      if (columnId) setEditingId(null);
      else setNewName("");
      await onChanged();
      toast(columnId ? "专栏已改名" : "专栏已创建", "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove(column) {
    const accepted = await confirm({
      title: "删除专栏",
      description: "删除「" + column.name + "」后，专栏中的文章将变为未归入专栏。",
      confirmText: "删除专栏",
    });
    if (!accepted) return;

    setBusy(true);
    try {
      await request("/api/Columns/" + encodeURIComponent(column.id), token, { method: "DELETE" });
      onRemoved(column.id);
      await onChanged();
      toast("专栏已删除", "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) {
        setEditingId(null);
        setNewName("");
      }
    }}>
      <DialogTrigger asChild>
        <button disabled={disabled} className={ghostButtonClass + " px-4 py-2.5 text-sm"}>管理专栏</button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-h-[85vh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl bg-paper-raised">
        <DialogTitle>管理专栏</DialogTitle>
        <form onSubmit={(event) => save(event)} className="flex flex-wrap items-center gap-2">
          <input
            aria-label="新专栏名称"
            placeholder="新专栏名称"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
            disabled={busy}
            className={inputClass + " min-w-0 flex-1"}
          />
          <button className={primaryButtonClass} disabled={busy || !newName.trim()}>添加</button>
        </form>
        {columns.length === 0 ? <p className="text-sm text-ink-soft">暂无专栏</p> : (
          <ul className="divide-y divide-line">
            {columns.map((column) => (
              <li key={column.id} className="py-3">
                {editingId === column.id ? (
                  <form onSubmit={(event) => save(event, column.id)} className="flex flex-wrap items-center gap-2">
                    <input
                      autoFocus
                      aria-label="专栏新名称"
                      value={editName}
                      onChange={(event) => setEditName(event.target.value)}
                      className={inputClass + " min-w-0 flex-1"}
                      disabled={busy}
                    />
                    <button disabled={busy || !editName.trim()} className={ghostButtonClass}>保存</button>
                    <button type="button" onClick={() => setEditingId(null)} className={ghostButtonClass}>取消</button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm text-ink">{column.name}</p>
                      <p className="text-xs text-ink-soft">{postCounts.get(column.id) || 0} 篇文章</p>
                    </div>
                    <div className="flex gap-2">
                      <button disabled={busy} className={ghostButtonClass} onClick={() => {
                        setEditingId(column.id);
                        setEditName(column.name);
                      }}>重命名</button>
                      <button disabled={busy} className={dangerButtonClass} onClick={() => void remove(column)}>删除</button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
