import { useCallback, useState, useEffect, useRef } from "react";
import { Link, Navigate, useLocation, useSearchParams, useNavigate } from "react-router-dom";
import { LockKeyhole } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import PhotoThumbnail from "@/components/ui/photo-thumbnail";
import PhotoPreview from "@/components/ui/photo-preview";
import { PRIVATE_PHOTOS_PATH, privatePhotosLogin } from "@/lib/photo-routes";
import { GALLERY_THUMB_SIZES } from "@/lib/photo-variants";
import { usePrivatePhotoCache } from "@/lib/use-private-photo";
import { ghostButtonClass } from "@/lib/ui-classes";

const ALL_ID = "__all__";

export default function Photos({ privateGallery = false }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const token = privateGallery ? localStorage.getItem("token") : null;
  const [data, setData] = useState({
    albums: [],
    uncategorized: null,
    all_photos: [],
  });
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const thumbnailSources = useRef(new Map());
  const cache = usePrivatePhotoCache(privateGallery, token);

  const activeId = searchParams.get("album") || ALL_ID;

  const redirectToLogin = useCallback(() => {
    cache.clear();
    if (localStorage.getItem("token") === token) localStorage.removeItem("token");
    navigate(privatePhotosLogin(window.location.search), { replace: true });
  }, [cache, navigate, token]);

  useEffect(() => {
    if (privateGallery && !token) return;
    const controller = new AbortController();

    async function load() {
      try {
        const response = await fetch(privateGallery ? "/api/private-albums" : "/api/Albums", {
          headers: privateGallery ? { Authorization: "Bearer " + token } : undefined,
          cache: privateGallery ? "no-store" : undefined,
          redirect: privateGallery ? "error" : undefined,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (privateGallery && (response.status === 401 || response.status === 403)) {
          redirectToLogin();
          return;
        }
        if (!response.ok) throw new Error("无法加载相册");
        const albums = await response.json();
        if (!controller.signal.aborted) setData(albums);
      } catch {
        if (!controller.signal.aborted) setLoadError("相册加载失败，请重试。");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [attempt, privateGallery, redirectToLogin, token]);

  useEffect(() => {
    if (!privateGallery) return;
    function onStorage(event) {
      if ((event.key === "token" || event.key === null) && !localStorage.getItem("token")) {
        redirectToLogin();
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [privateGallery, redirectToLogin]);

  function setActive(id) {
    setPreview(null);
    if (id === ALL_ID) {
      searchParams.delete("album");
      setSearchParams(searchParams, { replace: true });
    } else {
      setSearchParams({ album: id }, { replace: true });
    }
  }

  // 标签/侧栏数据源：全部 + 各专辑 + 未分类
  const albumTabs = [
    { id: ALL_ID, name: "全部", photos: data.all_photos },
    ...data.albums,
    ...(!privateGallery && data.uncategorized ? [data.uncategorized] : []),
  ];

  const photos =
    activeId === ALL_ID
      ? data.all_photos
      : albumTabs.find((a) => a.id === activeId)?.photos || [];

  // ===== 预览键盘导航（← / →） =====
  const previewIndex = preview
    ? photos.findIndex((p) => p.folder === preview.folder)
    : -1;
  const previewPhoto = photos[previewIndex];

  function showPreview(photo) {
    const loaded = thumbnailSources.current.get(photo.folder);
    setPreview({
      folder: photo.folder,
      thumbnail: privateGallery ? cache.peek(loaded?.source, token) : null,
      thumbnailImage: privateGallery ? null : loaded?.image,
    });
  }

  function stepPreview(dir) {
    if (previewIndex < 0 || photos.length === 0) return;
    const next =
      (previewIndex + dir + photos.length) % photos.length;
    showPreview(photos[next]);
  }

  useEffect(() => {
    if (!previewPhoto) return;
    const handler = (e) => {
      if (e.key === "ArrowRight") stepPreview(1);
      if (e.key === "ArrowLeft") stepPreview(-1);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  });

  if (privateGallery && !token) return <Navigate to={privatePhotosLogin(location.search)} replace />;

  return (
    <div className="relative w-full min-h-screen bg-paper text-ink">
      {/* 返回首页 */}
      <button
        onClick={() => navigate(privateGallery ? "/photos" : "/")}
        className="
          fixed top-6 left-6 z-20
          h-9 px-4
          flex items-center
          rounded-full
          bg-paper-raised
          border border-line
          text-sm text-ink-soft
          transition-all duration-300
          hover:text-clay-dark hover:border-clay/50
          shadow-[0_2px_10px_rgba(25,25,25,0.06)]
        "
      >
        ← 返回
      </button>

      <div className="relative z-10 max-w-7xl mx-auto px-6 py-16 page-enter">
        {/* ===== 页头 ===== */}
        <div className="mb-10 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-4xl font-semibold tracking-tight">
              {privateGallery ? "私密相册" : "相册"}
            </h1>
            <p className="text-sm text-ink-faint mt-1">Photographs</p>
          </div>
          <div className="flex items-center gap-3">
            {!privateGallery && (
              <Link to={PRIVATE_PHOTOS_PATH} className={ghostButtonClass + " inline-flex items-center gap-1.5 px-3.5 py-2"}>
                <LockKeyhole size={14} aria-hidden="true" />
                私密相册
              </Link>
            )}
            <span className="text-sm text-ink-faint tabular-nums">{photos.length} 张</span>
          </div>
        </div>

        <div className="flex gap-10">
          {/* ===== 左侧专辑栏（桌面端） ===== */}
          <aside className="hidden lg:block w-44 shrink-0">
            <div className="sticky top-16">
              <div className="font-display text-xs uppercase tracking-[0.2em] text-ink-faint mb-4">
                Albums
              </div>
              <div className="flex flex-col">
                {albumTabs.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActive(tab.id)}
                    className={`
                      flex items-baseline justify-between gap-2 py-2 text-sm text-left transition
                      ${
                        activeId === tab.id
                          ? "text-ink font-medium"
                          : "text-ink-soft hover:text-clay-dark"
                      }
                    `}
                  >
                    <span className="link-underline">{tab.name}</span>
                    <span className="text-xs text-ink-faint tabular-nums">
                      {tab.photos?.length ?? 0}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </aside>

          <div className="flex-1 min-w-0">
            {/* ===== 移动端专辑下拉 ===== */}
            <select
              aria-label="按专辑筛选"
              value={activeId}
              onChange={(e) => setActive(e.target.value)}
              className="lg:hidden w-full mb-6 px-4 py-2.5 rounded-xl bg-paper-raised border border-line text-sm text-ink outline-none"
            >
              {albumTabs.map((tab) => (
                <option key={tab.id} value={tab.id}>
                  {tab.name}（{tab.photos?.length ?? 0} 张）
                </option>
              ))}
            </select>

            {/* Masonry 瀑布流 */}
            {loading ? (
              <div className="text-ink-faint text-sm py-20 text-center">
                加载中...
              </div>
            ) : loadError ? (
              <div role="alert" className="space-y-3 py-20 text-center text-sm text-ink-soft">
                <p>{loadError}</p>
                <button className={ghostButtonClass} type="button" onClick={() => {
                  setLoading(true);
                  setLoadError("");
                  setAttempt((previous) => previous + 1);
                }}>重试</button>
              </div>
            ) : photos.length === 0 ? (
              <div className="text-ink-faint text-sm py-20 text-center">
                该专辑暂无照片
              </div>
            ) : (
              <div className="columns-2 md:columns-4 xl:columns-5 gap-4 space-y-4">
                {photos.map((photo, index) => (
                  <button
                    type="button"
                    key={photo.folder}
                    aria-label={"预览 " + photo.folder}
                    className="group block w-full break-inside-avoid rounded-xl text-left"
                    onClick={() => showPreview(photo)}
                  >
                    <PhotoThumbnail
                      photo={photo}
                      sizes={GALLERY_THUMB_SIZES}
                      token={token}
                      cache={cache}
                      privateImage={privateGallery}
                      highPriority={index < 2}
                      onUnauthorized={redirectToLogin}
                      onReady={(source, image) => thumbnailSources.current.set(photo.folder, { source, image })}
                      className="h-auto w-full rounded-xl transition-transform duration-300 group-hover:scale-[1.02] shadow-[0_2px_12px_rgba(25,25,25,0.08)]"
                      placeholderClassName="w-full rounded-xl bg-paper-raised text-ink-soft"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ===== 预览弹窗（保留暗底） ===== */}
      <Dialog open={Boolean(previewPhoto)} onOpenChange={() => setPreview(null)}>
        <DialogContent
          aria-describedby={undefined}
          className="
            z-50
            w-[95vw]
            h-[95vh]
            max-w-none
            max-h-none
            bg-[#191919]
            border border-white/10
            rounded-2xl
            p-4
            flex items-center justify-center
            focus:outline-none
          "
        >
          <DialogTitle className="sr-only">照片预览</DialogTitle>
          {previewPhoto && (
            <>
              <PhotoPreview
                key={previewPhoto.folder}
                photo={previewPhoto}
                thumbnail={preview.thumbnail}
                thumbnailImage={preview.thumbnailImage}
                token={token}
                cache={cache}
                privateImage={privateGallery}
                onUnauthorized={redirectToLogin}
              />

              {/* 计数 + 操作提示 */}
              {previewIndex >= 0 && (
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 text-xs text-neutral-500 tabular-nums">
                  {previewIndex + 1} / {photos.length}
                  <span className="hidden sm:inline ml-3 text-neutral-700">
                    ← → 切换
                  </span>
                </div>
              )}

              {/* 左右切换按钮 */}
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="上一张"
                    onClick={(e) => {
                      e.stopPropagation();
                      stepPreview(-1);
                    }}
                    className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/5 border border-white/10 text-neutral-300 hover:text-clay hover:bg-white/10 transition flex items-center justify-center"
                  >
                    ←
                  </button>
                  <button
                    type="button"
                    aria-label="下一张"
                    onClick={(e) => {
                      e.stopPropagation();
                      stepPreview(1);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-white/5 border border-white/10 text-neutral-300 hover:text-clay hover:bg-white/10 transition flex items-center justify-center"
                  >
                    →
                  </button>
                </>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
