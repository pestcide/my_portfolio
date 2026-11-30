import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LockKeyhole } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import PhotoThumbnail from "@/components/ui/photo-thumbnail";
import PhotoPreview from "@/components/ui/photo-preview";
import { ADMIN_THUMB_SIZES } from "@/lib/photo-variants";
import { usePrivatePhotoCache } from "@/lib/use-private-photo";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm-dialog";
import PhotoUploadDialog from "./PhotoUploadDialog";
import {
  inputClass,
  primaryButtonClass,
  ghostButtonClass,
  dangerButtonClass,
} from "../lib/ui-classes";

const UNCATEGORIZED = "__uncategorized__";
const dialogClass = "max-h-[85vh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl bg-paper-raised";
const uncategorized = { id: UNCATEGORIZED, name: "未分类", photos: [], private: false };

function visibility(album) {
  return album.private ? "私密" : "公开";
}

function thumbnail({ photo, token, active, cache, onUnauthorized, className, sizes = ADMIN_THUMB_SIZES, onReady }) {
  return active || !photo.private ? (
    <PhotoThumbnail
      photo={photo}
      token={token}
      cache={cache}
      alt=""
      className={className}
      placeholderClassName={className + " bg-paper text-ink-soft"}
      constrainAspect
      sizes={sizes}
      onUnauthorized={onUnauthorized}
      onReady={onReady}
    />
  ) : null;
}

export default function PhotosAdmin({ active, token }) {
  const toast = useToast();
  const { confirm } = useConfirm();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const [filterAlbum, setFilterAlbum] = useState("");
  const [selected, setSelected] = useState([]);
  const [moving, setMoving] = useState(false);
  const [moveFolders, setMoveFolders] = useState([]);
  const [target, setTarget] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [privatePreview, setPrivatePreview] = useState(null);
  const [previouslyActive, setPreviouslyActive] = useState(active);
  const requestId = useRef(0);
  const thumbnailSources = useRef(new Map());
  const cache = usePrivatePhotoCache(active, token);

  if (active !== previouslyActive) {
    setPreviouslyActive(active);
    if (!active) setPrivatePreview(null);
  }

  const onUnauthorized = useCallback(() => {
    cache.clear();
    if (localStorage.getItem("token") === token) localStorage.removeItem("token");
    navigate("/login", { replace: true });
  }, [cache, navigate, token]);

  const request = useCallback(async (path, { method = "GET", body, signal } = {}) => {
    const headers = { Authorization: "Bearer " + token };
    let payload = body;
    if (body && !(body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const response = await fetch(path, {
      method,
      body: payload,
      headers,
      signal,
      cache: "no-store",
      redirect: "error",
    });
    if (!signal?.aborted && (response.status === 401 || response.status === 403)) onUnauthorized();
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.detail || "请求失败，请重试");
    if (!result) throw new Error("无法读取服务端响应，请重试");
    return result;
  }, [onUnauthorized, token]);

  const refresh = useCallback(async (signal) => {
    const id = ++requestId.current;
    try {
      const albums = await request("/api/admin/albums", { signal });
      if (signal?.aborted || id !== requestId.current) return;
      setData(albums);
      setPrivatePreview((previous) => previous && albums.all_photos.some(
        (photo) => photo.private && photo.folder === previous.folder
      ) ? previous : null);
      setLoadError("");
    } catch (error) {
      if (signal?.aborted || id !== requestId.current) return;
      setLoadError(error.message);
    }
  }, [request]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [active, refresh]);

  const albums = data?.albums || [];
  const destinations = [...albums, data?.uncategorized || uncategorized];
  const photos = data?.all_photos || [];
  const previewPhoto = active && privatePreview && photos.find(
    (photo) => photo.private && photo.folder === privatePreview.folder
  );
  const albumByFolder = new Map(albums.flatMap((album) => album.photos.map((photo) => [photo.folder, album])));
  const keyword = search.trim().toLocaleLowerCase();
  const filtered = photos.filter((photo) => {
    const albumId = albumByFolder.get(photo.folder)?.id || UNCATEGORIZED;
    return (!filterAlbum || albumId === filterAlbum) && photo.folder.toLocaleLowerCase().includes(keyword);
  });
  const selectedSet = new Set(selected);
  const visibleSelected = filtered.filter((photo) => selectedSet.has(photo.folder)).map((photo) => photo.folder);

  function previewPrivatePhoto(photo) {
    const source = thumbnailSources.current.get(photo.folder);
    setPrivatePreview({ folder: photo.folder, thumbnail: cache.peek(source, token) });
  }

  function toggle(folder) {
    setSelected((previous) => previous.includes(folder)
      ? previous.filter((item) => item !== folder)
      : [...previous, folder]);
  }

  function openMove(folders) {
    setTarget("");
    setMoveFolders(folders);
  }

  async function movePhotos(event) {
    event.preventDefault();
    if (!target || !moveFolders.length || moving) return;
    const targetAlbum = destinations.find((album) => album.id === target);
    if (!targetAlbum) return;
    setMoving(true);
    try {
      const privateCount = moveFolders.filter((folder) => albumByFolder.get(folder)?.private).length;
      let confirmedPublic = false;
      if (privateCount && !targetAlbum.private) {
        confirmedPublic = await confirm({
          title: "确认公开照片",
          description: "移到「" + targetAlbum.name + "」后，所选照片中的 " + privateCount + " 张私密照片将对所有访客公开。",
          confirmText: "确认公开并移动",
        });
        if (!confirmedPublic) return;
      }
      await request("/api/Albums/" + encodeURIComponent(target) + "/photos", {
        method: "POST",
        body: { folders: moveFolders, expected_private: Boolean(targetAlbum.private), confirm_public: confirmedPublic },
      });
      const moved = new Set(moveFolders);
      setSelected((previous) => previous.filter((folder) => !moved.has(folder)));
      setMoveFolders([]);
      await refresh();
      toast("已移动 " + moveFolders.length + " 张照片", "success");
    } catch (error) {
      toast(error.message, "error");
      await refresh();
    } finally {
      setMoving(false);
    }
  }

  async function deletePhotos(folders) {
    if (!folders.length || deleting) return;
    const accepted = await confirm({
      title: folders.length > 1 ? "批量删除照片" : "删除照片",
      description: folders.length > 1
        ? "确定删除选中的 " + folders.length + " 张照片？大图和缩略图会一并删除，且无法恢复。"
        : "确定删除「" + folders[0] + "」？大图和缩略图会一并删除，且无法恢复。",
      confirmText: "删除 " + folders.length + " 张",
    });
    if (!accepted) return;

    setDeleting(true);
    try {
      const deleted = new Set();
      const failures = [];
      for (const folder of folders) {
        try {
          await request("/api/delete?folder=" + encodeURIComponent(folder), { method: "DELETE" });
          deleted.add(folder);
        } catch (error) {
          failures.push(error.message);
        }
      }
      setSelected((previous) => previous.filter((folder) => !deleted.has(folder)));
      await refresh();
      if (failures.length) {
        toast("已删除 " + deleted.size + " 张，" + failures.length + " 张失败。" + failures[0], "error");
      } else {
        toast("已删除 " + deleted.size + " 张照片", "success");
      }
    } finally {
      setDeleting(false);
    }
  }

  const moveDestinations = destinations.filter((album) => moveFolders.some(
    (folder) => (albumByFolder.get(folder)?.id || UNCATEGORIZED) !== album.id
  ));

  return (
    <section aria-labelledby="admin-photos-title">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="admin-photos-title" className="text-xl font-semibold">图库</h2>
        <div className="flex flex-wrap items-center gap-2">
          <PhotoAlbumsDialog
            active={active}
            albums={albums}
            request={request}
            refresh={refresh}
            token={token}
            cache={cache}
            onUnauthorized={onUnauthorized}
            disabled={!data || Boolean(loadError)}
            onRemoved={(id) => {
              if (filterAlbum === id) {
                setFilterAlbum("");
                setSelected([]);
              }
            }}
          />
          <PhotoUploadDialog
            active={active}
            albums={destinations}
            defaultAlbumId={filterAlbum || UNCATEGORIZED}
            request={request}
            onFinished={refresh}
            disabled={!data}
          />
        </div>
      </header>

      <div className="my-5 grid gap-2 sm:grid-cols-[minmax(12rem,1fr)_minmax(8rem,auto)]">
        <input
          type="search"
          aria-label="搜索照片"
          placeholder="搜索文件名"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setSelected([]);
          }}
          className={inputClass + " min-w-0"}
        />
        <select
          aria-label="按专辑筛选"
          value={filterAlbum}
          onChange={(event) => {
            setFilterAlbum(event.target.value);
            setSelected([]);
          }}
          className={inputClass + " min-w-0"}
        >
          <option value="">全部专辑</option>
          {destinations.map((album) => <option key={album.id} value={album.id}>{album.name}（{visibility(album)}）</option>)}
        </select>
      </div>

      {loadError && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-700/20 px-4 py-3 text-sm text-red-700">
          <span>图库加载失败。{loadError}</span>
          <button type="button" className={ghostButtonClass} onClick={() => {
            setLoadError("");
            void refresh();
          }}>重试</button>
        </div>
      )}
      {!data && !loadError && <p role="status" className="py-12 text-center text-sm text-ink-soft">正在加载…</p>}
      {data && (filtered.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line py-14 text-center text-sm text-ink-soft">
          {photos.length ? "没有匹配的照片" : "还没有照片"}
        </p>
      ) : (
        <>
          <div className="sticky top-0 z-20 mb-4 flex flex-wrap items-center gap-2 border-y border-line bg-paper py-2">
            <button
              type="button"
              onClick={() => setSelected(visibleSelected.length === filtered.length ? [] : filtered.map((photo) => photo.folder))}
              className={ghostButtonClass}
              disabled={deleting}
            >
              {visibleSelected.length === filtered.length ? "取消全选" : "全选当前结果"}
            </button>
            <span className="mr-auto text-xs text-ink-soft">
              {visibleSelected.length ? "已选 " + visibleSelected.length + " / " + filtered.length + " 张" : filtered.length + " 张"}
            </span>
            {visibleSelected.length > 0 && (
              <>
                <button type="button" onClick={() => setSelected([])} className={ghostButtonClass} disabled={deleting}>取消选择</button>
                <button type="button" onClick={() => openMove(visibleSelected)} className={ghostButtonClass} disabled={deleting}>移动所选</button>
                <button type="button" onClick={() => void deletePhotos(visibleSelected)} className={dangerButtonClass} disabled={deleting}>
                  {deleting ? "删除中…" : "删除所选"}
                </button>
              </>
            )}
          </div>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {filtered.map((photo) => {
              const image = thumbnail({
                photo, token, active, cache, onUnauthorized,
                className: "aspect-square w-full object-cover",
                onReady: (source) => {
                  if (photo.private) thumbnailSources.current.set(photo.folder, source);
                },
              });
              return (
                <li key={photo.folder} className="relative min-w-0 overflow-hidden rounded-xl border border-line bg-paper-raised">
                  <label className="absolute left-2 top-2 z-10 flex size-7 cursor-pointer items-center justify-center rounded-md bg-paper-raised/95 shadow-sm">
                    <input
                      type="checkbox"
                      disabled={deleting}
                      checked={selectedSet.has(photo.folder)}
                      onChange={() => toggle(photo.folder)}
                      className="size-4 accent-clay-dark"
                    />
                    <span className="sr-only">选择 {photo.folder}</span>
                  </label>
                  {photo.private ? (
                    <button type="button" onClick={() => previewPrivatePhoto(photo)} aria-label={"预览私密照片 " + photo.folder} className="block w-full">
                      {image}
                    </button>
                  ) : (
                    <a href={photo.full} target="_blank" rel="noreferrer" aria-label={"查看大图 " + photo.folder} className="block">
                      {image}
                    </a>
                  )}
                  <div className="p-2.5">
                    <p title={photo.folder} className="truncate text-sm text-ink">{photo.folder}</p>
                    <div className="flex items-center gap-1.5 text-xs text-ink-soft">
                      <span className="truncate">{albumByFolder.get(photo.folder)?.name || uncategorized.name}</span>
                      {photo.private && <span className="flex shrink-0 items-center gap-1 text-clay-dark"><LockKeyhole size={12} aria-hidden="true" />私密</span>}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button className={ghostButtonClass} type="button" onClick={() => openMove([photo.folder])} disabled={deleting}>移动</button>
                      <button className={ghostButtonClass + " text-red-700"} type="button" onClick={() => void deletePhotos([photo.folder])} disabled={deleting}>删除</button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ))}

      <Dialog open={active && moveFolders.length > 0} onOpenChange={(open) => {
        if (!open && !moving) setMoveFolders([]);
      }}>
        <DialogContent aria-describedby={undefined} className={dialogClass}>
          <DialogTitle>移动 {moveFolders.length} 张照片</DialogTitle>
          <form onSubmit={movePhotos} className="grid gap-4">
            <label className="grid gap-2 text-sm">
              目标专辑
              <select className={inputClass} value={target} onChange={(event) => setTarget(event.target.value)} disabled={moving}>
                <option value="">选择目标专辑</option>
                {moveDestinations.map((album) => <option key={album.id} value={album.id}>{album.name}（{visibility(album)}）</option>)}
              </select>
            </label>
            {moveDestinations.length === 0 && <p className="text-sm text-ink-soft">没有其他专辑，可先在专辑管理中创建。</p>}
            <button disabled={!target || moving} className={primaryButtonClass + " justify-self-end"}>
              {moving ? "移动中…" : "确认移动"}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(previewPhoto)} onOpenChange={(open) => !open && setPrivatePreview(null)}>
        <DialogContent aria-describedby={undefined} className="flex h-[90vh] w-[95vw] max-w-5xl items-center justify-center rounded-2xl border-white/10 bg-[#191919] p-4 text-white">
          <DialogTitle className="sr-only">私密照片预览</DialogTitle>
          {previewPhoto && (
            <PhotoPreview
              key={previewPhoto.folder}
              photo={previewPhoto}
              thumbnail={privatePreview.thumbnail}
              token={token}
              cache={cache}
              onUnauthorized={onUnauthorized}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function PhotoAlbumsDialog({ active, albums, request, refresh, disabled, onRemoved, token, cache, onUnauthorized }) {
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPrivate, setNewPrivate] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editName, setEditName] = useState("");
  const [coverId, setCoverId] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { confirm } = useConfirm();
  const coverAlbum = albums.find((album) => album.id === coverId);

  async function changeAlbum({ id, method, body, success, onSuccess }) {
    if (busy) return;
    setBusy(true);
    try {
      const path = id ? "/api/Albums/" + encodeURIComponent(id) : "/api/Albums";
      await request(path, { method, body });
      onSuccess?.();
      await refresh();
      toast(success, "success");
    } catch (error) {
      toast(error.message, "error");
    } finally {
      setBusy(false);
    }
  }

  function saveName(event, id) {
    event.preventDefault();
    const name = (id ? editName : newName).trim();
    if (!name) return;
    void changeAlbum({
      id,
      method: id ? "PATCH" : "POST",
      body: id ? { name } : { name, private: newPrivate },
      success: id ? "专辑已改名" : "专辑已创建",
      onSuccess: id ? () => setEditingId(null) : () => {
        setNewName("");
        setNewPrivate(false);
      },
    });
  }

  async function deleteAlbum(album) {
    if (album.private && album.photos.length) return;
    const accepted = await confirm({
      title: "删除专辑",
      description: album.photos.length
        ? "删除「" + album.name + "」后，照片将移到公开的「未分类」。"
        : "确定删除空专辑「" + album.name + "」？",
      confirmText: "删除专辑",
    });
    if (accepted) await changeAlbum({
      id: album.id,
      method: "DELETE",
      success: "专辑已删除",
      onSuccess: () => onRemoved(album.id),
    });
  }

  async function changeVisibility(album) {
    const nextPrivate = !album.private;
    const accepted = await confirm({
      title: nextPrivate ? "设为私密专辑" : "公开私密专辑",
      description: nextPrivate
        ? "「" + album.name + "」和其中的照片将只对已登录的账号可见。"
        : "「" + album.name + "」和其中的照片将对所有访客公开。",
      confirmText: nextPrivate ? "确认设为私密" : "确认公开",
      danger: !nextPrivate,
    });
    if (accepted) await changeAlbum({
      id: album.id,
      method: "PATCH",
      body: { private: nextPrivate },
      success: nextPrivate ? "专辑已设为私密" : "专辑已公开",
    });
  }

  function setCover(folder) {
    void changeAlbum({
      id: coverId,
      method: "PATCH",
      body: { cover: folder },
      success: "封面已更新",
      onSuccess: () => setCoverId(null),
    });
  }

  return (
    <Dialog open={active && open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) {
        setCoverId(null);
        setEditingId(null);
        setNewName("");
        setNewPrivate(false);
      }
    }}>
      <DialogTrigger asChild>
        <button disabled={disabled} className={ghostButtonClass + " px-4 py-2.5 text-sm"}>管理专辑</button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className={dialogClass + " max-w-2xl"}>
        <DialogTitle>{coverAlbum ? "设置「" + coverAlbum.name + "」封面" : "管理专辑"}</DialogTitle>
        {coverAlbum ? (
          <>
            <button className={ghostButtonClass + " justify-self-start"} onClick={() => setCoverId(null)}>返回专辑列表</button>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              <button
                type="button"
                disabled={busy}
                className="aspect-square rounded-xl border border-line px-1 text-sm text-ink-soft hover:border-clay"
                onClick={() => setCover(null)}
              >
                使用首图
              </button>
              {coverAlbum.photos.map((photo) => (
                <button
                  key={photo.folder}
                  type="button"
                  disabled={busy}
                  className={"overflow-hidden rounded-xl border " + (
                    photo.folder === coverAlbum.cover?.folder ? "border-clay ring-1 ring-clay" : "border-line hover:border-clay"
                  )}
                  onClick={() => setCover(photo.folder)}
                  aria-label={"设为封面 " + photo.folder}
                >
                  {thumbnail({ photo, token, active, cache, onUnauthorized, sizes: "180px", className: "aspect-square w-full object-cover" })}
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <form onSubmit={(event) => saveName(event)} className="flex flex-wrap items-center gap-2">
              <input
                aria-label="新专辑名称"
                placeholder="新专辑名称"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                disabled={busy}
                className={inputClass + " min-w-0 flex-1"}
              />
              <select
                aria-label="新专辑可见性"
                className={inputClass}
                disabled={busy}
                value={newPrivate ? "private" : "public"}
                onChange={(event) => setNewPrivate(event.target.value === "private")}
              >
                <option value="public">公开</option>
                <option value="private">私密</option>
              </select>
              <button disabled={busy || !newName.trim()} className={primaryButtonClass}>添加</button>
            </form>
            {albums.length === 0 ? <p className="text-sm text-ink-soft">暂无自建专辑</p> : (
              <ul className="divide-y divide-line">
                {albums.map((album) => (
                  <li key={album.id} className="py-3">
                    {editingId === album.id ? (
                      <form onSubmit={(event) => saveName(event, album.id)} className="flex flex-wrap items-center gap-2">
                        <input
                          autoFocus
                          aria-label="专辑新名称"
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                          className={inputClass + " min-w-0 flex-1"}
                          disabled={busy}
                        />
                        <button disabled={busy || !editName.trim()} className={ghostButtonClass}>保存</button>
                        <button type="button" onClick={() => setEditingId(null)} className={ghostButtonClass}>取消</button>
                      </form>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {album.cover && thumbnail({ photo: album.cover, token, active, cache, onUnauthorized, sizes: "40px", className: "size-10 rounded-lg object-cover" })}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm text-ink">{album.name}</p>
                          <p className="text-xs text-ink-soft">{visibility(album)} · {album.photos.length} 张照片</p>
                          {album.private && album.photos.length > 0 && <p className="text-xs text-ink-soft">清空专辑后可删除</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button disabled={busy} className={ghostButtonClass} onClick={() => {
                            setEditingId(album.id);
                            setEditName(album.name);
                          }}>重命名</button>
                          <button disabled={busy || !album.photos.length} className={ghostButtonClass} onClick={() => setCoverId(album.id)}>设封面</button>
                          <button disabled={busy} className={ghostButtonClass} onClick={() => void changeVisibility(album)}>{album.private ? "设为公开" : "设为私密"}</button>
                          <button disabled={busy || (album.private && album.photos.length > 0)} className={dangerButtonClass} onClick={() => void deleteAlbum(album)}>删除</button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
