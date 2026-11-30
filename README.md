# 个人网站项目

这是一个由前端 (React + Vite + Tailwind) 和后端 (FastAPI) 组成的个人作品展示网站。主要功能包括博客阅读、照片相册以及后台管理界面，用于上传/删除图片。前端静态资源通过 Nginx 部署，后端提供 REST API 服务并处理图片转换。

---

## 项目地址
[https://github.com/pestcide/my_portfolio](https://github.com/pestcide/my_portfolio)

## ✨ 项目功能

- **博客列表**：目录页展示所有放在 `Blogs/` 文件夹下的 Markdown 文档，点击后可查看文章，支持 GitHub 风格 Markdown、公式、代码高亮和目录生成。
- **照片相册**：瀑布流展示服务器中 `Media/` 文件夹下的 WebP 图像，点击可预览大图。
- **后台管理**：登录后可上传图片（后端自动生成缩略图和大图）、预览即将上传的文件、单张或批量删除已有图片。
- **认证**：使用 JWT token 保护登录、上传和删除接口，账号密码可在 `backend/auth.py` 中修改。
- **图片处理**：后端使用 Pillow 进行裁剪、WEBP 转换并保留 EXIF 方向信息；本地有辅助脚本 `backend/generate_photos.py` 用于预处理照片。
- **前端构建**：使用 Vite 打包，生成的 `dist` 文件夹可直接由 Nginx 或其他静态服务器提供服务。

---

## 📁 项目结构

```
my_portfolio/
├── nginx.conf                # 示例 Nginx 配置
├── backend/
│   ├── main.py               # FastAPI 应用
│   ├── auth.py               # 简单的 JWT 认证
│   ├── requirements.txt      # Python 依赖
│   └── generate_photos.py    # 本地图片处理脚本
├── Blogs/                    # 存放博客 Markdown 文档的目录
├── Media/                    # 生成的 WebP 图片目录（运行后端自动创建）
├── frontend/                 # React + Vite 前端代码
│   ├── public/
│   ├── src/                  # 页面组件、样式等
│   ├── package.json
│   └── ...
└── README.md
```

---

## 🛠️ 环境准备

### 后端

1. 安装 Python 3.10+。
2. 创建虚拟环境并激活（可使用 `venv`、`conda` 等）。
3. 安装依赖：
   ```bash
   cd backend
   pip install -r requirements.txt
   ```
4. 首次登录会初始化 `backend/auth_data.json`。公开部署前，在后台的「账号」页面修改初始密码，并备份该文件。

### 前端

1. 安装 Node.js 22.12 或更高版本。使用 Node.js 20 时需 20.19 或更高的 20.x 版本。
2. 进入前端目录并安装依赖：
   ```bash
   cd frontend
   npm install
   ```

---

## 🚀 本地运行

### 后端启动

```bash
cd backend
# 开发模式
uvicorn main:app --reload --host 0.0.0.0 --port 8000

# 或者生产模式
# uvicorn main:app --host 0.0.0.0 --port 8000
```

API 将可在 `http://localhost:8000` 访问，常用端点：

- `GET /api/Media`：获取图片列表
- `POST /api/login`：登录获取 token（请求 JSON 包含 `username` 和 `password`）
- `POST /api/upload`：上传图片（需 `Authorization: Bearer <token>`）
- `DELETE /api/delete?folder=xxx`：删除图片文件夹
- `GET /api/Blogs`：读取博客列表
- `GET /api/me`：验证 token

### 前端开发

```bash
cd frontend
npm run dev
```

打开 `http://localhost:5173` 即可预览。

构建静态文件：

```bash
npm run build
# 结果在 frontend/dist/ 下
``` 

---

## 🧱 Nginx 部署前端

示例配置文件见根目录的 `nginx.conf`，内容已更新如下（请参照该文件）：

```nginx
worker_processes  auto;

events {
    worker_connections  1024;
}

http {
    include       /etc/nginx/mime.types;
    default_type  application/octet-stream;

    sendfile on;
    tcp_nopush on;
    tcp_nodelay on;

    gzip on;
    gzip_min_length 1k;
    gzip_comp_level 6;
    gzip_types
      text/plain
      text/css
      application/javascript
      application/json
      image/svg+xml;
    gzip_vary on;

    server {
        listen 8080;            # 避免和系统 nginx 端口冲突，可改为 80 或其他
        server_name localhost;

        root /path/to/my_portfolio/frontend/dist;   # ⚠️ 改为你的 dist 绝对路径
        index index.html;

        location / {
            try_files $uri /index.html;
        }

        location ~* \.(js|css|png|jpg|jpeg|webp|gif|svg|ico|woff|woff2)$ {
            expires 1y;
            add_header Cache-Control "public, immutable";
        }

        access_log off;
    }
}
```

- 将 `root` 修改为前端构建输出的 `dist` 绝对路径。
- 监听端口默认是 `8080`；如果需要使用 `80` 或其他端口，请相应更改。
- 若希望前端通过同一域名访问后台 API，可在 `server` 中添加：
  ```nginx
  location /api/ {
      proxy_pass http://127.0.0.1:8000;
  }
  ```
  如不需要代理，前端仍可直接请求后端地址或部署在不同域名下。
- 其余 gzip、缓存设置可以根据性能要求进行调整。

部署时，将 `frontend/dist` 中的静态文件放到配置的 `root` 路径，然后执行：

```bash
sudo nginx -c /path/to/nginx.conf -s reload
```

---

---

## 📦 图片管理

- 上传会生成 `400.webp`、`800.webp` 缩略图、`1280.webp` 预览图和 `2400.webp` 大图。公开照片存放于 `Media/<name>/`。已经加载的缩略图会先出现在预览中，「查看高清图」会按需加载 `2400.webp`。
- 在项目根目录运行 `python backend/backfill_photo_variants.py`，可为现有公开和私密照片补齐新档位。脚本保留已有图片文件，可重复运行。
- 在后台「照片 → 管理专辑」可以创建私密专辑，或修改已有专辑的可见范围。通过相册页的「私密相册」入口，使用现有后台账号登录后即可查看。
- 私密照片与相册配置存放在 `backend/.private-media/`，备份和迁移时应与 `Media/` 一起保存。部署时让 Nginx 将 `/Media/` 转发到 FastAPI。公开照片改为私密后，原公开链接会失效，已被下载的副本和旧缓存仍可能存在。
- 如果需要离线预处理本地图片，可使用 `python backend/generate_photos.py`，将 `src/assets/photos` 目录下的图片按同样的规则生成 WebP 文件。

---

## 📝 博客写作

1. 登录后台，在「文章」中点击「写文章」，或点击已有文章的标题继续编辑。
2. 可视化编辑器支持标题、表格、代码块、公式和图片，也可以切换到 Markdown 源码。编辑会自动保存草稿，点击「预览」可以查看前台排版。
3. 点击「发布」或「更新」才会更新公开页面。已上线文章继续使用原来的正文链接和相对配图路径。
4. 点击「放弃更改」可撤销已经自动保存的修改。已发布文章恢复到当前公开版本。尚未发布的草稿恢复到本次打开编辑器时的内容。

已发布的 Markdown 与配图存放在 `Blogs/`。私有草稿、待发布配图和文章元数据存放在 `backend/.blog-drafts/`。迁移和备份时请连同 `Blogs/`、`Media/` 及 `backend/auth_data.json` 一起保留，并让 FastAPI 进程拥有写权限。Nginx 示例会对公开正文重新验证缓存。部署时先备份内容，再更新前端、后端和 Nginx 配置。

---

## 🔐 安全提醒

- 后台为单管理员模式。公开部署请配置 HTTPS，并限制 `backend/auth_data.json` 的读取权限。该文件包含密码哈希和 JWT 签名密钥。

---

## 📄 许可

根据需要添加许可信息，例如 MIT。

---

如有问题或建议，欢迎联系。祝你使用愉快！
