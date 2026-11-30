from fastapi import FastAPI
from private_albums import PhotoAlbums
import os
import json
import re
import uuid
from auth import verify_token, create_token, verify_user, change_password
from blog_drafts import BlogDrafts, BlogStaticFiles, TEMP_PREFIX, summarize, write_atomic
from fastapi import HTTPException, Depends
import shutil
from fastapi import UploadFile, File
from PIL import Image, ImageOps
from datetime import datetime


app = FastAPI()

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PHOTO_DIR = os.path.join(BASE_DIR, "..", "Media")
BLOG_DIR = os.path.join(BASE_DIR, "..", "Blogs")

if not os.path.exists(PHOTO_DIR):
    os.makedirs(PHOTO_DIR, exist_ok=True)
if not os.path.exists(BLOG_DIR):
    os.makedirs(BLOG_DIR, exist_ok=True)

app.mount("/Blogs", BlogStaticFiles(directory=BLOG_DIR), name="Blogs")
app.include_router(PhotoAlbums(PHOTO_DIR, os.path.join(BASE_DIR, ".private-media"), BLOG_DIR).router())


@app.post("/api/login")
def login(data: dict):
    username = data.get("username")
    password = data.get("password")

    if not verify_user(username, password):
        raise HTTPException(status_code=401, detail="账号或密码错误")

    token = create_token(username)

    return {
        "token": token,
        "token_type": "bearer"
    }


@app.post("/api/change-password")
def update_password(data: dict, user: str = Depends(verify_token)):
    old = data.get("old_password") or ""
    new = data.get("new_password") or ""

    if len(new) < 6:
        raise HTTPException(400, "新密码至少 6 位")

    try:
        change_password(old, new)
    except ValueError as e:
        raise HTTPException(400, str(e))

    return {"msg": "密码修改成功，请使用新密码重新登录"}


# ==================== 头像 ====================

AVATAR_PATH = os.path.join(PHOTO_DIR, "avatar.webp")


@app.get("/api/avatar")
def get_avatar():
    """返回头像地址（带 mtime 参数做缓存穿透）；未上传时 url 为 null"""
    if os.path.exists(AVATAR_PATH):
        return {
            "url": f"/Media/avatar.webp?t={int(os.path.getmtime(AVATAR_PATH))}"
        }
    return {"url": None}


@app.post("/api/avatar")
def update_avatar(
    file: UploadFile = File(...),
    user: str = Depends(verify_token)
):
    """上传头像：居中裁剪为正方形，400x400 WebP"""
    if not file.content_type.startswith("image/"):
        raise HTTPException(400, "只能上传图片文件")

    temp_path = os.path.join(PHOTO_DIR, "avatar_temp")
    with open(temp_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        with Image.open(temp_path) as img:
            img = ImageOps.exif_transpose(img).convert("RGB")

            # 居中裁剪为正方形
            w, h = img.size
            side = min(w, h)
            left = (w - side) // 2
            top = (h - side) // 2
            img = img.crop((left, top, left + side, top + side))
            img = img.resize((400, 400), Image.LANCZOS)

            img.save(AVATAR_PATH, "WEBP", quality=85, method=6)
    except Exception:
        raise HTTPException(500, "头像处理失败")
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)

    return {
        "msg": "头像上传成功",
        "url": f"/Media/avatar.webp?t={int(os.path.getmtime(AVATAR_PATH))}",
    }

@app.get("/api/me")
def get_me(user: str = Depends(verify_token)):
    return {
        "username": user
    }


@app.get("/api/Blogs")
def list_blogs():
    metadata = blog_drafts.published_details()
    blogs = []

    for folder in os.listdir(BLOG_DIR):
        folder_path = os.path.join(BLOG_DIR, folder)

        if folder.startswith(TEMP_PREFIX) or not os.path.isdir(folder_path) or os.path.islink(folder_path):
            continue

        md_files = [
            f for f in os.listdir(folder_path)
            if f.endswith(".md")
        ]

        for md in md_files:
            md_path = os.path.join(folder_path, md)
            blogs.append({
                "folder": folder,
                "title": metadata.get(folder, {}).get("title", folder),
                "folder_url": f"/Blogs/{folder}",
                "md_url": f"/Blogs/{folder}/{md}",
                "date": datetime.fromtimestamp(
                    os.path.getmtime(md_path)
                ).strftime("%Y-%m-%d"),
                "mtime": os.path.getmtime(md_path),
            })

    # 最新修改在前
    blogs.sort(key=lambda b: b["mtime"], reverse=True)
    for b in blogs:
        b.pop("mtime", None)

    return blogs


# ==================== 博客专栏数据层 ====================

COLUMNS_FILE = os.path.join(BLOG_DIR, "columns.json")


def scan_blog_folders():
    """扫描 Blogs 下的文章文件夹（至少含一个 .md 文件）"""
    folders = []
    for name in os.listdir(BLOG_DIR):
        folder_path = os.path.join(BLOG_DIR, name)
        if not name.startswith(TEMP_PREFIX) and os.path.isdir(folder_path) and not os.path.islink(folder_path):
            has_md = any(
                entry.name.endswith(".md") and entry.is_file(follow_symlinks=False)
                for entry in os.scandir(folder_path)
            )
            if has_md:
                folders.append(name)
    return folders


def _read_columns_file():
    try:
        with open(COLUMNS_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data.get("columns"), list):
            return data["columns"]
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        pass
    return None


def _write_columns_file(columns):
    data = json.dumps({"columns": columns}, ensure_ascii=False, indent=2).encode("utf-8")
    write_atomic(COLUMNS_FILE, data, public=True)


def get_columns_state():
    """返回 (columns, disk_folders)；懒清理磁盘上已不存在的幽灵文章"""
    columns = _read_columns_file()
    if columns is None:
        if os.path.exists(COLUMNS_FILE):
            shutil.copy2(COLUMNS_FILE, COLUMNS_FILE + ".bak")
        columns = []
        _write_columns_file(columns)
        return columns, set(scan_blog_folders())

    disk = set(scan_blog_folders())
    changed = False
    for col in columns:
        cleaned = [f for f in col.get("posts", []) if f in disk]
        if len(cleaned) != len(col.get("posts", [])):
            col["posts"] = cleaned
            changed = True
    if changed:
        _write_columns_file(columns)

    return columns, disk


def _find_column(columns, column_id):
    return next((c for c in columns if c["id"] == column_id), None)


blog_drafts = BlogDrafts(BLOG_DIR, os.path.join(BASE_DIR, ".blog-drafts"), get_columns_state, _write_columns_file)
app.include_router(blog_drafts.router())


def safe_name(name):
    """校验文件/文件夹名：非空、不含路径分隔符与非法字符"""
    if not isinstance(name, str):
        return None
    name = (name or "").strip()
    if not name or name == "." or name.startswith(TEMP_PREFIX) or re.search(r'[\\/:*?"<>|\x00]|\.\.', name):
        return None
    return name


def _post_payload(folder, metadata):
    """读取文章文件夹信息：md_url + 摘要"""
    folder_path = os.path.join(BLOG_DIR, folder)
    md_files = sorted(
        entry.name for entry in os.scandir(folder_path)
        if entry.name.endswith(".md") and entry.is_file(follow_symlinks=False)
    )
    if not md_files:
        return None

    md = md_files[0]
    md_path = os.path.join(folder_path, md)
    md_mtime = os.path.getmtime(md_path)

    # 摘要：正文第一个非标题/非代码/非图片的段落
    description = metadata.get("summary", "")
    try:
        if not description:
            with open(md_path, "r", encoding="utf-8-sig", errors="ignore") as f:
                description = summarize(f.read())
    except OSError:
        pass

    return {
        "folder": folder,
        "title": metadata.get("title", folder),
        "md_url": f"/Blogs/{folder}/{md}",
        "description": description,
        "date": datetime.fromtimestamp(md_mtime).strftime("%Y-%m-%d"),
        "_mtime": md_mtime,
    }


def _strip_mtime(payload):
    if isinstance(payload, dict):
        payload.pop("_mtime", None)
    return payload


# ==================== 专栏管理接口 ====================

@app.get("/api/Columns")
@blog_drafts.serialized
def list_columns():
    """返回全部专栏 + 所有文章（一次请求，前台博客列表直接用）"""
    columns, disk = get_columns_state()
    metadata = blog_drafts.published_details()
    posts_by_folder = {folder: _post_payload(folder, metadata.get(folder, {})) for folder in disk}

    column_list = []
    column_of = {}
    for col in columns:
        posts = [posts_by_folder.get(f) for f in col["posts"]]
        posts = [p for p in posts if p]
        posts.sort(key=lambda p: p["_mtime"], reverse=True)
        for p in posts:
            column_of[p["folder"]] = (col["id"], col["name"])
        column_list.append({
            "id": col["id"],
            "name": col["name"],
            "posts": posts,
        })

    # 全部文章（mtime 倒序）+ 归属信息
    all_posts = []
    for f, post in posts_by_folder.items():
        p = post.copy() if post else None
        if not p:
            continue
        column_id, column_name = column_of.get(f, (None, None))
        p["column_id"] = column_id
        p["column"] = column_name
        all_posts.append(p)
    all_posts.sort(key=lambda p: p["_mtime"], reverse=True)

    # 统一去掉内部排序字段
    for col in column_list:
        col["posts"] = [_strip_mtime(p) for p in col["posts"]]
    all_posts = [_strip_mtime(p) for p in all_posts]

    return {
        "columns": column_list,
        "posts": all_posts,
    }


@app.post("/api/Columns")
@blog_drafts.serialized
def create_column(data: dict, user: str = Depends(verify_token)):
    name = (data.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "专栏名称不能为空")

    columns, _ = get_columns_state()
    if any(c["name"] == name for c in columns):
        raise HTTPException(400, "专栏名称已存在")

    col = {
        "id": uuid.uuid4().hex[:8],
        "name": name,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "posts": [],
    }
    columns.append(col)
    _write_columns_file(columns)

    return {"msg": "创建成功", "id": col["id"], "name": col["name"]}


@app.patch("/api/Columns/{column_id}")
@blog_drafts.serialized
def update_column(column_id: str, data: dict, user: str = Depends(verify_token)):
    columns, _ = get_columns_state()
    col = _find_column(columns, column_id)
    if not col:
        raise HTTPException(404, "专栏不存在")

    name = (data.get("name") or "").strip()
    if not name:
        raise HTTPException(400, "专栏名称不能为空")
    if any(c["name"] == name and c["id"] != column_id for c in columns):
        raise HTTPException(400, "专栏名称已存在")

    col["name"] = name
    _write_columns_file(columns)
    return {"msg": "更新成功"}


@app.delete("/api/Columns/{column_id}")
@blog_drafts.serialized
def delete_column(column_id: str, user: str = Depends(verify_token)):
    columns, _ = get_columns_state()
    col = _find_column(columns, column_id)
    if not col:
        raise HTTPException(404, "专栏不存在")

    # 删除专栏后文章仍在"全部"列表中，不丢失
    columns.remove(col)
    _write_columns_file(columns)
    return {"msg": "删除成功"}


@app.post("/api/Columns/{column_id}/posts")
@blog_drafts.serialized
def assign_posts_to_column(column_id: str, data: dict, user: str = Depends(verify_token)):
    """把文章归入专栏（一篇文章只属于一个专栏，自动从其他专栏移除）"""
    folders = data.get("folders") or []
    if not folders:
        raise HTTPException(400, "未选择文章")

    columns, disk = get_columns_state()
    col = _find_column(columns, column_id)
    if not col:
        raise HTTPException(404, "专栏不存在")

    changed = False
    for folder in folders:
        if folder not in disk:
            continue
        for c in columns:
            if folder in c["posts"]:
                c["posts"].remove(folder)
                changed = True
        col["posts"].append(folder)
        changed = True

    if changed:
        _write_columns_file(columns)
    return {"msg": "归入成功"}


@app.delete("/api/Columns/{column_id}/posts")
@blog_drafts.serialized
def remove_posts_from_column(column_id: str, data: dict, user: str = Depends(verify_token)):
    """把文章移出专栏（文章保留在"全部"列表）"""
    folders = data.get("folders") or []
    if not folders:
        raise HTTPException(400, "未选择文章")

    columns, _ = get_columns_state()
    col = _find_column(columns, column_id)
    if not col:
        raise HTTPException(404, "专栏不存在")

    changed = False
    for folder in folders:
        if folder in col["posts"]:
            col["posts"].remove(folder)
            changed = True

    if changed:
        _write_columns_file(columns)
    return {"msg": "移出成功"}


# ==================== 博客在线编辑接口 ====================

@app.post("/api/Blogs")
@blog_drafts.serialized
def create_blog(data: dict, user: str = Depends(verify_token)):
    """新建文章：创建文件夹 + index.md 模板"""
    title = safe_name(data.get("title"))
    if not title:
        raise HTTPException(400, "标题为空或包含非法字符（不允许 \\/:*?\"<>| ..）")

    folder_path = os.path.join(BLOG_DIR, title)
    if os.path.lexists(folder_path) or blog_drafts.has_draft(title):
        raise HTTPException(400, "同名文章已存在")

    os.makedirs(folder_path, exist_ok=True)
    try:
        with open(os.path.join(folder_path, "index.md"), "w", encoding="utf-8") as f:
            f.write(f"# {title}\n\n")
    except OSError:
        shutil.rmtree(folder_path, ignore_errors=True)
        raise HTTPException(500, "文章创建失败")

    return {
        "msg": "创建成功",
        "folder": title,
        "md_url": f"/Blogs/{title}/index.md",
    }


@app.get("/api/Blogs/{folder}")
def read_blog(folder: str, user: str = Depends(verify_token)):
    """读取文章 Markdown 原文（供编辑器使用）"""
    folder = safe_name(folder)
    if not folder:
        raise HTTPException(400, "非法路径")
    folder_path = os.path.join(BLOG_DIR, folder)
    if not os.path.isdir(folder_path) or os.path.islink(folder_path):
        raise HTTPException(404, "文章不存在")

    md_files = sorted(f for f in os.listdir(folder_path) if f.endswith(".md"))
    if not md_files:
        raise HTTPException(404, "文章不存在")

    md = md_files[0]
    try:
        with open(os.path.join(folder_path, md), "r", encoding="utf-8", errors="ignore") as f:
            content = f.read()
    except OSError:
        raise HTTPException(500, "读取失败")

    return {
        "folder": folder,
        "md_url": f"/Blogs/{folder}/{md}",
        "content": content,
    }


@app.put("/api/Blogs/{folder}")
@blog_drafts.serialized
def save_blog(folder: str, data: dict, user: str = Depends(verify_token)):
    """保存文章内容（写入该文件夹现有 md；不存在则创建 index.md）"""
    folder = safe_name(folder)
    if not folder:
        raise HTTPException(400, "非法路径")

    folder_path = os.path.join(BLOG_DIR, folder)
    if not os.path.isdir(folder_path) or os.path.islink(folder_path):
        raise HTTPException(404, "文章不存在")

    content = data.get("content")
    if not isinstance(content, str):
        raise HTTPException(400, "内容不能为空")

    md_files = sorted(f for f in os.listdir(folder_path) if f.endswith(".md"))
    md = md_files[0] if md_files else "index.md"

    try:
        write_atomic(os.path.join(folder_path, md), content.encode("utf-8"), public=True)
    except OSError:
        raise HTTPException(500, "保存失败")

    return {
        "msg": "保存成功",
        "md_url": f"/Blogs/{folder}/{md}",
    }


@app.delete("/api/Blogs/{folder}")
def delete_blog(folder: str, user: str = Depends(verify_token)):
    """删除文章文件夹，并同步从所有专栏移除"""
    folder = safe_name(folder)
    if not folder:
        raise HTTPException(400, "非法路径")

    folder_path = os.path.join(BLOG_DIR, folder)
    if not os.path.isdir(folder_path):
        raise HTTPException(404, "文章不存在")

    return blog_drafts.delete(folder)


@app.post("/api/Blogs/{folder}/images")
@blog_drafts.serialized
def upload_blog_image(
    folder: str,
    file: UploadFile = File(...),
    user: str = Depends(verify_token)
):
    """上传文章配图：转 WebP（最长边 1200），存入文章文件夹，返回相对 Markdown 链接"""
    folder = safe_name(folder)
    if not folder:
        raise HTTPException(400, "非法路径")

    folder_path = os.path.join(BLOG_DIR, folder)
    if not os.path.isdir(folder_path) or os.path.islink(folder_path):
        raise HTTPException(404, "文章不存在")

    if not file.content_type.startswith("image/"):
        raise HTTPException(400, "只能上传图片文件")

    base = os.path.splitext(os.path.basename(file.filename))[0]
    base = safe_name(base) or "image"

    # 临时保存原图
    temp_path = os.path.join(folder_path, "temp_image")
    with open(temp_path, "wb") as buffer:
        shutil.copyfileobj(file.file, buffer)

    try:
        with Image.open(temp_path) as img:
            img = ImageOps.exif_transpose(img)
            img = img.convert("RGB")

            w, h = img.size
            long_edge = max(w, h)
            if long_edge > 1200:
                scale = 1200 / long_edge
                img = img.resize(
                    (int(w * scale), int(h * scale)),
                    Image.LANCZOS
                )

            # 文件名冲突则追加序号
            out_name = f"{base}.webp"
            i = 1
            while os.path.exists(os.path.join(folder_path, out_name)):
                i += 1
                out_name = f"{base}-{i}.webp"

            img.save(
                os.path.join(folder_path, out_name),
                "WEBP",
                quality=80,
                method=6
            )
    except Exception:
        raise HTTPException(500, "图片处理失败")
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)

    return {
        "msg": "上传成功",
        "file": out_name,
        # 相对链接：随文章文件夹移动不受影响，BlogPost 会自动拼接 basePath
        # 文件名可能含空格，用 <> 包裹目的地保证 Markdown 链接解析正确
        "md_link": f"![{base}](<{out_name}>)",
    }
