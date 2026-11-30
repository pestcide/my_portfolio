import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import AccountAdmin from "./AccountAdmin";
import BlogAdmin from "./BlogAdmin";
import PhotosAdmin from "./PhotosAdmin";
import { ghostButtonClass } from "../lib/ui-classes";

const TABS = [
  { id: "blogs", label: "文章" },
  { id: "photos", label: "照片" },
  { id: "account", label: "账号" },
];

export default function Admin() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [auth, setAuth] = useState("checking");
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();
  const token = localStorage.getItem("token");
  const requestedTab = searchParams.get("tab");
  const tab = TABS.some(({ id }) => id === requestedTab) ? requestedTab : "blogs";

  function setTab(id) {
    if (tab === id) return;
    const next = new URLSearchParams(searchParams);
    next.set("tab", id);
    setSearchParams(next);
    window.scrollTo(0, 0);
  }

  function logout() {
    localStorage.removeItem("token");
    navigate("/login", { replace: true });
  }

  useEffect(() => {
    if (!token) {
      navigate("/login", { replace: true });
      return;
    }

    const controller = new AbortController();
    fetch("/api/me", {
      headers: { Authorization: "Bearer " + token },
      signal: controller.signal,
    }).then((response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        localStorage.removeItem("token");
        navigate("/login", { replace: true });
        return;
      }
      setAuth(response.ok ? "authorized" : "failed");
    }).catch(() => {
      if (!controller.signal.aborted) setAuth("failed");
    });
    return () => controller.abort();
  }, [token, navigate, attempt]);

  if (auth !== "authorized") {
    return (
      <main className="grid min-h-screen place-content-center gap-3 bg-paper px-5 text-center text-sm text-ink-soft">
        {auth === "checking" ? <p role="status">正在验证登录…</p> : (
          <>
            <p role="alert">无法验证登录，请检查连接后重试。</p>
            <button
              onClick={() => {
                setAuth("checking");
                setAttempt((count) => count + 1);
              }}
              className={ghostButtonClass + " justify-self-center"}
            >
              重试
            </button>
          </>
        )}
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-paper px-4 py-8 text-ink sm:px-6 sm:py-12">
      <div className="mx-auto max-w-6xl">
        <header className="mb-7 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">后台管理</h1>
          <div className="flex flex-wrap gap-2">
            <Link to="/" className={ghostButtonClass + " px-3.5 py-2"}>查看网站</Link>
            <button type="button" onClick={logout} className={ghostButtonClass + " px-3.5 py-2"}>退出登录</button>
          </div>
        </header>

        <nav aria-label="后台导航" className="mb-7 flex gap-7 border-b border-line">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-current={tab === id ? "page" : undefined}
              onClick={() => setTab(id)}
              className={"-mb-px border-b-2 pb-2.5 text-sm transition " + (
                tab === id ? "border-clay font-medium text-ink" : "border-transparent text-ink-soft hover:text-ink"
              )}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === "blogs" && <BlogAdmin token={token} />}
        <div hidden={tab !== "photos"}>
          <PhotosAdmin active={tab === "photos"} token={token} />
        </div>
        {tab === "account" && <AccountAdmin />}
      </div>
    </main>
  );
}
