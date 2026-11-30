import json
import re
import shutil
import sqlite3
import uuid
from contextlib import closing, contextmanager
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Response, UploadFile
from PIL import Image, UnidentifiedImageError

from auth import verify_token
from photo_variants import VARIANT_FILES, read_photo_variants, write_photo_variants


UNCATEGORIZED_ID = "__uncategorized__"
NO_CACHE = "no-store"
PRIVATE_NO_CACHE = "private, no-store"
PUBLIC_REVALIDATE = "private, no-cache"


def public_etag(stat):
    fingerprint = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
    return f'W/"{sha256(str(fingerprint).encode("ascii")).hexdigest()}"'


def etag_matches(condition, etag):
    if not condition:
        return False
    return condition.strip() == "*" or etag[2:] in re.findall(r'(?:W/)?("[^"]*")', condition)


class PhotoAlbums:
    def __init__(self, media, private, blogs=None):
        self.public = Path(media).resolve()
        self.private_root = Path(private).resolve()
        static_roots = [self.public] if blogs is None else [self.public, Path(blogs).resolve()]
        if any(root == self.private_root or root in self.private_root.parents for root in static_roots):
            raise ValueError("Private photos must be outside the static directories")
        self.private = self.private_root / "photos"
        self.metadata = self.private_root / "albums.json"
        self.legacy_metadata = self.public / "albums.json"
        self.pending = self.private_root / "pending-move.json"

    @contextmanager
    def locked(self):
        if self.private_root.resolve() != self.private_root or self.private.resolve() != self.private:
            raise HTTPException(503, "私密照片存储目录无效")
        self.private_root.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.private.mkdir(exist_ok=True, mode=0o700)
        # Use the filesystem database lock to serialize readers and writers across workers.
        with closing(sqlite3.connect(self.private_root / "albums.lock.sqlite3", timeout=15)) as lock:
            lock.execute("BEGIN IMMEDIATE")
            self.recover_move()
            yield

    @staticmethod
    def directory(root, folder):
        if (
            not folder or folder in {".", ".."} or folder.startswith((".upload-", ".album-"))
            or any(char in folder for char in ("/", "\\", ":", "\0"))
        ):
            raise HTTPException(400, "照片文件名不合法")
        directory = root / folder
        if directory.is_symlink() or directory.resolve().parent != root:
            raise HTTPException(400, "照片目录不合法")
        return directory

    @staticmethod
    def safe_file(directory, filename):
        path = directory / filename
        if path.is_symlink() or path.resolve().parent != directory.resolve() or not path.is_file():
            return None
        return path

    def scan(self, root):
        folders = {}
        for entry in root.iterdir():
            if entry.is_dir() and not entry.is_symlink() and entry.resolve().parent == root and not entry.name.startswith((".upload-", ".album-")):
                thumb = self.safe_file(entry, "800.webp")
                if thumb is not None:
                    folders[entry.name] = thumb.stat().st_mtime_ns
        return folders

    def read(self):
        migrating = not self.metadata.exists()
        source = self.legacy_metadata if migrating else self.metadata
        try:
            if source.exists():
                with source.open(encoding="utf-8-sig") as file:
                    albums = json.load(file)["albums"]
            else:
                albums = []
            if not isinstance(albums, list):
                raise ValueError("invalid album data")
            for album in albums:
                if not isinstance(album, dict) or not isinstance(album.get("id"), str) or not isinstance(album.get("name"), str):
                    raise ValueError("invalid album")
                if not isinstance(album.get("photos"), list) or not all(isinstance(folder, str) for folder in album["photos"]):
                    raise ValueError("invalid album photos")
                album.setdefault("private", False)
                if type(album["private"]) is not bool:
                    raise ValueError("invalid album privacy")
        except (OSError, KeyError, TypeError, ValueError) as error:
            raise HTTPException(503, "暂时无法读取相册资料") from error

        if migrating:
            if any(self.private.iterdir()):
                # A missing authority must not turn a formerly private album public again.
                raise HTTPException(503, "相册资料缺失，请从备份恢复")
            hidden = {folder for album in albums if album["private"] for folder in album["photos"]}
            jobs = [(self.directory(self.public, folder), self.directory(self.private, folder)) for folder in hidden]
            self.relocate_and_save(albums, jobs)
        return albums

    def write_json(self, path, data):
        temp = self.private_root / f".albums-{uuid.uuid4().hex}.tmp"
        try:
            with temp.open("x", encoding="utf-8") as file:
                json.dump(data, file, ensure_ascii=False, indent=2)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)

    def write(self, albums):
        self.write_json(self.metadata, {"albums": albums})

    @staticmethod
    def claimed_private(albums):
        return {folder.casefold() for album in albums if album["private"] for folder in album["photos"]}

    def recover_move(self):
        if not self.pending.exists():
            return
        try:
            with self.pending.open(encoding="utf-8") as file:
                pending = json.load(file)
            for folder, was_private in reversed(pending["folders"]):
                public, private = self.paths(folder)
                source, destination = (private, public) if was_private else (public, private)
                if destination.exists():
                    if source.exists():
                        raise OSError("photo directory conflict")
                    destination.rename(source)
            self.write(pending["albums"])
            self.pending.unlink()
        except (OSError, HTTPException, ValueError, KeyError, TypeError) as error:
            raise HTTPException(503, "照片目录恢复失败，请检查相册存储") from error

    def relocate_and_save(self, albums, jobs, previous=None):
        # Commit an explicit publication before moving any private directory into the web root.
        publishing = bool(jobs and jobs[0][0].parent == self.private and jobs[0][1].parent == self.public)
        if any(source.exists() and destination.exists() for source, destination in jobs):
            raise HTTPException(409, "照片在两个存储位置均存在")
        # Only visibility changes span known public/private roots. Keep a private journal so
        # a restart can reconstruct the previous state before granting anonymous access.
        journal = previous is not None and bool(jobs)
        completed = []
        try:
            if journal:
                self.write_json(self.pending, {"albums": previous, "folders": [
                    [source.name, source.parent == self.private] for source, destination in jobs if source.exists()
                ]})
            if publishing:
                self.write(albums)
            for source, destination in jobs:
                if not source.exists():
                    continue
                if destination.exists():
                    raise HTTPException(409, "照片在两个存储位置均存在")
                source.rename(destination)
                completed.append((source, destination))
            if not publishing:
                self.write(albums)
            if journal:
                self.pending.unlink()
        except (OSError, HTTPException) as error:
            if journal and self.pending.exists():
                self.recover_move()
                if isinstance(error, HTTPException):
                    raise
                raise HTTPException(500, "相册保存失败，请检查照片目录权限") from error
            rollback_failed = False
            for source, destination in reversed(completed):
                try:
                    destination.rename(source)
                except OSError:
                    rollback_failed = True
            if rollback_failed:
                raise HTTPException(503, "照片目录恢复失败，请检查相册存储") from error
            if isinstance(error, HTTPException):
                raise
            raise HTTPException(500, "相册保存失败，请检查照片目录权限") from error

    def paths(self, folder):
        return self.directory(self.public, folder), self.directory(self.private, folder)

    def photos(self, albums):
        private = self.scan(self.private)
        hidden = self.claimed_private(albums) | {folder.casefold() for folder in private}
        public = {folder: modified for folder, modified in self.scan(self.public).items() if folder.casefold() not in hidden}
        return public, private

    def photo_payload(self, folder, private, dimensions):
        base = "/api/private-media" if private else "/Media"
        path = f"{base}/{quote(folder, safe='')}"
        variants = {str(size): {"url": f"{path}/{size}.webp", **pixels} for size, pixels in dimensions.items()}
        largest = max(dimensions, default=800)
        thumb = 800 if 800 in dimensions else min(dimensions, default=800)
        pixels = dimensions.get(largest, {"width": None, "height": None})
        return {"folder": folder, "thumb": f"{path}/{thumb}.webp", "full": f"{path}/{largest}.webp",
                "private": private, **pixels, "variants": variants}

    def albums_payload(self, albums, public, private, audience):
        entries = []
        if audience != "private":
            entries.extend((folder, False, modified) for folder, modified in public.items())
        if audience != "public":
            entries.extend((folder, True, modified) for folder, modified in private.items())
        entries.sort(key=lambda entry: entry[2], reverse=True)
        photos_by_folder = {}

        def get_photo(folder, hidden):
            key = (folder, hidden)
            if key not in photos_by_folder:
                root = self.private if hidden else self.public
                photos_by_folder[key] = self.photo_payload(folder, hidden, read_photo_variants(root / folder))
            return photos_by_folder[key]

        result = []
        used = set()
        for album in albums:
            hidden = album["private"]
            if (audience == "public" and hidden) or (audience == "private" and not hidden):
                continue
            available = private if hidden else public
            folders = sorted(available.keys() & set(album["photos"]), key=available.get, reverse=True)
            photos = [get_photo(folder, hidden) for folder in folders]
            cover = next((photo for photo in photos if photo["folder"] == album.get("cover")), photos[0] if photos else None)
            result.append({"id": album["id"], "name": album["name"], "cover": cover, "photos": photos, "private": hidden})
            used.update(folders)

        unassigned = [get_photo(folder, hidden) for folder, hidden, _ in entries if not hidden and folder not in used]
        uncategorized = {"id": UNCATEGORIZED_ID, "name": "未分类", "photos": unassigned,
                         "cover": unassigned[0] if unassigned else None, "private": False}
        all_photos = [get_photo(folder, hidden) for folder, hidden, _ in entries if audience != "private" or folder in used]
        return {"albums": result, "uncategorized": uncategorized, "all_photos": all_photos}

    @staticmethod
    def find(albums, album_id):
        album = next((album for album in albums if album["id"] == album_id), None)
        if album is None:
            raise HTTPException(404, "专辑不存在")
        return album

    @staticmethod
    def privacy(data, default):
        private = data.get("private", default)
        if type(private) is not bool:
            raise HTTPException(400, "私密设置必须为布尔值")
        return private

    @staticmethod
    def check_privacy(expected, actual):
        if expected is not None and expected != actual:
            raise HTTPException(409, "目标相册的可见范围已改变，请重新选择")

    @staticmethod
    def name(data, albums, existing=None):
        name = data.get("name")
        if not isinstance(name, str) or not name.strip():
            raise HTTPException(400, "专辑名称不能为空")
        name = name.strip()
        if any(album["name"] == name and album["id"] != existing for album in albums):
            raise HTTPException(400, "专辑名称已存在")
        return name

    @staticmethod
    def submitted_folders(data):
        folders = data.get("folders")
        if not isinstance(folders, list) or not folders or not all(isinstance(folder, str) for folder in folders):
            raise HTTPException(400, "未选择照片")
        return list(dict.fromkeys(folders))

    def list(self, audience):
        with self.locked():
            albums = self.read()
            return self.albums_payload(albums, *self.photos(albums), audience)

    def image(self, folder, size, private, if_none_match=None, head=False):
        cache_control = PRIVATE_NO_CACHE if private else NO_CACHE
        if size not in VARIANT_FILES:
            raise HTTPException(404, "照片不存在", headers={"Cache-Control": cache_control})
        with self.locked():
            if not private:
                albums = self.read()
                if folder.casefold() in self.claimed_private(albums) or self.directory(self.private, folder).exists():
                    raise HTTPException(404, "照片不存在", headers={"Cache-Control": cache_control})
            directory = self.directory(self.private if private else self.public, folder)
            image = self.safe_file(directory, size)
            if image is None:
                raise HTTPException(404, "照片不存在", headers={"Cache-Control": cache_control})
            headers = {"Cache-Control": cache_control}
            if not private:
                stat = image.stat()
                etag = public_etag(stat)
                headers = {"Cache-Control": PUBLIC_REVALIDATE, "ETag": etag}
                if etag_matches(if_none_match, etag):
                    return Response(status_code=304, headers=headers)
                if head:
                    headers["Content-Length"] = str(stat.st_size)
                    return Response(media_type="image/webp", headers=headers)
            return Response(image.read_bytes(), media_type="image/webp", headers=headers)

    def router(self):
        router = APIRouter()

        @router.get("/api/Albums")
        def public_albums(response: Response):
            response.headers["Cache-Control"] = NO_CACHE
            return self.list("public")

        @router.get("/api/Media")
        def public_photos(response: Response):
            response.headers["Cache-Control"] = NO_CACHE
            return self.list("public")["all_photos"]

        @router.get("/api/admin/albums", dependencies=[Depends(verify_token)])
        def admin_albums(response: Response):
            response.headers["Cache-Control"] = PRIVATE_NO_CACHE
            return self.list("admin")

        @router.get("/api/private-albums", dependencies=[Depends(verify_token)])
        def private_albums(response: Response):
            response.headers["Cache-Control"] = PRIVATE_NO_CACHE
            return self.list("private")

        @router.get("/Media/avatar.webp")
        @router.head("/Media/avatar.webp")
        def public_avatar():
            path = self.safe_file(self.public, "avatar.webp")
            if path is None:
                raise HTTPException(404, "头像不存在")
            return Response(path.read_bytes(), media_type="image/webp", headers={"Cache-Control": NO_CACHE})

        @router.get("/Media/{folder}/{size}")
        def public_image(folder: str, size: str, if_none_match: Annotated[Optional[str], Header()] = None):
            return self.image(folder, size, False, if_none_match)

        @router.head("/Media/{folder}/{size}")
        def public_image_head(folder: str, size: str, if_none_match: Annotated[Optional[str], Header()] = None):
            return self.image(folder, size, False, if_none_match, head=True)

        @router.get("/api/private-media/{folder}/{size}", dependencies=[Depends(verify_token)])
        def private_image(folder: str, size: str):
            return self.image(folder, size, True)

        @router.post("/api/Albums", dependencies=[Depends(verify_token)])
        def create_album(data: dict):
            with self.locked():
                albums = self.read()
                album = {"id": uuid.uuid4().hex[:8], "name": self.name(data, albums), "cover": None,
                         "created_at": datetime.now().isoformat(timespec="seconds"), "photos": [],
                         "private": self.privacy(data, False)}
                albums.append(album)
                self.write(albums)
            return {"msg": "创建成功", "id": album["id"], "name": album["name"], "private": album["private"]}

        @router.patch("/api/Albums/{album_id}", dependencies=[Depends(verify_token)])
        def update_album(album_id: str, data: dict):
            with self.locked():
                previous = self.read()
                original = self.find(previous, album_id)
                album = original.copy()
                target_private = self.privacy(data, album["private"])
                if "name" in data:
                    album["name"] = self.name(data, previous, album_id)
                if "cover" in data:
                    cover = data["cover"]
                    if cover is not None and cover not in album["photos"]:
                        raise HTTPException(400, "封面必须是专辑内的照片")
                    album["cover"] = cover

                jobs = []
                if target_private != album["private"]:
                    album["private"] = target_private
                    for folder in album["photos"]:
                        public, private = self.paths(folder)
                        jobs.append((public, private) if target_private else (private, public))
                albums = [album if entry["id"] == album_id else entry for entry in previous]
                self.relocate_and_save(albums, jobs, previous)
            return {"msg": "更新成功", "private": album["private"]}

        @router.delete("/api/Albums/{album_id}", dependencies=[Depends(verify_token)])
        def delete_album(album_id: str):
            if album_id == UNCATEGORIZED_ID:
                raise HTTPException(400, "未分类专辑不可删除")
            with self.locked():
                albums = self.read()
                album = self.find(albums, album_id)
                if album["private"] and any(path.exists() for folder in album["photos"] for path in self.paths(folder)):
                    raise HTTPException(409, "请先删除或明确移动私密相册中的照片")
                albums.remove(album)
                self.write(albums)
            return {"msg": "删除成功"}

        @router.post("/api/Albums/{album_id}/photos", dependencies=[Depends(verify_token)])
        def move_photos(album_id: str, data: dict):
            with self.locked():
                previous = self.read()
                target = None if album_id == UNCATEGORIZED_ID else self.find(previous, album_id)
                target_private = target is not None and target["private"]
                if "expected_private" in data:
                    self.check_privacy(self.privacy({"private": data["expected_private"]}, None), target_private)
                confirm_public = data.get("confirm_public", False)
                if type(confirm_public) is not bool:
                    raise HTTPException(400, "确认公开设置必须为布尔值")
                claimed_private = self.claimed_private(previous)
                existing = set()
                jobs = []
                for folder in self.submitted_folders(data):
                    public, private = self.paths(folder)
                    if public.exists() and private.exists():
                        raise HTTPException(409, "照片在两个存储位置均存在")
                    if not (public.is_dir() or private.is_dir()):
                        continue
                    if not target_private and not confirm_public and (private.is_dir() or folder.casefold() in claimed_private):
                        raise HTTPException(409, "部分照片已设为私密，请重新确认公开范围")
                    existing.add(folder)
                    if target_private and public.is_dir():
                        jobs.append((public, private))
                    if not target_private and private.is_dir():
                        jobs.append((private, public))
                albums = []
                for entry in previous:
                    photos = [folder for folder in entry["photos"] if folder not in existing]
                    if entry is target:
                        photos.extend(sorted(existing))
                    cover = entry.get("cover") if entry.get("cover") in photos else None
                    albums.append(dict(entry, photos=photos, cover=cover))
                self.relocate_and_save(albums, jobs, previous)
            return {"msg": "移动成功"}

        @router.delete("/api/Albums/{album_id}/photos", dependencies=[Depends(verify_token)])
        def unassign_photos(album_id: str, data: dict):
            with self.locked():
                albums = self.read()
                album = self.find(albums, album_id)
                if album["private"]:
                    raise HTTPException(409, "请明确选择公开或未分类相册来移动私密照片")
                removed = set(self.submitted_folders(data))
                album["photos"] = [folder for folder in album["photos"] if folder not in removed]
                if album.get("cover") in removed:
                    album["cover"] = None
                self.write(albums)
            return {"msg": "移出成功"}

        @router.post("/api/upload", dependencies=[Depends(verify_token)])
        def upload(file: UploadFile = File(...), album_id: str = Form(None), expected_private: Optional[bool] = Form(None)):
            if not (file.content_type or "").startswith("image/"):
                raise HTTPException(400, "只能上传图片文件")
            folder = Path(file.filename or "").stem
            if not file.filename or any(char in file.filename for char in ("/", "\\", ":", "\0")):
                raise HTTPException(400, "照片文件名不合法")
            self.private_root.mkdir(parents=True, exist_ok=True, mode=0o700)
            with TemporaryDirectory(prefix=".upload-", dir=self.private_root) as staging:
                converted = Path(staging) / "photo"
                converted.mkdir()
                try:
                    with Image.open(file.file) as original:
                        dimensions = write_photo_variants(original, converted)
                except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as error:
                    raise HTTPException(400, "无法读取该图片") from error

                with self.locked():
                    albums = self.read()
                    public, private = self.paths(folder)
                    if public.exists() or private.exists():
                        raise HTTPException(400, "该图片已存在")
                    target = self.find(albums, album_id) if album_id and album_id != UNCATEGORIZED_ID else None
                    hidden = target is not None and target["private"]
                    self.check_privacy(expected_private, hidden)
                    # External deletion may have left an old reference using this folder name.
                    for album in albums:
                        album["photos"] = [name for name in album["photos"] if name != folder]
                        if album.get("cover") == folder:
                            album["cover"] = None
                    if target is not None:
                        target["photos"].append(folder)
                    self.relocate_and_save(albums, [(converted, private if hidden else public)])
            return {"msg": "上传并转换成功", **self.photo_payload(folder, hidden, dimensions)}

        @router.delete("/api/delete", dependencies=[Depends(verify_token)])
        def delete_photo(folder: str):
            with self.locked():
                albums = self.read()
                public, private = self.paths(folder)
                if public.exists() and private.exists():
                    raise HTTPException(409, "照片在两个存储位置均存在")
                source = private if private.is_dir() else public
                if not source.is_dir():
                    raise HTTPException(404, "图片文件夹不存在")
                trash = self.private_root / f".album-deleted-{uuid.uuid4().hex}"
                for album in albums:
                    album["photos"] = [name for name in album["photos"] if name != folder]
                    if album.get("cover") == folder:
                        album["cover"] = None
                self.relocate_and_save(albums, [(source, trash)])
                shutil.rmtree(trash, ignore_errors=True)
            return {"msg": "删除成功"}

        return router
