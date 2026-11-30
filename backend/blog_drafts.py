import json
import os
import re
import shutil
import sqlite3
import tempfile
import uuid
from contextlib import ExitStack, closing, contextmanager
from datetime import datetime, timezone
from functools import wraps
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from stat import S_IMODE
from typing import Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel

from auth import verify_token


TEMP_PREFIX = ".portfolio-"
IMAGE_NAME = re.compile(r"draft-[0-9a-f]{32}\.webp")


def write_atomic(path, data, public=False):
    path = Path(path)
    fd, temporary = tempfile.mkstemp(prefix=TEMP_PREFIX, dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
        if public:
            mode = S_IMODE(path.stat().st_mode) if path.exists() else 0o644
            os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def timestamp(seconds=None):
    value = datetime.now(timezone.utc) if seconds is None else datetime.fromtimestamp(seconds, timezone.utc)
    return value.isoformat()


def summarize(markdown):
    for line in markdown.splitlines():
        text = line.strip()
        if text and not text.startswith(("#", "```", "!", ">", "---", "|")):
            return text[:80]
    return ""


class BlogStaticFiles(StaticFiles):
    async def get_response(self, path, scope):
        if any(part.startswith(TEMP_PREFIX) for part in Path(path).parts):
            raise HTTPException(404)
        if not path.lower().endswith(".md"):
            return await super().get_response(path, scope)

        scope = dict(scope, headers=[
            (key, value) for key, value in scope["headers"]
            if key not in (b"if-none-match", b"if-modified-since")
        ])
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-store"
        return response


class NewPost(BaseModel):
    title: str


class PublishPost(BaseModel):
    version: str


class DraftFields(BaseModel):
    title: str
    summary: str
    column_id: Optional[str] = None
    content: str


class SavePost(DraftFields, PublishPost):
    pass


class DiscardPost(PublishPost):
    draft: Optional[DraftFields] = None


class BlogDrafts:
    def __init__(self, blogs, private, get_columns, write_columns):
        self.blogs = Path(blogs).resolve()
        self.private = Path(private)
        self.database = self.private / "posts.sqlite3"
        self.get_columns = get_columns
        self.write_columns = write_columns

    @contextmanager
    def transaction(self):
        self.private.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.database, timeout=15)) as connection:
            connection.execute("CREATE TABLE IF NOT EXISTS posts (folder TEXT PRIMARY KEY, record TEXT NOT NULL)")
            connection.execute("BEGIN IMMEDIATE")
            with ExitStack() as undo:
                yield connection, undo
                connection.commit()
                undo.pop_all()

    def serialized(self, handler):
        @wraps(handler)
        def locked(*args, **kwargs):
            with self.transaction():
                return handler(*args, **kwargs)
        return locked

    def records(self, connection):
        return {folder: json.loads(record) for folder, record in connection.execute("SELECT * FROM posts")}

    def published_details(self):
        if not self.database.is_file():
            return {}
        with closing(sqlite3.connect(self.database, timeout=15)) as connection:
            if connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'posts'").fetchone() is None:
                return {}
            return {folder: record["published"] for folder, record in self.records(connection).items() if record["published"]}

    def _write_record(self, connection, folder, record):
        connection.execute("INSERT OR REPLACE INTO posts VALUES (?, ?)", (folder, json.dumps(record, ensure_ascii=False)))

    def _post_folder(self, folder):
        if (
            not folder or folder in (".", "..") or folder.startswith(TEMP_PREFIX)
            or re.search(r"[\\/:\x00]", folder) or Path(folder).name != folder
        ):
            raise HTTPException(400, "文章路径无效")
        path = self.blogs / folder
        if path.is_symlink() or path.resolve().parent != self.blogs:
            raise HTTPException(400, "文章路径无效")
        return path

    def _new_folder(self, title):
        folder = re.sub(r'[\\/:*?"<>|#%\x00-\x1f]+', "-", title).strip(" .")
        folder = folder.encode("utf-8")[:160].decode("utf-8", errors="ignore").rstrip(" .")
        if not folder or folder.startswith(TEMP_PREFIX) or re.fullmatch(
            r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", folder, re.IGNORECASE
        ):
            return f"post-{uuid.uuid4().hex[:12]}"
        return folder

    def _live_file(self, folder):
        directory = self._post_folder(folder)
        if not directory.is_dir():
            return None
        return next((path for path in sorted(directory.glob("*.md")) if path.is_file() and not path.is_symlink()), None)

    def _assets(self, record):
        return self.private / "images" / record["asset_key"]

    def _load(self, folder, record, columns, include_content=True):
        live = self._live_file(folder)
        column = next((c["id"] for c in columns if folder in c.get("posts", [])), None)
        if record is None:
            if live is None:
                raise HTTPException(404, "文章不存在")
            record = {
                "title": folder, "summary": "", "content": "", "column_id": column,
                "asset_key": uuid.uuid4().hex, "version": "legacy", "updated_at": None,
                "published": {"version": "legacy", "title": folder, "summary": ""},
            }

        live_stat = live.stat() if live is not None else None
        published = record["published"] if live is not None else None
        if published and published["version"] == record["version"]:
            if include_content:
                record["content"] = live.read_text(encoding="utf-8-sig", errors="replace")
            record["column_id"] = column
            record["updated_at"] = timestamp(live_stat.st_mtime)

        if record["column_id"] and not any(c["id"] == record["column_id"] for c in columns):
            record["column_id"] = None

        last_write = f"{live_stat.st_mtime_ns}:{live_stat.st_size}" if live_stat is not None else ""
        effective_version = sha256(json.dumps([record["version"], last_write, column]).encode()).hexdigest()
        return record, live, published, effective_version

    def _response(self, folder, state, detailed=False):
        record, live, published, version = state
        status = "draft"
        if published:
            status = "published" if published["version"] == record["version"] else "modified"
        result = {
            "folder": folder, "title": record["title"], "summary": record["summary"],
            "column_id": record["column_id"], "status": status, "updated_at": record["updated_at"],
            "md_url": f"/Blogs/{folder}/{live.name}" if published else None,
            "published_at": timestamp(live.stat().st_mtime) if published else None,
        }
        if detailed:
            assets = self._assets(record)
            public = self._post_folder(folder)
            result.update({
                "content": record["content"], "version": version,
                "asset_base": f"/Blogs/{quote(folder, safe='')}/",
                "images": [self._image_response(folder, path.name) for path in sorted(assets.glob("*.webp"))
                           if IMAGE_NAME.fullmatch(path.name) and not (public / path.name).is_file()],
            })
        return result

    def _image_response(self, folder, filename):
        return {"src": filename, "url": f"/api/admin/posts/{quote(folder, safe='')}/images/{filename}"}

    def _record(self, connection, folder):
        result = connection.execute("SELECT record FROM posts WHERE folder = ?", (folder,)).fetchone()
        return json.loads(result[0]) if result else None

    def _check_version(self, provided, expected):
        if provided != expected:
            raise HTTPException(409, "文章已在其他页面修改，请保留本地内容并重新加载")

    def _set_column(self, columns, folder, target, undo):
        updated = [dict(col, posts=[post for post in col["posts"] if post != folder]) for col in columns]
        if target:
            next(col for col in updated if col["id"] == target)["posts"].append(folder)
        if updated != columns:
            self.write_columns(updated)
            undo.callback(self.write_columns, columns)
        return updated

    def _publish_assets(self, record, destination, undo):
        for image in self._assets(record).glob("*.webp"):
            name = image.name
            if not IMAGE_NAME.fullmatch(name) or not re.search(
                r"(?:\]\(\s*<?|^[ \t]{0,3}\[[^\]\n]+\]:[ \t]*<?)(?:\./)?"
                + re.escape(name) + r"(?=[>\s)])", record["content"], re.MULTILINE
            ):
                continue
            target = destination / name
            if not target.exists():
                write_atomic(target, image.read_bytes(), public=True)
                undo.callback(target.unlink, missing_ok=True)

    def delete(self, folder):
        trashed = None
        with self.transaction() as (connection, undo):
            columns, _ = self.get_columns()
            record = self._record(connection, folder)
            directory = self._post_folder(folder)
            if record is None and not directory.is_dir():
                raise HTTPException(404, "文章不存在")
            if directory.is_dir():
                trashed = self.blogs / f"{TEMP_PREFIX}{uuid.uuid4().hex}"
                directory.rename(trashed)
                undo.callback(trashed.rename, directory)
            self._set_column(columns, folder, None, undo)
            connection.execute("DELETE FROM posts WHERE folder = ?", (folder,))
        if trashed is not None:
            shutil.rmtree(trashed, ignore_errors=True)
        if record:
            shutil.rmtree(self._assets(record), ignore_errors=True)
        return {"msg": "删除成功"}

    def has_draft(self, folder):
        key = folder.rstrip(" .").casefold()
        with closing(sqlite3.connect(self.database, timeout=15)) as connection:
            return any(existing.rstrip(" .").casefold() == key for (existing,) in connection.execute("SELECT folder FROM posts"))

    def router(self):
        router = APIRouter(prefix="/api/admin/posts", dependencies=[Depends(verify_token)])

        @router.get("")
        def list_posts(response: Response):
            response.headers["Cache-Control"] = "private, no-store"
            with self.transaction() as (connection, _):
                columns, disk = self.get_columns()
                records = self.records(connection)
                posts = [self._response(folder, self._load(folder, records.get(folder), columns, include_content=False))
                         for folder in disk | records.keys()]
            posts.sort(key=lambda item: item["updated_at"] or "", reverse=True)
            return {"posts": posts, "columns": [{"id": c["id"], "name": c["name"]} for c in columns]}

        @router.post("", status_code=201)
        def create_post(data: NewPost):
            title = data.title.strip()
            if not title:
                raise HTTPException(400, "文章标题不能为空")
            folder = self._new_folder(title)
            with self.transaction() as (connection, _):
                records = self.records(connection)
                if (
                    any(path.name.casefold() == folder.casefold() for path in self.blogs.iterdir())
                    or any(key.casefold() == folder.casefold() or item["title"].casefold() == title.casefold() for key, item in records.items())
                ):
                    raise HTTPException(409, "同名文章已存在")
                record = dict(title=title, summary="", column_id=None, content=f"# {title}\n\n", version=uuid.uuid4().hex,
                              asset_key=uuid.uuid4().hex, updated_at=timestamp(), published=None)
                self._write_record(connection, folder, record)
                return self._response(folder, self._load(folder, record, []), detailed=True)

        @router.get("/{folder}")
        def get_post(folder: str, response: Response):
            response.headers["Cache-Control"] = "private, no-store"
            with self.transaction() as (connection, _):
                columns, _ = self.get_columns()
                return self._response(folder, self._load(folder, self._record(connection, folder), columns), detailed=True)

        @router.put("/{folder}")
        def save_post(folder: str, data: SavePost):
            title = data.title.strip()
            if not title:
                raise HTTPException(400, "文章标题不能为空")
            with self.transaction() as (connection, _):
                columns, _ = self.get_columns()
                state = self._load(folder, self._record(connection, folder), columns)
                record, _, _, version = state
                self._check_version(data.version, version)
                if data.column_id and not any(c["id"] == data.column_id for c in columns):
                    raise HTTPException(400, "所选专栏不存在")
                changes = dict(title=title, summary=data.summary.strip(), column_id=data.column_id, content=data.content)
                if any(record[key] != value for key, value in changes.items()):
                    record.update(changes, version=uuid.uuid4().hex, updated_at=timestamp())
                    self._write_record(connection, folder, record)
                return self._response(folder, self._load(folder, record, columns), detailed=True)

        @router.post("/{folder}/publish")
        def publish_post(folder: str, data: PublishPost):
            with self.transaction() as (connection, undo):
                columns, _ = self.get_columns()
                state = self._load(folder, self._record(connection, folder), columns)
                record, live, published, version = state
                if published and published["version"] == record["version"]:
                    if data.version != published.get("request_version"):
                        self._check_version(data.version, version)
                    return self._response(folder, state, detailed=True)
                self._check_version(data.version, version)

                directory = self._post_folder(folder)
                if directory.exists() and live is None:
                    raise HTTPException(409, "已有同名目录，请先检查公开文章目录")
                if live is None:
                    staged = Path(tempfile.mkdtemp(prefix=TEMP_PREFIX, dir=self.blogs))
                    undo.callback(shutil.rmtree, staged, ignore_errors=True)
                    self._publish_assets(record, staged, undo)
                    write_atomic(staged / "index.md", record["content"].encode("utf-8"), public=True)
                    staged.chmod(0o755)
                    staged.rename(directory)
                    undo.callback(directory.rename, staged)
                else:
                    original = live.read_bytes()
                    self._publish_assets(record, directory, undo)
                    write_atomic(live, record["content"].encode("utf-8"), public=True)
                    undo.callback(write_atomic, live, original, public=True)

                columns = self._set_column(columns, folder, record["column_id"], undo)
                record["published"] = {key: record[key] for key in ("version", "title", "summary")}
                record["published"]["request_version"] = data.version
                self._write_record(connection, folder, record)
                return self._response(folder, self._load(folder, record, columns), detailed=True)

        @router.post("/{folder}/discard")
        def discard_post(folder: str, data: DiscardPost):
            with self.transaction() as (connection, _):
                columns, _ = self.get_columns()
                state = self._load(folder, self._record(connection, folder), columns)
                record, live, published, version = state
                last_discard = record.get("discard", {})
                if last_discard.get("from") == data.version and last_discard.get("to") == version:
                    return self._response(folder, state, detailed=True)
                self._check_version(data.version, version)

                if published:
                    if published["version"] == record["version"]:
                        return self._response(folder, state, detailed=True)
                    live_column = next((column["id"] for column in columns if folder in column["posts"]), None)
                    restored = {
                        "title": published["title"], "summary": published["summary"], "column_id": live_column,
                        "content": live.read_text(encoding="utf-8-sig", errors="replace"),
                    }
                else:
                    if data.draft is None:
                        raise HTTPException(400, "缺少打开文章时的草稿内容")
                    restored = data.draft.model_dump()
                    restored["title"] = restored["title"].strip()
                    restored["summary"] = restored["summary"].strip()
                    if not restored["title"]:
                        raise HTTPException(400, "文章标题不能为空")
                    if not any(c["id"] == restored["column_id"] for c in columns):
                        restored["column_id"] = None

                if published or any(record[key] != value for key, value in restored.items()):
                    record.update(restored, version=uuid.uuid4().hex, updated_at=timestamp())
                    if published:
                        record["published"] = {**published, "version": record["version"]}
                    state = self._load(folder, record, columns)
                    record["discard"] = {"from": version, "to": state[3]}
                    self._write_record(connection, folder, record)
                return self._response(folder, state, detailed=True)

        router.delete("/{folder}")(self.delete)

        @router.post("/{folder}/images", status_code=201)
        def upload_image(folder: str, file: UploadFile = File(...)):
            try:
                with Image.open(file.file) as image:
                    image = ImageOps.exif_transpose(image).convert("RGB")
                    image.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
                    data = BytesIO()
                    image.save(data, "WEBP", quality=80, method=6)
            except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
                raise HTTPException(400, "无法读取该图片")

            with self.transaction() as (connection, undo):
                columns, _ = self.get_columns()
                record, _, _, _ = self._load(folder, self._record(connection, folder), columns)
                assets = self._assets(record)
                assets.mkdir(parents=True, exist_ok=True)
                name = f"draft-{uuid.uuid4().hex}.webp"
                path = assets / name
                write_atomic(path, data.getvalue())
                undo.callback(path.unlink, missing_ok=True)
                self._write_record(connection, folder, record)
                return self._image_response(folder, name)

        @router.get("/{folder}/images/{filename}")
        def get_image(folder: str, filename: str):
            if not IMAGE_NAME.fullmatch(filename):
                raise HTTPException(404, "图片不存在")
            with self.transaction() as (connection, _):
                record = self._record(connection, folder)
                path = self._assets(record) / filename if record else None
                if path is None or not path.is_file():
                    raise HTTPException(404, "图片不存在")
                return Response(path.read_bytes(), media_type="image/webp", headers={"Cache-Control": "private, no-store"})

        return router
