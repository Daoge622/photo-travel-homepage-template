#!/usr/bin/env python3
"""Photo & Travel Homepage — backend API（纯 Python 标准库，默认 127.0.0.1:8084）

功能：
1. 摄影馆 (/api/gallery/*, /media/gallery/*)
   - 原图与压缩图分离（ffmpeg 生成 720px 缩略图 + 1920px 预览图），可选 RAW 文件
   - 纯标准库读取 JPEG/TIFF/RAW 的 EXIF 与 GPS，自动旋正竖拍照片
   - 首页随机/置顶摄影壁纸
2. 数字图书馆 (/api/library/*, /media/library/*)
   - 访客只能看封面与简介；在线阅读与下载仅限站长
3. 站长登录与作者名片 (/api/admin/*, /api/profile)
4. 天气 (/api/weather)：Open-Meteo，20 分钟缓存

环境变量：HUB_ADMIN_PASS（必填，站长初始口令）、HUB_API_DIR（数据目录）、HUB_API_BIND / HUB_API_PORT、
HUB_WEATHER_LAT / HUB_WEATHER_LON、HUB_SECRET_KEY（可选）
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import uuid
import zipfile
import posixpath
import shutil
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

BIND_HOST = os.environ.get("HUB_API_BIND", "127.0.0.1")
BIND_PORT = int(os.environ.get("HUB_API_PORT", "8084"))
DATA_DIR = os.environ.get("HUB_API_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "data"))
DB_PATH = os.path.join(DATA_DIR, "hub.sqlite")
STORAGE_DIR = os.path.join(DATA_DIR, "storage")
ORIG_DIR = os.path.join(STORAGE_DIR, "originals")
THUMB_DIR = os.path.join(STORAGE_DIR, "thumb")
PREVIEW_DIR = os.path.join(STORAGE_DIR, "preview")
BOOK_DIR = os.path.join(STORAGE_DIR, "books")
COVER_DIR = os.path.join(STORAGE_DIR, "covers")
PROFILE_DIR = os.path.join(STORAGE_DIR, "profile")

DEFAULT_AUTHOR_PROFILE = {
    "name": "你的名字",
    "english_name": "Your Name",
    "role": "摄影爱好者 · 旅行者",
    "cities": "常住城市 · 家乡",
    "status": "正在路上",
    "bio": "在这里写一段自我介绍：喜欢拍什么、去过哪里、正在做什么。登录站长后可以在首页名片上直接修改。",
}
# 数字图书馆：允许的电子书格式（pdf/epub/txt 可在线阅读，其余仅下载）
BOOK_EXTS = {".pdf", ".epub", ".mobi", ".azw3", ".txt"}
BOOK_MIME = {
    ".pdf": "application/pdf",
    ".epub": "application/epub+zip",
    ".mobi": "application/x-mobipocket-ebook",
    ".azw3": "application/vnd.amazon.ebook",
    ".txt": "text/plain; charset=utf-8",
}
MAX_COVER_BYTES = 15 * 1024 * 1024

# 站长初始口令：只从环境变量读取，源码里不设默认值；登录后可在后台修改（改后存数据库）
DEFAULT_ADMIN_PASS = os.environ.get("HUB_ADMIN_PASS", "")

# 首页天气所用坐标（Open-Meteo，免费无需密钥），默认上海
WEATHER_LAT = os.environ.get("HUB_WEATHER_LAT", "31.23")
WEATHER_LON = os.environ.get("HUB_WEATHER_LON", "121.47")
SECRET_KEY_FILE = os.path.join(DATA_DIR, "secret.key")


def load_secret_key() -> str:
    """Token 签名密钥：优先环境变量，否则使用数据目录下首次启动随机生成的 secret.key（0600，不入 Git）。"""
    env_key = os.environ.get("HUB_SECRET_KEY")
    if env_key:
        return env_key
    try:
        with open(SECRET_KEY_FILE, "r", encoding="utf-8") as f:
            key = f.read().strip()
            if key:
                return key
    except OSError:
        pass
    key = hashlib.sha256(os.urandom(32)).hexdigest()
    os.makedirs(DATA_DIR, exist_ok=True)
    fd = os.open(SECRET_KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(key)
    return key


SECRET_KEY = load_secret_key()

# 站长登录防暴力破解：同一 IP 在窗口期内失败 LOGIN_MAX_FAILS 次后锁定 LOGIN_LOCK_SECONDS
LOGIN_MAX_FAILS = 5
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_LOCK_SECONDS = 15 * 60
LOGIN_FAILS: Dict[str, List[float]] = {}
LOGIN_LOCKED_UNTIL: Dict[str, float] = {}
login_lock = threading.Lock()
MAX_UPLOAD_BYTES = 200 * 1024 * 1024  # 200 MB per photo/RAW/file

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".tif", ".tiff"}
RAW_EXTS = {".nef", ".cr2", ".cr3", ".arw", ".dng", ".raf", ".rw2", ".orf", ".pef", ".srw"}
ALLOWED_MEDIA_EXTS = IMAGE_EXTS | RAW_EXTS
IMAGE_MIME_MAP = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}

# ffmpeg / ffprobe：优先环境变量，否则从 PATH 查找
FFMPEG = os.environ.get("HUB_FFMPEG") or shutil.which("ffmpeg") or "ffmpeg"
FFPROBE = os.environ.get("HUB_FFPROBE") or shutil.which("ffprobe") or "ffprobe"

db_lock = threading.Lock()
WEATHER_CACHE: Dict[str, Any] = {"ts": 0, "data": None}


def ensure_dirs() -> None:
    for d in (DATA_DIR, STORAGE_DIR, ORIG_DIR, THUMB_DIR, PREVIEW_DIR, BOOK_DIR, COVER_DIR, PROFILE_DIR):
        os.makedirs(d, exist_ok=True)


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    ensure_dirs()
    with db_lock:
        conn = get_db()
        cur = conn.cursor()
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                val TEXT NOT NULL
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS photos (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                story TEXT DEFAULT '',
                category TEXT DEFAULT 'cloud',
                location TEXT DEFAULT '',
                width INTEGER DEFAULT 1600,
                height INTEGER DEFAULT 1000,
                aspect REAL DEFAULT 1.6,
                thumb_url TEXT NOT NULL,
                preview_url TEXT NOT NULL,
                original_ext TEXT DEFAULT '.jpg',
                original_size INTEGER DEFAULT 0,
                raw_ext TEXT DEFAULT '',
                raw_size INTEGER DEFAULT 0,
                camera TEXT DEFAULT '',
                lens TEXT DEFAULT '',
                focal TEXT DEFAULT '',
                aperture TEXT DEFAULT '',
                shutter TEXT DEFAULT '',
                iso TEXT DEFAULT '',
                taken_at TEXT DEFAULT '',
                is_public INTEGER DEFAULT 1,
                is_wallpaper INTEGER DEFAULT 0,
                is_pinned INTEGER DEFAULT 0,
                is_sample INTEGER DEFAULT 0,
                lat REAL DEFAULT NULL,
                lng REAL DEFAULT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        # 兼容已有数据库：无感补充 lat/lng 及 RAW 归档字段
        cols = {r[1] for r in cur.execute("PRAGMA table_info(photos)").fetchall()}
        if "lat" not in cols:
            cur.execute("ALTER TABLE photos ADD COLUMN lat REAL DEFAULT NULL")
        if "lng" not in cols:
            cur.execute("ALTER TABLE photos ADD COLUMN lng REAL DEFAULT NULL")
        if "raw_ext" not in cols:
            cur.execute("ALTER TABLE photos ADD COLUMN raw_ext TEXT DEFAULT ''")
        if "raw_size" not in cols:
            cur.execute("ALTER TABLE photos ADD COLUMN raw_size INTEGER DEFAULT 0")

        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS books (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                author TEXT DEFAULT '',
                kind TEXT DEFAULT 'book',
                summary TEXT DEFAULT '',
                tags TEXT DEFAULT '',
                rating INTEGER DEFAULT 0,
                status TEXT DEFAULT 'done',
                url TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                file_ext TEXT DEFAULT '',
                file_size INTEGER DEFAULT 0,
                file_name TEXT DEFAULT '',
                cover_ext TEXT DEFAULT '',
                is_public INTEGER DEFAULT 1,
                created_at INTEGER NOT NULL
            )
            """
        )
        conn.commit()
        conn.close()


def get_admin_password() -> str:
    with db_lock:
        conn = get_db()
        row = conn.execute("SELECT val FROM settings WHERE key = 'admin_pass'").fetchone()
        conn.close()
        return row["val"] if row else DEFAULT_ADMIN_PASS


def make_token(password: str) -> str:
    exp = int(time.time()) + 86400 * 30
    payload = f"admin:{exp}"
    sig = hmac.new(f"{SECRET_KEY}:{password}".encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def verify_token(auth_header: Optional[str]) -> bool:
    if not auth_header or not auth_header.startswith("Bearer "):
        return False
    token = auth_header[7:].strip()
    parts = token.split(":")
    if len(parts) != 3 or parts[0] != "admin":
        return False
    try:
        exp = int(parts[1])
    except ValueError:
        return False
    if exp < int(time.time()):
        return False
    pwd = get_admin_password()
    expected = hmac.new(f"{SECRET_KEY}:{pwd}".encode(), f"admin:{exp}".encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(parts[2], expected)


# --- Pure-Python JPEG/TIFF EXIF Reader + ffprobe ---
def parse_exif_tiff_bytes(exif_tiff: bytes) -> Dict[str, str]:
    """从标准 TIFF/EXIF 二进制块提取相机、镜头、焦距、光圈、快门、ISO 与拍摄时间。"""
    out: Dict[str, str] = {}
    try:
        if not exif_tiff or len(exif_tiff) < 8:
            return out
        endian = "<" if exif_tiff[0:2] == b"II" else ">" if exif_tiff[0:2] == b"MM" else None
        if not endian:
            return out
        first_ifd = struct.unpack(endian + "I", exif_tiff[4:8])[0]

        def read_rational(offset: int, signed: bool = False) -> Optional[Tuple[int, int]]:
            if offset + 8 > len(exif_tiff):
                return None
            fmt = endian + ("ii" if signed else "II")
            return struct.unpack(fmt, exif_tiff[offset : offset + 8])

        def read_ifd(ifd_offset: int) -> Dict[int, Any]:
            entries: Dict[int, Any] = {}
            if ifd_offset + 2 > len(exif_tiff):
                return entries
            num = struct.unpack(endian + "H", exif_tiff[ifd_offset : ifd_offset + 2])[0]
            for i in range(min(num, 150)):
                eo = ifd_offset + 2 + i * 12
                if eo + 12 > len(exif_tiff):
                    break
                tag, ftype, count, val_raw = struct.unpack(endian + "HHII", exif_tiff[eo : eo + 12])
                if ftype == 2:  # ASCII string
                    if count <= 4:
                        raw_bytes = exif_tiff[eo + 8 : eo + 8 + count]
                    elif val_raw + count <= len(exif_tiff):
                        raw_bytes = exif_tiff[val_raw : val_raw + count]
                    else:
                        continue
                    entries[tag] = raw_bytes.rstrip(b"\x00").decode("utf-8", errors="ignore").strip()
                elif ftype == 3:  # SHORT
                    val_short = struct.unpack(endian + "H", exif_tiff[eo + 8 : eo + 10])[0]
                    entries[tag] = val_short
                elif ftype == 4:  # LONG
                    entries[tag] = val_raw
                elif ftype in (5, 10):  # RATIONAL
                    rat = read_rational(val_raw, signed=(ftype == 10))
                    if rat:
                        entries[tag] = rat
            return entries

        ifd0 = read_ifd(first_ifd)
        if 0x0112 in ifd0:
            out["orientation"] = str(ifd0[0x0112])
        make = str(ifd0.get(0x010F, "")).strip()
        model = str(ifd0.get(0x0110, "")).strip()
        if make and model:
            out["camera"] = model if model.lower().startswith(make.lower()) else f"{make} {model}"
        elif model or make:
            out["camera"] = model or make

        exif_ifd_ptr = ifd0.get(0x8769)
        if isinstance(exif_ifd_ptr, int):
            sub = read_ifd(exif_ifd_ptr)
            if 0xA434 in sub and sub[0xA434]:
                out["lens"] = str(sub[0xA434])
            if 0x9003 in sub and sub[0x9003]:
                dt = str(sub[0x9003])
                if len(dt) >= 16:
                    out["taken_at"] = dt[:10].replace(":", "-") + dt[10:16]
            if 0x8827 in sub:
                out["iso"] = str(sub[0x8827])
            if 0x920A in sub and isinstance(sub[0x920A], tuple):
                num, den = sub[0x920A]
                if den > 0:
                    fl = num / den
                    out["focal"] = f"{int(fl) if fl.is_integer() else round(fl, 1)}mm"
            if 0x829D in sub and isinstance(sub[0x829D], tuple):
                num, den = sub[0x829D]
                if den > 0:
                    fn = num / den
                    out["aperture"] = f"f/{fn:.1f}"
            if 0x829A in sub and isinstance(sub[0x829A], tuple):
                num, den = sub[0x829A]
                if num > 0 and den > 0:
                    if num < den:
                        out["shutter"] = f"1/{int(round(den / num))}s"
                    else:
                        out["shutter"] = f"{round(num / den, 1)}s"
    except Exception:
        pass
    return out


def parse_exif_bytes(data: bytes) -> Dict[str, str]:
    """从 JPEG APP1 或 TIFF-RAW (NEF/ARW/CR2/DNG 等) 二进制头提取 EXIF。"""
    try:
        if len(data) < 12:
            return {}
        # TIFF-based RAW 直接作为 TIFF 解析
        if data[:4] in (b"II*\x00", b"MM\x00*"):
            return parse_exif_tiff_bytes(data)
        if data[0:2] == b"\xff\xd8":
            pos = 2
            while pos + 4 <= len(data):
                if data[pos] != 0xFF:
                    break
                marker = data[pos + 1]
                if marker == 0xDA or marker == 0xD9:
                    break
                length = struct.unpack(">H", data[pos + 2 : pos + 4])[0]
                if marker == 0xE1 and data[pos + 4 : pos + 10] == b"Exif\x00\x00":
                    return parse_exif_tiff_bytes(data[pos + 10 : pos + 2 + length])
                pos += 2 + length
        # 兜底：ISOBMFF/CR3/HEIC 等查找 Exif\x00\x00
        idx = data.find(b"Exif\x00\x00")
        if idx != -1:
            return parse_exif_tiff_bytes(data[idx + 6 :])
    except Exception:
        pass
    return {}


def parse_exif_from_file(filepath: str) -> Dict[str, str]:
    try:
        with open(filepath, "rb") as f:
            return parse_exif_bytes(f.read(1024 * 1024))
    except Exception:
        return {}


def extract_embedded_jpeg_from_raw(raw_path: str, out_jpg: str) -> bool:
    """从相机 RAW 文件中纯标准库提取最大尺寸的内嵌 JPEG 预览图供 WebP 转码。"""
    try:
        fsize = os.path.getsize(raw_path)
        with open(raw_path, "rb") as f:
            head = f.read(min(fsize, 4 * 1024 * 1024))
            best_off, best_len = -1, 0

            # 1) 优先按 TIFF IFD / SubIFD 结构查找 JpgFromRaw / PreviewImage (0x0201 / 0x0202)
            if len(head) >= 8 and head[:4] in (b"II*\x00", b"MM\x00*"):
                endian = "<" if head[:2] == b"II" else ">"
                ifd0 = struct.unpack(endian + "I", head[4:8])[0]
                visited = set()

                def read_slice(off: int, n: int) -> bytes:
                    if off < 0 or off + n > fsize:
                        return b""
                    if off + n <= len(head):
                        return head[off : off + n]
                    f.seek(off)
                    return f.read(n)

                def scan_ifd(off: int, depth: int = 0) -> None:
                    nonlocal best_off, best_len
                    if off <= 0 or off in visited or depth > 5 or off + 2 > fsize:
                        return
                    visited.add(off)
                    cnt_bytes = read_slice(off, 2)
                    if len(cnt_bytes) < 2:
                        return
                    num = struct.unpack(endian + "H", cnt_bytes)[0]
                    if num > 200:
                        return
                    table = read_slice(off + 2, num * 12 + 4)
                    if len(table) < num * 12:
                        return
                    tags: Dict[int, Tuple[int, int, int]] = {}
                    for i in range(num):
                        tag, typ, cnt, val = struct.unpack(endian + "HHII", table[i * 12 : i * 12 + 12])
                        tags[tag] = (typ, cnt, val)
                    if 0x0201 in tags and 0x0202 in tags:
                        joff = tags[0x0201][2]
                        jlen = tags[0x0202][2]
                        if jlen > best_len and joff + jlen <= fsize and read_slice(joff, 2) == b"\xff\xd8":
                            best_off, best_len = joff, jlen
                    if 0x014A in tags:
                        _, cnt, val = tags[0x014A]
                        if cnt == 1:
                            scan_ifd(val, depth + 1)
                        elif 1 < cnt <= 16:
                            sub_raw = read_slice(val, 4 * cnt)
                            if len(sub_raw) == 4 * cnt:
                                for sub_off in struct.unpack(endian + "I" * cnt, sub_raw):
                                    scan_ifd(sub_off, depth + 1)
                    if len(table) >= num * 12 + 4:
                        nxt = struct.unpack(endian + "I", table[num * 12 : num * 12 + 4])[0]
                        if nxt:
                            scan_ifd(nxt, depth)

                scan_ifd(ifd0)
                if best_off >= 0 and best_len > 10240:
                    f.seek(best_off)
                    with open(out_jpg, "wb") as out:
                        rem = best_len
                        while rem > 0:
                            chunk = f.read(min(65536, rem))
                            if not chunk:
                                break
                            out.write(chunk)
                            rem -= len(chunk)
                    return os.path.isfile(out_jpg) and os.path.getsize(out_jpg) > 10240

            # 2) 兜底：对 CR3 / RAF 等非标准 TIFF 容器，扫描前 24MB 中最大的 FF D8 FF ... FF D9 片段
            f.seek(0)
            scan_buf = f.read(min(fsize, 24 * 1024 * 1024))
            pos = 0
            best_slice = b""
            while True:
                i = scan_buf.find(b"\xff\xd8\xff", pos)
                if i == -1:
                    break
                # 对 JPEG 扫描至 FF D9，防止小缩略图后面的高分辨率预览被截断
                j = scan_buf.find(b"\xff\xd9", i + 4096)
                if j != -1 and (j + 2 - i) > len(best_slice):
                    cand = scan_buf[i : j + 2]
                    if len(cand) > 32768:
                        best_slice = cand
                pos = i + 3
            if best_slice:
                with open(out_jpg, "wb") as out:
                    out.write(best_slice)
                return True
    except Exception:
        pass
    return False


def safe_remove(path: str) -> None:
    if path and os.path.isfile(path):
        try:
            os.remove(path)
        except OSError:
            pass


def resolve_media_path(photo_id: str, ext: str, allowed_exts: set) -> Tuple[str, str]:
    """根据数据库扩展名与磁盘文件真实存在情况解析原始文件或 RAW 文件路径。"""
    if not photo_id:
        return "", ""
    ext_norm = (ext or "").lower()
    if ext_norm in allowed_exts:
        cand = os.path.join(ORIG_DIR, f"{photo_id}{ext_norm}")
        if os.path.isfile(cand):
            return cand, ext_norm
    for candidate_ext in sorted(allowed_exts):
        cand = os.path.join(ORIG_DIR, f"{photo_id}{candidate_ext}")
        if os.path.isfile(cand):
            return cand, candidate_ext
    return "", ""


def serialize_photo(row: sqlite3.Row) -> Dict[str, Any]:
    """构建带真实原图/RAW 磁盘状态及下载链接的照片 JSON 对象。"""
    d = dict(row)
    pid = str(d.get("id") or "")
    orig_path, orig_ext = resolve_media_path(pid, str(d.get("original_ext") or ""), IMAGE_EXTS)
    raw_path, raw_ext = resolve_media_path(pid, str(d.get("raw_ext") or ""), RAW_EXTS)

    d["has_original"] = bool(orig_path)
    d["original_ext"] = orig_ext if orig_path else ""
    d["original_size"] = os.path.getsize(orig_path) if orig_path else 0
    d["original_url"] = f"/media/gallery/original/{urllib.parse.quote(pid)}" if orig_path else ""

    d["has_raw"] = bool(raw_path)
    d["raw_ext"] = raw_ext if raw_path else ""
    d["raw_size"] = os.path.getsize(raw_path) if raw_path else 0
    d["raw_url"] = f"/media/gallery/raw/{urllib.parse.quote(pid)}" if raw_path else ""
    return d


def process_uploaded_photo(orig_path: str, photo_id: str) -> Tuple[int, int, str, str]:
    """使用 ffprobe 获取分辨率并调用 ffmpeg 生成 WebP 缩略图与预览图（RAW 自动提取内嵌预览）。"""
    width, height = 1600, 1080
    ext = os.path.splitext(orig_path)[1].lower()
    src_for_media = orig_path
    temp_jpg = ""
    if ext in RAW_EXTS:
        cand_jpg = os.path.join(ORIG_DIR, f".tmp-{photo_id}.jpg")
        if extract_embedded_jpeg_from_raw(orig_path, cand_jpg):
            temp_jpg = cand_jpg
            src_for_media = temp_jpg

    try:
        orient = parse_exif_from_file(src_for_media).get("orientation", "1")
        transpose_filter = {
            "3": "hflip,vflip,",
            "6": "transpose=1,",
            "8": "transpose=2,",
        }.get(orient, "")

        try:
            res = subprocess.run(
                [
                    FFPROBE,
                    "-v", "error",
                    "-select_streams", "v:0",
                    "-show_entries", "stream=width,height:stream_tags=rotate",
                    "-of", "json",
                    src_for_media,
                ],
                capture_output=True,
                text=True,
                timeout=15,
            )
            info = json.loads(res.stdout or "{}")
            streams = info.get("streams") or []
            if streams:
                w = int(streams[0].get("width") or 1600)
                h = int(streams[0].get("height") or 1080)
                rot = str((streams[0].get("tags") or {}).get("rotate") or "0")
                if rot in ("90", "270", "-90") or orient in ("6", "8"):
                    w, h = h, w
                width, height = w, h
        except Exception:
            pass

        thumb_file = os.path.join(THUMB_DIR, f"{photo_id}.webp")
        preview_file = os.path.join(PREVIEW_DIR, f"{photo_id}.webp")

        for target_file, max_w, q in ((thumb_file, 720, "80"), (preview_file, 1920, "85")):
            subprocess.run(
                [
                    FFMPEG, "-y", "-i", src_for_media,
                    "-vf", f"{transpose_filter}scale='min({max_w},iw)':-2",
                    "-vcodec", "libwebp", "-lossless", "0", "-compression_level", "4", "-q:v", q,
                    target_file,
                ],
                capture_output=True,
                timeout=45,
                check=False,
            )
    finally:
        safe_remove(temp_jpg)

    return width, height, f"/media/gallery/thumb/{photo_id}.webp", f"/media/gallery/preview/{photo_id}.webp"


def fetch_weather() -> Dict[str, Any]:
    now = time.time()
    if WEATHER_CACHE["data"] and now - WEATHER_CACHE["ts"] < 1200:
        return WEATHER_CACHE["data"]
    try:
        url = (
            f"https://api.open-meteo.com/v1/forecast?latitude={urllib.parse.quote(WEATHER_LAT)}&longitude={urllib.parse.quote(WEATHER_LON)}"
            "&current=temperature_2m,weather_code,wind_speed_10m&timezone=auto"
        )
        req = urllib.request.Request(url, headers={"User-Agent": "PersonalHub/2.0"})
        with urllib.request.urlopen(req, timeout=4) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        cur = raw.get("current") or {}
        code = int(cur.get("weather_code") or 0)
        temp = round(float(cur.get("temperature_2m") or 21.0))
        wind = round(float(cur.get("wind_speed_10m") or 8.0), 1)
        desc_map = {
            0: "晴",
            1: "晴间少云",
            2: "多云",
            3: "阴",
            45: "雾",
            48: "冻雾",
            51: "毛毛雨",
            61: "小雨",
            63: "中雨",
            65: "大雨",
            71: "小雪",
            73: "中雪",
            75: "大雪",
            80: "阵雨",
            95: "雷雨",
        }
        desc = desc_map.get(code, "多云" if code < 50 else "雨")
        data = {"ok": True, "temp": temp, "desc": desc, "wind": wind, "code": code}
        WEATHER_CACHE["ts"] = now
        WEATHER_CACHE["data"] = data
        return data
    except Exception:
        return WEATHER_CACHE["data"] or {"ok": True, "temp": 20, "desc": "晴", "wind": 6.5, "code": 1}


def find_custom_avatar() -> Tuple[Optional[str], Optional[str]]:
    for ext, mime in ((".webp", "image/webp"), (".jpg", "image/jpeg"), (".png", "image/png")):
        p = os.path.join(PROFILE_DIR, f"avatar{ext}")
        if os.path.isfile(p):
            return p, mime
    return None, None


def get_author_profile_payload() -> Dict[str, Any]:
    saved = get_setting_json("author_profile", {})
    if not isinstance(saved, dict):
        saved = {}
    profile = {k: str(saved.get(k) or v) for k, v in DEFAULT_AUTHOR_PROFILE.items()}
    avatar_path, _ = find_custom_avatar()
    if avatar_path:
        profile["avatar_url"] = f"/media/profile/avatar?v={int(os.path.getmtime(avatar_path))}"
        profile["has_custom_avatar"] = True
    else:
        profile["avatar_url"] = "/assets/avatar-placeholder.svg"
        profile["has_custom_avatar"] = False
    return profile


def detect_avatar_ext(raw: bytes) -> Optional[str]:
    if raw.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return ".webp"
    return None


# ===================== Cloud Lab =====================
def get_setting_json(key: str, default: Any) -> Any:
    with db_lock:
        conn = get_db()
        row = conn.execute("SELECT val FROM settings WHERE key = ?", (key,)).fetchone()
        conn.close()
    if not row:
        return default
    try:
        return json.loads(row["val"])
    except Exception:
        return default


def set_setting_json(key: str, value: Any) -> None:
    with db_lock:
        conn = get_db()
        conn.execute(
            "INSERT INTO settings(key, val) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET val = excluded.val",
            (key, json.dumps(value, ensure_ascii=False)),
        )
        conn.commit()
        conn.close()


# ===================== 数字图书馆 =====================
def serialize_book(row: sqlite3.Row, is_admin: bool) -> Dict[str, Any]:
    has_file = bool(row["file_ext"]) and os.path.isfile(os.path.join(BOOK_DIR, f"{row['id']}{row['file_ext']}"))
    has_cover = bool(row["cover_ext"]) and os.path.isfile(os.path.join(COVER_DIR, f"{row['id']}{row['cover_ext']}"))
    item: Dict[str, Any] = {
        "id": row["id"],
        "title": row["title"],
        "author": row["author"],
        "kind": row["kind"],
        "summary": row["summary"],
        "tags": [t for t in (row["tags"] or "").split(",") if t.strip()],
        "rating": int(row["rating"] or 0),
        "status": row["status"],
        "url": row["url"],
        "format": (row["file_ext"] or "").lstrip(".").upper() if has_file else "",
        "file_size": int(row["file_size"] or 0) if has_file else 0,
        "has_file": has_file,
        "cover_url": f"/media/library/cover/{row['id']}?v={int(os.path.getmtime(os.path.join(COVER_DIR, row['id'] + row['cover_ext'])))}" if has_cover else "",
        "created_at": int(row["created_at"]),
    }
    if is_admin:
        item["notes"] = row["notes"]
        item["is_public"] = bool(row["is_public"])
        item["file_name"] = row["file_name"]
        item["readable"] = has_file and row["file_ext"] in (".pdf", ".epub", ".txt")
    return item


def convert_cover(src_path: str, book_id: str) -> str:
    """把封面图统一转成 600px 宽 WebP；失败时返回空字符串。"""
    out = os.path.join(COVER_DIR, f"{book_id}.webp")
    try:
        subprocess.run(
            [FFMPEG, "-y", "-loglevel", "error", "-i", src_path, "-vf", "scale='min(600,iw)':-2", "-frames:v", "1", "-q:v", "82", out],
            check=True,
            timeout=60,
        )
        return ".webp" if os.path.isfile(out) else ""
    except Exception:
        safe_remove(out)
        return ""


def read_epub_meta(epub_path: str) -> Dict[str, Any]:
    """从 EPUB 中读取书名、作者、简介与封面图字节（纯标准库）。"""
    meta: Dict[str, Any] = {}
    try:
        with zipfile.ZipFile(epub_path) as z:
            container = ET.fromstring(z.read("META-INF/container.xml"))
            rootfile = None
            for el in container.iter():
                if el.tag.endswith("rootfile"):
                    rootfile = el.get("full-path")
                    break
            if not rootfile:
                return meta
            opf = ET.fromstring(z.read(rootfile))
            base = posixpath.dirname(rootfile)

            def local(tag: str) -> str:
                return tag.rsplit("}", 1)[-1]

            cover_id = ""
            manifest: Dict[str, Dict[str, str]] = {}
            for el in opf.iter():
                name = local(el.tag)
                if name == "title" and "title" not in meta and (el.text or "").strip():
                    meta["title"] = el.text.strip()
                elif name == "creator" and "author" not in meta and (el.text or "").strip():
                    meta["author"] = el.text.strip()
                elif name == "description" and "summary" not in meta and (el.text or "").strip():
                    meta["summary"] = re.sub(r"<[^>]+>", "", el.text).strip()[:1200]
                elif name == "meta" and el.get("name") == "cover":
                    cover_id = el.get("content") or ""
                elif name == "item":
                    manifest[el.get("id") or ""] = {
                        "href": el.get("href") or "",
                        "props": el.get("properties") or "",
                        "type": el.get("media-type") or "",
                    }
            href = ""
            for item in manifest.values():
                if "cover-image" in item["props"]:
                    href = item["href"]
                    break
            if not href and cover_id in manifest:
                href = manifest[cover_id]["href"]
            if not href:
                for iid, item in manifest.items():
                    if "cover" in iid.lower() and item["type"].startswith("image/"):
                        href = item["href"]
                        break
            if href:
                full = posixpath.normpath(posixpath.join(base, urllib.parse.unquote(href)))
                meta["cover_bytes"] = z.read(full)
                meta["cover_ext"] = os.path.splitext(full)[1].lower() or ".jpg"
    except Exception:
        pass
    return meta


class HubAPIHandler(BaseHTTPRequestHandler):
    server_version = "PersonalHubAPI/2.0"

    def log_message(self, format: str, *args: Any) -> None:
        return

    def send_json(self, payload: Any, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_file_stream(self, filepath: str, mime: str, download_name: Optional[str] = None, cache_sec: int = 86400) -> None:
        if not os.path.isfile(filepath):
            self.send_json({"ok": False, "error": "文件不存在"}, 404)
            return
        st = os.stat(filepath)
        size = st.st_size
        etag = f'"{size}-{int(st.st_mtime)}"'
        range_header = self.headers.get("Range")
        start, end = 0, max(size - 1, 0)
        is_partial = False

        if range_header and size > 0 and range_header.startswith("bytes="):
            spec = range_header[6:].split(",")[0].strip()
            if "-" in spec:
                s_part, e_part = spec.split("-", 1)
                try:
                    if s_part == "" and e_part:
                        suffix_len = int(e_part)
                        start = max(0, size - suffix_len)
                        end = size - 1
                    else:
                        start = int(s_part) if s_part else 0
                        end = int(e_part) if e_part else size - 1
                        end = min(end, size - 1)
                    if 0 <= start <= end < size:
                        is_partial = True
                except ValueError:
                    is_partial = False

        content_len = (end - start + 1) if size > 0 else 0
        self.send_response(206 if is_partial else 200)
        self.send_header("Content-Type", mime)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("ETag", etag)
        self.send_header("Content-Length", str(content_len))
        if is_partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header(
            "Cache-Control",
            f"public, max-age={cache_sec}" if cache_sec > 0 else "private, no-cache",
        )
        if download_name:
            encoded_name = urllib.parse.quote(download_name)
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{encoded_name}")
        self.end_headers()
        if size == 0:
            return
        with open(filepath, "rb") as f:
            if start > 0:
                f.seek(start)
            rem = content_len
            while rem > 0:
                chunk = f.read(min(65536, rem))
                if not chunk:
                    break
                self.wfile.write(chunk)
                rem -= len(chunk)

    def serve_gallery_asset(self, photo_id: str, is_raw: bool) -> None:
        """统一响应完整原图 (/media/gallery/original/) 或 RAW (/media/gallery/raw/) 下载。"""
        with db_lock:
            conn = get_db()
            row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
            conn.close()
        if not row:
            self.send_json({"ok": False, "error": "未找到对应作品"}, 404)
            return
        ext_col = "raw_ext" if is_raw else "original_ext"
        allowed = RAW_EXTS if is_raw else IMAGE_EXTS
        file_path, real_ext = resolve_media_path(photo_id, str(row[ext_col] or ""), allowed)
        if not file_path:
            msg = "该作品尚未归档 RAW 原片" if is_raw else "该作品尚未归档未压缩原图"
            self.send_json({"ok": False, "error": msg}, 404)
            return
        mime = "application/octet-stream" if is_raw else IMAGE_MIME_MAP.get(real_ext.lower(), "application/octet-stream")
        safe_title = re.sub(r'[\\/:*?"<>|]+', "_", str(row["title"] or photo_id)).strip() or photo_id
        self.send_file_stream(file_path, mime, download_name=f"{safe_title}{real_ext}", cache_sec=0)

    def save_stream_to_file(self, dest_path: str, length: int) -> int:
        """流式写入请求体至目标文件并返回实际写入字节数。"""
        remaining = length
        written = 0
        with open(dest_path, "wb") as f:
            while remaining > 0:
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    break
                f.write(chunk)
                written += len(chunk)
                remaining -= len(chunk)
        return written

    def read_json_body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 2 * 1024 * 1024:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def client_ip(self) -> str:
        xff = self.headers.get("X-Forwarded-For")
        if xff:
            return xff.split(",")[0].strip()
        return self.client_address[0]

    def _safe(self, fn) -> None:
        """路由出错时返回 JSON 错误而不是直接断开连接。"""
        try:
            fn()
        except FileNotFoundError as e:
            print(f"ERROR {self.path}: {e}", flush=True)
            self.send_json({"ok": False, "error": "服务器缺少必要程序（请确认已安装 ffmpeg / ffprobe）"}, 500)
        except Exception:
            import traceback
            traceback.print_exc()
            try:
                self.send_json({"ok": False, "error": "服务器内部错误"}, 500)
            except Exception:
                pass

    def do_GET(self) -> None:
        self._safe(self._route_get)

    def do_POST(self) -> None:
        self._safe(self._route_post)

    def _route_get(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path in ("/api/health/hub-api", "/health"):
            self.send_json({"ok": True, "service": "hub-api"})
            return

        if path == "/api/weather":
            self.send_json(fetch_weather())
            return

        if path == "/api/library/list":
            is_admin = verify_token(self.headers.get("Authorization"))
            with db_lock:
                conn = get_db()
                rows = conn.execute(
                    "SELECT * FROM books " + ("" if is_admin else "WHERE is_public = 1 ") + "ORDER BY created_at DESC"
                ).fetchall()
                conn.close()
            self.send_json({"ok": True, "admin": is_admin, "items": [serialize_book(r, is_admin) for r in rows]})
            return

        if path.startswith("/media/library/cover/"):
            book_id = os.path.basename(path)
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT cover_ext, is_public FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            if not row or not row["cover_ext"]:
                self.send_json({"ok": False, "error": "封面不存在"}, 404)
                return
            ext = row["cover_ext"]
            mime = {".webp": "image/webp", ".png": "image/png"}.get(ext, "image/jpeg")
            self.send_file_stream(os.path.join(COVER_DIR, f"{book_id}{ext}"), mime, cache_sec=86400 * 7)
            return

        if path.startswith("/media/library/file/"):
            # 书籍文件仅限站长：<a download>/<iframe> 无法带 Authorization 头，允许 ?t=<token>
            qs = urllib.parse.parse_qs(parsed.query)
            tok = qs.get("t", [""])[0]
            auth = self.headers.get("Authorization") or (f"Bearer {tok}" if tok else None)
            if not verify_token(auth):
                self.send_json({"ok": False, "error": "登录站长后才能阅读或下载"}, 401)
                return
            book_id = os.path.basename(path)
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            if not row or not row["file_ext"]:
                self.send_json({"ok": False, "error": "该条目没有书籍文件"}, 404)
                return
            dl = qs.get("dl", ["0"])[0] == "1"
            name = row["file_name"] or f"{row['title']}{row['file_ext']}"
            self.send_file_stream(
                os.path.join(BOOK_DIR, f"{book_id}{row['file_ext']}"),
                BOOK_MIME.get(row["file_ext"], "application/octet-stream"),
                download_name=name if dl else None,
                cache_sec=0,
            )
            return

        if path == "/api/admin/verify":
            is_admin = verify_token(self.headers.get("Authorization"))
            self.send_json({"ok": True, "admin": is_admin})
            return

        if path == "/api/profile":
            self.send_json({"ok": True, "profile": get_author_profile_payload()})
            return

        if path == "/media/profile/avatar":
            avatar_path, mime = find_custom_avatar()
            if not avatar_path or not mime:
                self.send_json({"ok": False, "error": "头像不存在"}, 404)
                return
            self.send_file_stream(avatar_path, mime, cache_sec=86400)
            return

        if path == "/api/gallery/list":
            is_admin = verify_token(self.headers.get("Authorization"))
            with db_lock:
                conn = get_db()
                if is_admin:
                    rows = conn.execute("SELECT * FROM photos ORDER BY is_pinned DESC, created_at DESC").fetchall()
                else:
                    rows = conn.execute("SELECT * FROM photos WHERE is_public = 1 ORDER BY is_pinned DESC, created_at DESC").fetchall()
                conn.close()
            photos = [serialize_photo(r) for r in rows]
            wallpapers = [p for p in photos if p.get("is_public") and p.get("is_wallpaper")]
            pinned = next((p for p in photos if p.get("is_public") and p.get("is_pinned")), None)
            self.send_json({
                "ok": True,
                "admin": is_admin,
                "photos": photos,
                "wallpapers": wallpapers,
                "pinned": pinned,
            })
            return

        if path.startswith("/media/gallery/thumb/"):
            fname = os.path.basename(path)
            self.send_file_stream(os.path.join(THUMB_DIR, fname), "image/webp", cache_sec=604800)
            return

        if path.startswith("/media/gallery/preview/"):
            fname = os.path.basename(path)
            self.send_file_stream(os.path.join(PREVIEW_DIR, fname), "image/webp", cache_sec=604800)
            return

        if path.startswith("/media/gallery/original/"):
            photo_id = urllib.parse.unquote(os.path.basename(path))
            self.serve_gallery_asset(photo_id, is_raw=False)
            return

        if path.startswith("/media/gallery/raw/"):
            photo_id = urllib.parse.unquote(os.path.basename(path))
            self.serve_gallery_asset(photo_id, is_raw=True)
            return

        self.send_json({"ok": False, "error": "Not found"}, 404)

    def _route_post(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/admin/login":
            ip = self.client_ip()
            now = time.time()
            with login_lock:
                locked_until = LOGIN_LOCKED_UNTIL.get(ip, 0)
            if locked_until > now:
                wait_min = int((locked_until - now) // 60) + 1
                self.send_json({"ok": False, "error": f"尝试次数过多，请 {wait_min} 分钟后再试"}, 429)
                return
            body = self.read_json_body()
            pwd = str(body.get("password") or "").strip()
            if not get_admin_password():
                self.send_json({"ok": False, "error": "站长口令尚未设置：请在服务器上设置环境变量 HUB_ADMIN_PASS 后重启 API"}, 503)
                return
            if pwd and hmac.compare_digest(pwd.encode(), get_admin_password().encode()):
                with login_lock:
                    LOGIN_FAILS.pop(ip, None)
                self.send_json({"ok": True, "token": make_token(pwd)})
            else:
                with login_lock:
                    fails = [t for t in LOGIN_FAILS.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
                    fails.append(now)
                    if len(fails) >= LOGIN_MAX_FAILS:
                        LOGIN_LOCKED_UNTIL[ip] = now + LOGIN_LOCK_SECONDS
                        LOGIN_FAILS.pop(ip, None)
                    else:
                        LOGIN_FAILS[ip] = fails
                    # 清理过期记录，避免字典无限增长
                    for k in [k for k, v in LOGIN_LOCKED_UNTIL.items() if v <= now]:
                        LOGIN_LOCKED_UNTIL.pop(k, None)
                self.send_json({"ok": False, "error": "管理口令不正确"}, 401)
            return

        # ---- 数字图书馆：以下写操作全部仅限站长 ----
        if path.startswith("/api/library/"):
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先登录站长"}, 401)
                return

        if path == "/api/library/upload":
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_UPLOAD_BYTES:
                self.send_json({"ok": False, "error": "文件大小超出限制（单文件上限 200MB）"}, 400)
                return
            try:
                meta = json.loads(urllib.parse.unquote(self.headers.get("X-Book-Meta") or "{}"))
            except Exception:
                meta = {}
            filename = os.path.basename(str(meta.get("filename") or "book.pdf"))
            ext = os.path.splitext(filename)[1].lower()
            if ext not in BOOK_EXTS:
                self.send_json({"ok": False, "error": f"不支持的格式：{ext or '未知'}（支持 PDF / EPUB / MOBI / AZW3 / TXT）"}, 400)
                return
            book_id = f"bk-{int(time.time())}-{uuid.uuid4().hex[:6]}"
            save_path = os.path.join(BOOK_DIR, f"{book_id}{ext}")
            written = self.save_stream_to_file(save_path, length)
            if written != length:
                safe_remove(save_path)
                self.send_json({"ok": False, "error": "上传不完整，请重试"}, 400)
                return
            info = read_epub_meta(save_path) if ext == ".epub" else {}
            cover_ext = ""
            if info.get("cover_bytes"):
                tmp = os.path.join(COVER_DIR, f"{book_id}.src{info.get('cover_ext', '.jpg')}")
                with open(tmp, "wb") as f:
                    f.write(info["cover_bytes"])
                cover_ext = convert_cover(tmp, book_id)
                safe_remove(tmp)
            title = str(meta.get("title") or info.get("title") or os.path.splitext(filename)[0]).strip()[:200]
            author = str(meta.get("author") or info.get("author") or "").strip()[:200]
            summary = str(meta.get("summary") or info.get("summary") or "").strip()[:4000]
            with db_lock:
                conn = get_db()
                conn.execute(
                    "INSERT INTO books (id, title, author, kind, summary, tags, rating, status, url, notes, file_ext, file_size, file_name, cover_ext, is_public, created_at) "
                    "VALUES (?, ?, ?, 'book', ?, ?, 0, 'done', '', '', ?, ?, ?, ?, 1, ?)",
                    (book_id, title, author, summary, str(meta.get("tags") or ""), ext, written, filename, cover_ext, int(time.time())),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            self.send_json({"ok": True, "item": serialize_book(row, True)})
            return

        if path == "/api/library/create":
            # 不带文件的条目（例如网上的文章链接）
            body = self.read_json_body()
            title = str(body.get("title") or "").strip()[:200]
            if not title:
                self.send_json({"ok": False, "error": "请填写标题"}, 400)
                return
            book_id = f"bk-{int(time.time())}-{uuid.uuid4().hex[:6]}"
            kind = "article" if body.get("kind") == "article" else "book"
            with db_lock:
                conn = get_db()
                conn.execute(
                    "INSERT INTO books (id, title, author, kind, summary, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (book_id, title, str(body.get("author") or "")[:200], kind, str(body.get("summary") or "")[:4000], str(body.get("url") or "")[:500], int(time.time())),
                )
                conn.commit()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            self.send_json({"ok": True, "item": serialize_book(row, True)})
            return

        if path.startswith("/api/library/cover/"):
            book_id = os.path.basename(path)
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_COVER_BYTES:
                self.send_json({"ok": False, "error": "封面图片过大（上限 15MB）"}, 400)
                return
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT id, cover_ext FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            if not row:
                self.send_json({"ok": False, "error": "条目不存在"}, 404)
                return
            ctype = (self.headers.get("Content-Type") or "").lower()
            src_ext = ".png" if "png" in ctype else ".webp" if "webp" in ctype else ".jpg"
            tmp = os.path.join(COVER_DIR, f"{book_id}.src{src_ext}")
            self.save_stream_to_file(tmp, length)
            cover_ext = convert_cover(tmp, book_id)
            safe_remove(tmp)
            if not cover_ext:
                self.send_json({"ok": False, "error": "无法识别这张图片"}, 400)
                return
            with db_lock:
                conn = get_db()
                conn.execute("UPDATE books SET cover_ext = ? WHERE id = ?", (cover_ext, book_id))
                conn.commit()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            self.send_json({"ok": True, "item": serialize_book(row, True)})
            return

        if path == "/api/library/update":
            body = self.read_json_body()
            book_id = str(body.get("id") or "")
            fields = {
                "title": (str, 200), "author": (str, 200), "summary": (str, 4000), "notes": (str, 20000),
                "url": (str, 500), "status": (str, 20), "kind": (str, 20),
            }
            sets: List[str] = []
            vals: List[Any] = []
            for key, (_, limit) in fields.items():
                if key in body:
                    sets.append(f"{key} = ?")
                    vals.append(str(body.get(key) or "")[:limit])
            if "tags" in body:
                tags = body.get("tags")
                tag_str = ",".join(str(t).strip() for t in tags) if isinstance(tags, list) else str(tags or "")
                sets.append("tags = ?")
                vals.append(tag_str[:300])
            if "rating" in body:
                sets.append("rating = ?")
                vals.append(max(0, min(5, int(body.get("rating") or 0))))
            if "is_public" in body:
                sets.append("is_public = ?")
                vals.append(1 if body.get("is_public") else 0)
            if not book_id or not sets:
                self.send_json({"ok": False, "error": "没有要更新的内容"}, 400)
                return
            with db_lock:
                conn = get_db()
                conn.execute(f"UPDATE books SET {', '.join(sets)} WHERE id = ?", (*vals, book_id))
                conn.commit()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                conn.close()
            if not row:
                self.send_json({"ok": False, "error": "条目不存在"}, 404)
                return
            self.send_json({"ok": True, "item": serialize_book(row, True)})
            return

        if path == "/api/library/delete":
            body = self.read_json_body()
            book_id = str(body.get("id") or "")
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
                if row:
                    conn.execute("DELETE FROM books WHERE id = ?", (book_id,))
                    conn.commit()
                conn.close()
            if not row:
                self.send_json({"ok": False, "error": "条目不存在"}, 404)
                return
            if row["file_ext"]:
                safe_remove(os.path.join(BOOK_DIR, f"{book_id}{row['file_ext']}"))
            if row["cover_ext"]:
                safe_remove(os.path.join(COVER_DIR, f"{book_id}{row['cover_ext']}"))
            self.send_json({"ok": True})
            return

        if path == "/api/admin/password":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "未授权"}, 401)
                return
            body = self.read_json_body()
            new_pwd = str(body.get("new_password") or "").strip()
            if len(new_pwd) < 4:
                self.send_json({"ok": False, "error": "新口令至少 4 位"}, 400)
                return
            with db_lock:
                conn = get_db()
                conn.execute("INSERT OR REPLACE INTO settings (key, val) VALUES ('admin_pass', ?)", (new_pwd,))
                conn.commit()
                conn.close()
            self.send_json({"ok": True, "token": make_token(new_pwd)})
            return

        if path == "/api/gallery/upload":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_UPLOAD_BYTES:
                self.send_json({"ok": False, "error": "文件大小超出限制（单文件上限 200MB）"}, 400)
                return

            raw_meta = urllib.parse.unquote(self.headers.get("X-Photo-Meta") or "{}")
            try:
                meta = json.loads(raw_meta)
            except Exception:
                meta = {}

            orig_filename = str(meta.get("filename") or "photo.jpg")
            ext = os.path.splitext(orig_filename)[1].lower()
            if ext not in ALLOWED_MEDIA_EXTS:
                self.send_json({"ok": False, "error": f"不支持的文件格式：{ext or '未知'}"}, 400)
                return

            photo_id = f"ph-{int(time.time())}-{uuid.uuid4().hex[:6]}"
            save_path = os.path.join(ORIG_DIR, f"{photo_id}{ext}")
            written = self.save_stream_to_file(save_path, length)
            exif = parse_exif_from_file(save_path)
            width, height, thumb_url, preview_url = process_uploaded_photo(save_path, photo_id)
            aspect = round(width / max(height, 1), 4)

            is_raw_file = ext in RAW_EXTS
            original_ext = "" if is_raw_file else ext
            original_size = 0 if is_raw_file else written
            raw_ext = ext if is_raw_file else ""
            raw_size = written if is_raw_file else 0

            title = str(meta.get("title") or os.path.splitext(orig_filename)[0] or "未命名作品").strip()
            story = str(meta.get("story") or "").strip()
            category = str(meta.get("category") or "cloud").strip()
            location = str(meta.get("location") or "").strip()
            camera = str(meta.get("camera") or exif.get("camera") or "").strip()
            lens = str(meta.get("lens") or exif.get("lens") or "").strip()
            focal = str(meta.get("focal") or exif.get("focal") or "").strip()
            aperture = str(meta.get("aperture") or exif.get("aperture") or "").strip()
            shutter = str(meta.get("shutter") or exif.get("shutter") or "").strip()
            iso = str(meta.get("iso") or exif.get("iso") or "").strip()
            taken_at = str(meta.get("taken_at") or exif.get("taken_at") or time.strftime("%Y-%m-%d %H:%M")).strip()
            is_public = 1 if meta.get("is_public", True) else 0
            is_wallpaper = 1 if meta.get("is_wallpaper", aspect >= 1.2) else 0
            is_pinned = 1 if meta.get("is_pinned", False) else 0

            with db_lock:
                conn = get_db()
                if is_pinned:
                    conn.execute("UPDATE photos SET is_pinned = 0")
                conn.execute(
                    """
                    INSERT INTO photos (
                        id, title, story, category, location, width, height, aspect,
                        thumb_url, preview_url, original_ext, original_size, raw_ext, raw_size,
                        camera, lens, focal, aperture, shutter, iso, taken_at,
                        is_public, is_wallpaper, is_pinned, is_sample, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
                    """,
                    (
                        photo_id, title, story, category, location, width, height, aspect,
                        thumb_url, preview_url, original_ext, original_size, raw_ext, raw_size,
                        camera, lens, focal, aperture, shutter, iso, taken_at,
                        is_public, is_wallpaper, is_pinned, int(time.time()),
                    ),
                )
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                conn.commit()
                conn.close()
            self.send_json({"ok": True, "photo": serialize_photo(row)})
            return

        if path == "/api/gallery/attach":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > MAX_UPLOAD_BYTES:
                self.send_json({"ok": False, "error": "文件大小超出限制（单文件上限 200MB）"}, 400)
                return
            raw_meta = urllib.parse.unquote(self.headers.get("X-Photo-Meta") or "{}")
            try:
                meta = json.loads(raw_meta)
            except Exception:
                meta = {}
            photo_id = str(meta.get("id") or "").strip()
            filename = str(meta.get("filename") or "").strip()
            ext = os.path.splitext(filename)[1].lower()
            if not photo_id or ext not in ALLOWED_MEDIA_EXTS:
                self.send_json({"ok": False, "error": "缺少作品 ID 或不支持的文件格式"}, 400)
                return

            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                conn.close()
            if not row:
                self.send_json({"ok": False, "error": "未找到对应作品"}, 404)
                return

            is_raw_file = ext in RAW_EXTS
            target_allowed = RAW_EXTS if is_raw_file else IMAGE_EXTS
            ext_col = "raw_ext" if is_raw_file else "original_ext"
            size_col = "raw_size" if is_raw_file else "original_size"

            # 若之前该槽位已有不同扩展名文件，先定位以便新文件落盘后清理
            old_path, _ = resolve_media_path(photo_id, str(row[ext_col] or ""), target_allowed)
            save_path = os.path.join(ORIG_DIR, f"{photo_id}{ext}")
            written = self.save_stream_to_file(save_path, length)
            if old_path and os.path.abspath(old_path) != os.path.abspath(save_path):
                safe_remove(old_path)

            # 若请求重绘 WebP 或是非内置展品传入高分图像，更新预览并尝试补全缺失的 EXIF
            refresh_preview = bool(meta.get("refresh_preview"))
            extra_updates: Dict[str, Any] = {ext_col: ext, size_col: written}
            if refresh_preview or (not row["is_sample"] and not is_raw_file):
                w, h, thumb_url, preview_url = process_uploaded_photo(save_path, photo_id)
                extra_updates["width"] = w
                extra_updates["height"] = h
                extra_updates["aspect"] = round(w / max(h, 1), 4)
                extra_updates["thumb_url"] = thumb_url
                extra_updates["preview_url"] = preview_url

            exif = parse_exif_from_file(save_path)
            for k in ("camera", "lens", "focal", "aperture", "shutter", "iso", "taken_at"):
                if not str(row[k] or "").strip() and exif.get(k):
                    extra_updates[k] = exif[k]

            set_clause = ", ".join(f"{k} = ?" for k in extra_updates)
            vals = list(extra_updates.values()) + [photo_id]
            with db_lock:
                conn = get_db()
                conn.execute(f"UPDATE photos SET {set_clause} WHERE id = ?", vals)
                updated_row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                conn.commit()
                conn.close()
            self.send_json({"ok": True, "photo": serialize_photo(updated_row)})
            return

        if path == "/api/gallery/update":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            body = self.read_json_body()
            photo_id = str(body.get("id") or "").strip()
            if not photo_id:
                self.send_json({"ok": False, "error": "缺少照片 ID"}, 400)
                return
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                if not row:
                    conn.close()
                    self.send_json({"ok": False, "error": "未找到该照片"}, 404)
                    return
                cur = dict(row)
                if "is_pinned" in body and body["is_pinned"]:
                    conn.execute("UPDATE photos SET is_pinned = 0")
                fields = [
                    "title", "story", "category", "location",
                    "camera", "lens", "focal", "aperture", "shutter", "iso", "taken_at",
                    "is_public", "is_wallpaper", "is_pinned", "lat", "lng",
                ]
                for f in fields:
                    if f in body:
                        val = body[f]
                        if f in ("is_public", "is_wallpaper", "is_pinned"):
                            cur[f] = 1 if val else 0
                        elif f in ("lat", "lng"):
                            try:
                                cur[f] = float(val) if val not in (None, "") else None
                            except (TypeError, ValueError):
                                cur[f] = None
                        else:
                            cur[f] = str(val).strip()
                conn.execute(
                    """
                    UPDATE photos SET
                        title = ?, story = ?, category = ?, location = ?,
                        camera = ?, lens = ?, focal = ?, aperture = ?, shutter = ?, iso = ?, taken_at = ?,
                        is_public = ?, is_wallpaper = ?, is_pinned = ?, lat = ?, lng = ?
                    WHERE id = ?
                    """,
                    (
                        cur["title"], cur["story"], cur["category"], cur["location"],
                        cur["camera"], cur["lens"], cur["focal"], cur["aperture"], cur["shutter"], cur["iso"], cur["taken_at"],
                        cur["is_public"], cur["is_wallpaper"], cur["is_pinned"], cur.get("lat"), cur.get("lng"), photo_id,
                    ),
                )
                updated = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                conn.commit()
                conn.close()
            self.send_json({"ok": True, "photo": serialize_photo(updated)})
            return

        if path == "/api/profile":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            body = self.read_json_body()
            current = get_setting_json("author_profile", {})
            if not isinstance(current, dict):
                current = {}
            limits = {
                "name": 40,
                "english_name": 48,
                "role": 80,
                "cities": 60,
                "status": 80,
                "bio": 600,
            }
            for field, max_len in limits.items():
                if field in body:
                    val = str(body.get(field) or "").strip()[:max_len]
                    current[field] = val or DEFAULT_AUTHOR_PROFILE[field]
            set_setting_json("author_profile", current)
            self.send_json({"ok": True, "profile": get_author_profile_payload()})
            return

        if path == "/api/profile/avatar":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > 10 * 1024 * 1024:
                self.send_json({"ok": False, "error": "头像文件大小需在 10MB 以内"}, 400)
                return
            raw = self.rfile.read(length)
            ext = detect_avatar_ext(raw)
            if not ext:
                self.send_json({"ok": False, "error": "仅支持 JPG / PNG / WebP 图片"}, 400)
                return
            os.makedirs(PROFILE_DIR, exist_ok=True)
            for old_ext in (".webp", ".jpg", ".png"):
                safe_remove(os.path.join(PROFILE_DIR, f"avatar{old_ext}"))
            dst = os.path.join(PROFILE_DIR, f"avatar{ext}")
            with open(dst, "wb") as f:
                f.write(raw)
            self.send_json({"ok": True, "profile": get_author_profile_payload()})
            return

        if path == "/api/gallery/delete":
            if not verify_token(self.headers.get("Authorization")):
                self.send_json({"ok": False, "error": "请先解锁站长管理入口"}, 401)
                return
            body = self.read_json_body()
            photo_id = str(body.get("id") or "").strip()
            with db_lock:
                conn = get_db()
                row = conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone()
                if row:
                    conn.execute("DELETE FROM photos WHERE id = ?", (photo_id,))
                    conn.commit()
                conn.close()
            if row:
                orig_path, _ = resolve_media_path(photo_id, str(row["original_ext"] or ""), IMAGE_EXTS)
                raw_path, _ = resolve_media_path(photo_id, str(row["raw_ext"] or ""), RAW_EXTS)
                safe_remove(orig_path)
                safe_remove(raw_path)
                if not row["is_sample"]:
                    safe_remove(os.path.join(THUMB_DIR, f"{photo_id}.webp"))
                    safe_remove(os.path.join(PREVIEW_DIR, f"{photo_id}.webp"))
            self.send_json({"ok": True})
            return

        self.send_json({"ok": False, "error": "Not found"}, 404)


def main() -> None:
    init_db()
    server = ThreadingHTTPServer((BIND_HOST, BIND_PORT), HubAPIHandler)
    print(f"Hub API listening on {BIND_HOST}:{BIND_PORT}, data dir: {DATA_DIR}", flush=True)
    if not get_admin_password():
        print("WARNING: 未设置站长口令，请设置环境变量 HUB_ADMIN_PASS 后重启（登录后可在后台修改）", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
