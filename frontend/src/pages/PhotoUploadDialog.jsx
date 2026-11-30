import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { inputClass, primaryButtonClass, ghostButtonClass } from "../lib/ui-classes";

const UPLOAD_STATUS = {
  waiting: "排队中",
  uploading: "上传中…",
  done: "已上传",
  error: "失败",
};

function SelectedPhoto({ item, onRemove }) {
  const imageRef = useRef(null);

  useEffect(() => {
    const url = URL.createObjectURL(item.file);
    imageRef.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [item.file]);

  return (
    <li className="flex min-w-0 items-center gap-2 rounded-xl border border-line p-2">
      <img ref={imageRef} alt="" className="size-10 shrink-0 rounded-lg bg-paper object-cover" />
      <span title={item.file.name} className="min-w-0 flex-1 truncate text-xs text-ink">{item.file.name}</span>
      <button type="button" onClick={onRemove} className={ghostButtonClass} aria-label={"移除 " + item.file.name}>移除</button>
    </li>
  );
}

export default function PhotoUploadDialog({ active, albums, defaultAlbumId, request, onFinished, disabled }) {
  const [open, setOpen] = useState(false);
  const [albumId, setAlbumId] = useState("");
  const [pending, setPending] = useState([]);
  const [queue, setQueue] = useState([]);
  const [running, setRunning] = useState(false);
  const idRef = useRef(0);
  const toast = useToast();
  const albumsById = new Map(albums.map((album) => [album.id, album]));

  const target = albumId || defaultAlbumId;
  const targetAlbum = albumsById.get(target);
  const activeCount = queue.filter(({ status }) => status === "waiting" || status === "uploading").length;
  const finished = queue.length - activeCount;
  const failures = queue.filter(({ status }) => status === "error").length;

  function addFiles(event) {
    const items = Array.from(event.target.files, (file) => ({ file, id: ++idRef.current }));
    event.target.value = "";
    setPending((previous) => [...previous, ...items]);
  }

  function updateItem(id, changes) {
    setQueue((previous) => previous.map((item) => item.id === id ? { ...item, ...changes } : item));
  }

  async function upload(item) {
    updateItem(item.id, { status: "uploading", error: "" });

    try {
      const body = new FormData();
      body.append("file", item.file);
      body.append("album_id", item.albumId);
      body.append("expected_private", String(item.private));
      await request("/api/upload", { method: "POST", body });
      updateItem(item.id, { status: "done", file: null });
      return true;
    } catch (error) {
      updateItem(item.id, { status: "error", error: error.message });
      return false;
    }
  }

  async function run(items) {
    setRunning(true);
    try {
      let index = 0;
      let uploaded = 0;
      const workers = Array.from({ length: Math.min(items.length, 3) }, async () => {
        while (index < items.length) {
          const item = items[index++];
          if (await upload(item)) uploaded++;
        }
      });
      await Promise.all(workers);

      const failed = items.length - uploaded;
      if (failed) toast("已上传 " + uploaded + " 张，" + failed + " 张失败", "error");
      else toast("已上传 " + uploaded + " 张照片", "success");
      await onFinished();
    } finally {
      setRunning(false);
    }
  }

  function start(event) {
    event.preventDefault();
    if (!pending.length || running || !targetAlbum) return;
    const items = pending.map((item) => ({
      ...item,
      name: item.file.name,
      albumId: target,
      albumName: targetAlbum.name,
      private: Boolean(targetAlbum.private),
      status: "waiting",
      error: "",
    }));
    setAlbumId(target);
    setPending([]);
    setQueue((previous) => [...items, ...previous]);
    void run(items);
  }

  function retry(item) {
    const album = albumsById.get(item.albumId);
    if (running || !album || Boolean(album.private) !== item.private) return;
    void run([item]);
  }

  return (
    <Dialog open={active && open} onOpenChange={(next) => {
      if (next && !pending.length) setAlbumId(defaultAlbumId);
      setOpen(next);
    }}>
      <DialogTrigger asChild>
        <button type="button" disabled={disabled} className={primaryButtonClass}>
          {activeCount ? "正在上传（" + activeCount + "）" : failures ? "上传照片（" + failures + " 张失败）" : "上传照片"}
        </button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-h-[85vh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-2xl bg-paper-raised">
        <DialogTitle>上传照片</DialogTitle>
        <form onSubmit={start} className="grid gap-4">
          <label className="grid gap-2 text-sm">
            目标专辑
            <select
              value={target}
              onChange={(event) => setAlbumId(event.target.value)}
              className={inputClass}
            >
              {!targetAlbum && <option value={target} disabled>专辑已删除，请重新选择</option>}
              {albums.map((album) => <option key={album.id} value={album.id}>{album.name}（{album.private ? "私密" : "公开"}）</option>)}
            </select>
          </label>
          <label className="grid gap-2 text-sm">
            选择图片
            <input
              type="file"
              accept="image/*"
              multiple
              onChange={addFiles}
              className="w-full rounded-xl border border-line bg-paper px-3 py-2 text-sm text-ink-soft file:mr-2 file:cursor-pointer file:rounded-lg file:border-0 file:bg-paper-raised file:px-3 file:py-1.5 file:text-sm file:text-ink"
            />
          </label>
          {pending.length > 0 && (
            <ul className="grid gap-2 sm:grid-cols-2">
              {pending.map((item) => (
                <SelectedPhoto
                  key={item.id}
                  item={item}
                  onRemove={() => setPending((previous) => previous.filter(({ id }) => id !== item.id))}
                />
              ))}
            </ul>
          )}
          <button disabled={running || !pending.length || !targetAlbum} className={primaryButtonClass + " justify-self-end"}>
            {pending.length ? "上传 " + pending.length + " 张照片" : "开始上传"}
          </button>
        </form>

        {queue.length > 0 && (
          <section className="border-t border-line pt-4" aria-label="上传队列">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p role="status" className="text-sm text-ink-soft">
                已处理 {finished} / {queue.length} 张{failures ? " · " + failures + " 张失败" : ""}
              </p>
              {finished > 0 && queue.some(({ status }) => status === "done") && (
                <button
                  type="button"
                  className={ghostButtonClass}
                  onClick={() => setQueue((previous) => previous.filter(({ status }) => status !== "done"))}
                >
                  清除已完成
                </button>
              )}
            </div>
            <progress
              aria-label="照片上传进度"
              value={finished}
              max={queue.length}
              className="h-2 w-full accent-clay-dark"
            />
            <ul className="mt-3 divide-y divide-line">
              {queue.map((item) => {
                const album = albumsById.get(item.albumId);
                const changed = album && Boolean(album.private) !== item.private;
                const retryError = !album ? "原专辑已删除，请重新选图并指定新专辑。"
                  : changed ? "原专辑可见性已变更，请重新选图并确认目标专辑。" : item.error;
                return (
                  <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <div className="min-w-0 max-w-full flex-1">
                      <p className="truncate text-ink">{item.name}</p>
                      <p className="truncate text-xs text-ink-soft">{album?.name || item.albumName}（{item.private ? "私密" : "公开"}）</p>
                      {item.status === "error" && (
                        <p className="mt-1 break-words text-xs text-red-700">
                          {retryError}
                        </p>
                      )}
                    </div>
                    {item.status === "error" ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={running || !album || changed}
                          onClick={() => retry(item)}
                          className={ghostButtonClass}
                        >
                          重试
                        </button>
                        <button
                          type="button"
                          onClick={() => setQueue((previous) => previous.filter(({ id }) => id !== item.id))}
                          className={ghostButtonClass}
                        >
                          移除
                        </button>
                      </div>
                    ) : <span className="text-xs text-ink-soft">{UPLOAD_STATUS[item.status]}</span>}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
