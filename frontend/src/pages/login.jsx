
import { useState, useEffect } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { loginDestination, PRIVATE_PHOTOS_PATH } from "@/lib/photo-routes";

export default function Login() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(() => Boolean(localStorage.getItem("token")));
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const destination = loginDestination(searchParams.get("returnTo"));
  const privateLogin = destination.startsWith(PRIVATE_PHOTOS_PATH);

  // ===== 检测 token 合法性 =====
  useEffect(() => {
    const token = localStorage.getItem("token");

    if (!token) return;
    const controller = new AbortController();

    fetch("/api/me", {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        if (res.ok) {
          navigate(destination, { replace: true });
        } else {
          if (res.status === 401 || res.status === 403) localStorage.removeItem("token");
          setChecking(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => controller.abort();
  }, [destination, navigate]);

  // ===== 登录 =====
  async function handleLogin(e) {
    e.preventDefault();
    setLoading(true);
    setError("");

    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          username,
          password,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.detail || "登录失败");
      }

      if (typeof data.token !== "string" || !data.token) throw new Error("登录响应缺少凭据，请重试");
      localStorage.setItem("token", data.token);
      navigate(destination, { replace: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  // ===== 检测中 =====
  if (checking) {
    return (
      <div className="w-screen h-screen bg-paper flex items-center justify-center text-ink-faint text-sm">
        正在验证登录…
      </div>
    );
  }

  return (
    <div className="w-screen min-h-screen bg-paper text-ink flex items-center justify-center px-4 page-enter">
      <div className="w-full max-w-sm">
        <h1 className="font-display text-2xl font-semibold text-ink tracking-tight mb-1">
          {privateLogin ? "登录查看私密相册" : "后台登录"}
        </h1>
        <p className="text-xs text-ink-faint mb-10">
          {privateLogin ? "请使用网站账号登录。" : "Golem 的摄影与博客 · 管理入口"}
        </p>

        <form onSubmit={handleLogin} className="flex flex-col gap-4">
          <input
            type="text"
            aria-label="用户名"
            autoComplete="username"
            placeholder="用户名"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className="px-4 py-3 rounded-xl bg-paper-raised border border-line text-sm text-ink placeholder:text-ink-faint outline-none focus:border-clay/60 transition"
          />

          <input
            type="password"
            aria-label="密码"
            autoComplete="current-password"
            placeholder="密码"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className="px-4 py-3 rounded-xl bg-paper-raised border border-line text-sm text-ink placeholder:text-ink-faint outline-none focus:border-clay/60 transition"
          />

          {error && (
            <div role="alert" className="text-red-600 text-xs">{error}</div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="mt-4 py-3 rounded-full bg-ink text-paper text-sm font-semibold hover:bg-clay-dark transition disabled:opacity-40"
          >
            {loading ? "登录中..." : "登录"}
          </button>
        </form>
        {privateLogin && <Link to="/photos" className="mt-5 block text-center text-sm text-ink-soft hover:text-clay-dark">返回公开相册</Link>}
      </div>
    </div>
  );
}
