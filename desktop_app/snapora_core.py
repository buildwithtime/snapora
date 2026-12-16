"""Core logic for Snapora Desktop (URL extraction, backend management, queue runner)."""

from __future__ import annotations

import csv
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

DEFAULT_STATE_DIR = Path.home() / ".snapora_desktop"

WINDOWS_RESERVED_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}

URL_REGEX = re.compile(r"https?://[^\s<>'\"`]+", re.IGNORECASE)
TRAILING_PUNCT = ".,;:!?)]}\"'"

IG_MEDIA_RE = re.compile(
    r"^/(?:[A-Za-z0-9._]+/)?(p|reel|reels|tv)/([A-Za-z0-9_-]{3,40})(?:/|$)",
    re.IGNORECASE,
)
REDGIFS_ID_RE = re.compile(r"^/(?:watch|ifr)/([A-Za-z0-9_-]{3,80})(?:/|$)", re.IGNORECASE)
PIN_ID_RE = re.compile(r"^/pin/(\d+)(?:/|$)", re.IGNORECASE)

QUALITY_LABELS = {
    "hd": "HD Best (Default)",
    "sd": "SD Mobile",
    "silent": "Silent HD",
    "gif": "Animated GIF",
    "poster": "Cover Image",
}

STRIP_QUERY_PARAMS = {
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "igsh",
    "igshid",
    "from",
    "knvt",
    "lqvp",
    "dmpr",
    "cnvx",
}


@dataclass
class ParsedLink:
    """Represents a deduplicated URL queued for resolution."""

    index: int
    raw_url: str
    canonical_url: str
    dedupe_key: str
    platform: str
    item_id: str
    status: str = "pending"
    files_saved: int = 0
    note: str = ""
    error_code: str = ""
    saved_files: list[str] = field(default_factory=list)
    bytes_saved: int = 0


@dataclass
class DesktopSettings:
    """Persisted user preferences across Snapora Desktop launches."""

    mode: str = "local"
    custom_url: str = "http://127.0.0.1:3001"
    output_dir: str = ""
    platform_filter: str = "all"
    quality: str = "hd"
    delay_seconds: float = 1.8
    subfolder_per_platform: bool = False
    skip_existing: bool = True
    check_internet: bool = True
    track_history: bool = True
    auto_save_reports: bool = True


@dataclass
class QueueStats:
    """Live throughput, downloaded bytes, ETA, and connectivity state."""

    total: int = 0
    processed: int = 0
    completed: int = 0
    files_saved: int = 0
    bytes_downloaded: int = 0
    speed_bps: float = 0.0
    eta_seconds: Optional[float] = None
    offline_paused: bool = False
    ignored_same_path: int = 0
    moved_missing: int = 0


@dataclass
class BatchCompletionSummary:
    """Final run summary including already-downloaded link classifications."""

    stopped_early: bool
    same_path_ignored: list[ParsedLink] = field(default_factory=list)
    moved_or_missing: list[ParsedLink] = field(default_factory=list)
    bytes_downloaded: int = 0
    files_saved: int = 0


@dataclass
class ExtractionSummary:
    """Summary returned after parsing links from text or .txt files."""

    links: list[ParsedLink]
    raw_count: int
    duplicate_count: int
    unsupported_count: int


@dataclass
class DownloadTarget:
    """Resolved downloadable media item ready to fetch from /api/download."""

    url: str
    filename: str
    expected_type: str  # "image" | "video"
    quality: str = ""
    label: str = ""


class SnaporaApiError(Exception):
    """Raised when /api/resolve or /api/download returns an error response."""

    def __init__(
        self,
        code: str,
        message: str,
        status_code: int = 0,
        retry_after: Optional[int] = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code
        self.retry_after = retry_after


def sanitize_filename(name: str, fallback: str = "snapora_media.bin") -> str:
    """Sanitize a filename safely for Windows/POSIX filesystems."""
    clean = re.sub(r'[\\/:*?"<>|]+', "_", (name or "").strip())
    clean = clean.strip(". ")
    return clean or fallback


def classify_and_canonicalize(raw_url: str) -> Optional[tuple[str, str, str, str]]:
    """Return (platform, item_id, canonical_url, dedupe_key) or None if unsupported."""
    cleaned = raw_url.strip().rstrip(TRAILING_PUNCT)
    try:
        parsed = urllib.parse.urlparse(cleaned)
    except ValueError:
        return None

    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None

    host = parsed.netloc.lower().split(":")[0]
    path = parsed.path or "/"

    if host in ("instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am"):
        match = IG_MEDIA_RE.match(path)
        if not match:
            return None
        kind = match.group(1).lower()
        shortcode = match.group(2)
        norm_kind = "reel" if kind in ("reel", "reels") else kind
        canonical = f"https://www.instagram.com/{norm_kind}/{shortcode}/"
        return ("instagram", shortcode, canonical, f"instagram:{shortcode}")

    if host.endswith("redgifs.com") or host == "gifdeliverynetwork.com":
        match = REDGIFS_ID_RE.match(path)
        if match:
            gif_id = match.group(1).lower()
            canonical = f"https://www.redgifs.com/watch/{gif_id}"
            return ("redgifs", gif_id, canonical, f"redgifs:{gif_id}")
        parts = [p for p in path.split("/") if p]
        if host == "gifdeliverynetwork.com" and parts:
            gif_id = parts[0].lower()
            return ("redgifs", gif_id, f"https://www.redgifs.com/watch/{gif_id}", f"redgifs:{gif_id}")
        return None

    if "pinterest." in host or host == "pin.it":
        match = PIN_ID_RE.match(path)
        pin_id = match.group(1) if match else path.strip("/") or host
        canonical = f"https://{host}{path}"
        return ("pinterest", pin_id, canonical, f"pinterest:{pin_id}")

    if "tiktok.com" in host:
        parts = [p for p in path.split("/") if p]
        item_id = parts[-1] if parts else host
        return ("tiktok", item_id, cleaned.split("?")[0], f"tiktok:{host}:{path}")

    if "youtube.com" in host or host == "youtu.be":
        qs = urllib.parse.parse_qs(parsed.query)
        vid = qs.get("v", [None])[0]
        if not vid:
            parts = [p for p in path.split("/") if p]
            vid = parts[-1] if parts else host
        return ("youtube", vid, cleaned, f"youtube:{vid}")

    return None


def extract_links_from_text(
    text: str,
    platform_filter: str = "all",
) -> ExtractionSummary:
    """Extract, classify, and deduplicate supported media URLs from raw text."""
    candidates = URL_REGEX.findall(text or "")
    seen: set[str] = set()
    links: list[ParsedLink] = []
    duplicate_count = 0
    unsupported_count = 0

    for raw in candidates:
        classified = classify_and_canonicalize(raw)
        if not classified:
            unsupported_count += 1
            continue
        platform, item_id, canonical, dedupe_key = classified
        if platform_filter != "all" and platform != platform_filter:
            continue
        if dedupe_key in seen:
            duplicate_count += 1
            continue
        seen.add(dedupe_key)
        links.append(
            ParsedLink(
                index=len(links) + 1,
                raw_url=raw.strip().rstrip(TRAILING_PUNCT),
                canonical_url=canonical,
                dedupe_key=dedupe_key,
                platform=platform,
                item_id=item_id,
            )
        )

    return ExtractionSummary(
        links=links,
        raw_count=len(candidates),
        duplicate_count=duplicate_count,
        unsupported_count=unsupported_count,
    )


def filter_links(
    links: Iterable[ParsedLink],
    *,
    status_filter: str = "all",
    platform_filter: str = "all",
    search_query: str = "",
) -> list[ParsedLink]:
    """Filter extracted links by status, platform, and case-insensitive keyword."""
    query = (search_query or "").strip().lower()
    st_filter = (status_filter or "all").strip().lower()
    pl_filter = (platform_filter or "all").strip().lower()
    matched: list[ParsedLink] = []
    for item in links:
        if st_filter != "all" and item.status.lower() != st_filter:
            continue
        if pl_filter != "all" and item.platform.lower() != pl_filter:
            continue
        if query:
            haystack = f"{item.canonical_url} {item.note} {item.item_id} {item.error_code}".lower()
            if query not in haystack:
                continue
        matched.append(item)
    return matched


def sanitize_component(raw: Optional[str], fallback: str = "unknown") -> str:
    """Sanitize a filename component (username or shortcode), matching web rules."""
    if not raw or not isinstance(raw, str):
        return fallback
    clean = raw.strip().lstrip("@")
    clean = re.sub(r'[/\\?%*:|"<>]', "_", clean)
    clean = re.sub(r"[\x00-\x1f\x7f]", "", clean)
    clean = re.sub(r"\.{2,}", ".", clean)
    clean = re.sub(r"_+", "_", clean)
    clean = clean.strip(".\t\r\n _-")
    if not clean:
        return fallback
    if clean.upper() in WINDOWS_RESERVED_NAMES:
        clean = f"snapora_{clean}"
    return clean


def parse_valid_datetime(value: object) -> Optional[datetime]:
    """Parse epoch seconds/ms or ISO timestamp into UTC datetime if within 2005..2099."""
    if value is None or value == "" or isinstance(value, bool):
        return None
    dt: Optional[datetime] = None
    try:
        if isinstance(value, (int, float)):
            if value <= 0:
                return None
            sec = value if value < 1e11 else value / 1000.0
            dt = datetime.fromtimestamp(sec, tz=timezone.utc)
        elif isinstance(value, str):
            trimmed = value.strip()
            if trimmed.isdigit():
                num = int(trimmed)
                sec = num if num < 1e11 else num / 1000.0
                dt = datetime.fromtimestamp(sec, tz=timezone.utc)
            else:
                iso = trimmed[:-1] + "+00:00" if trimmed.endswith("Z") else trimmed
                dt = datetime.fromisoformat(iso)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                else:
                    dt = dt.astimezone(timezone.utc)
    except (ValueError, OSError, OverflowError):
        return None
    if dt is None or dt.year < 2005 or dt.year > 2099:
        return None
    return dt


def derive_media_extension(
    media_type: Optional[str] = None,
    original_filename: Optional[str] = None,
) -> str:
    """Derive canonical media extension matching Snapora frontend rules."""
    if media_type:
        lower = media_type.lower()
        if lower == "video" or "mp4" in lower or "video/" in lower:
            return "mp4"
        if "gif" in lower:
            return "gif"
        if "webp" in lower:
            return "webp"
        if "png" in lower:
            return "png"
        if lower == "image" or "jpeg" in lower or "jpg" in lower or "image/" in lower:
            return "jpg"
    if original_filename:
        m = re.search(r"\.([a-zA-Z0-9]+)$", original_filename)
        if m:
            ext = m.group(1).lower()
            if ext in ("jpg", "jpeg", "png", "webp", "gif", "mp4"):
                return "jpg" if ext == "jpeg" else ext
    return "jpg"


def generate_standard_filename(
    *,
    username: Optional[str],
    shortcode: Optional[str],
    taken_at: object = None,
    downloaded_at: Optional[datetime] = None,
    slide_number: Optional[int] = None,
    is_carousel: bool = False,
    media_type: Optional[str] = None,
    original_filename: Optional[str] = None,
) -> str:
    """Generate {username}_{YYYY-MM-DD}_{shortcode}[_slide-NN].{ext} matching Web UI."""
    clean_user = sanitize_component(username, "instagram_user")
    clean_code = sanitize_component(shortcode, "post")
    ext = derive_media_extension(media_type, original_filename)

    slide_suffix = ""
    if slide_number is not None:
        slide_suffix = f"_slide-{max(1, int(slide_number)):02d}"
    elif is_carousel:
        slide_suffix = "_slide-01"

    pub_dt = parse_valid_datetime(taken_at)
    if pub_dt is not None:
        date_str = pub_dt.strftime("%Y-%m-%d")
        return f"{clean_user}_{date_str}_{clean_code}{slide_suffix}.{ext}"

    local_dt = downloaded_at or datetime.now()
    dl_str = local_dt.strftime("%Y-%m-%d_%H%M%S")
    return f"{clean_user}_downloaded_{dl_str}_{clean_code}{slide_suffix}.{ext}"


def _dedupe_in_batch(candidate: str, used: set[str]) -> str:
    if candidate not in used:
        used.add(candidate)
        return candidate
    p = Path(candidate)
    counter = 1
    while True:
        alt = f"{p.stem}_{counter}{p.suffix}"
        if alt not in used:
            used.add(alt)
            return alt
        counter += 1


def _is_instagram_resolve(resolve_data: dict, items: list[dict]) -> bool:
    provider = (resolve_data.get("provider") or "").lower()
    canonical = (resolve_data.get("canonicalUrl") or "").lower()
    if provider in ("public", "authorized", "oembed", "mock"):
        return True
    if "instagram.com" in canonical or "instagr.am" in canonical:
        return True
    return any((item.get("platform") or "").lower() == "instagram" for item in items)


def pick_media_targets(resolve_data: dict, quality_preference: str = "hd") -> list[DownloadTarget]:
    """Select downloadable media items from /api/resolve output honoring quality preference."""
    carousel_items = resolve_data.get("carouselItems") or []
    items = carousel_items or resolve_data.get("media") or []
    is_instagram = _is_instagram_resolve(resolve_data, items)
    is_carousel = bool(carousel_items) or len(items) > 1 or any(
        bool(item.get("carouselPosition")) for item in items
    )
    author = resolve_data.get("author") or (resolve_data.get("preview") or {}).get("authorName")
    shortcode = resolve_data.get("shortcode")
    post_taken_at = resolve_data.get("takenAt")
    used_names: set[str] = set()
    targets: list[DownloadTarget] = []

    for idx, item in enumerate(items, start=1):
        resolutions = item.get("resolutions") or []
        chosen: Optional[dict] = None

        if resolutions:
            for opt in resolutions:
                if (opt.get("quality") or "").lower() == quality_preference.lower():
                    chosen = opt
                    break
            if not chosen:
                for opt in resolutions:
                    if opt.get("isDefault"):
                        chosen = opt
                        break
            if not chosen:
                chosen = resolutions[0]

        media_url = chosen.get("url") if chosen else item.get("url")
        if not media_url:
            continue
        if not chosen and item.get("downloadable") is False:
            continue

        expected_type = (chosen.get("type") if chosen else item.get("type")) or "video"
        if expected_type not in ("image", "video"):
            expected_type = "video"

        default_ext = "mp4" if expected_type == "video" else "jpg"
        fallback_name = f"snapora_{idx}.{default_ext}"
        raw_name = (chosen.get("filename") if chosen else None) or item.get("filename") or fallback_name

        if is_instagram and not chosen:
            car_pos = item.get("carouselPosition") or {}
            slide_num = car_pos.get("index") or (idx if is_carousel else None)
            candidate_name = generate_standard_filename(
                username=author,
                shortcode=shortcode or item.get("postId"),
                taken_at=item.get("takenAt") or post_taken_at,
                slide_number=slide_num,
                is_carousel=is_carousel,
                media_type=expected_type,
                original_filename=raw_name,
            )
            final_name = _dedupe_in_batch(sanitize_filename(candidate_name, fallback_name), used_names)
        else:
            final_name = _dedupe_in_batch(sanitize_filename(raw_name, fallback_name), used_names)

        targets.append(
            DownloadTarget(
                url=media_url,
                filename=final_name,
                expected_type=expected_type,
                quality=(chosen.get("quality") if chosen else "") or "",
                label=(chosen.get("label") if chosen else "") or "",
            )
        )

    return targets


def _parse_json_response(raw_bytes: bytes) -> dict:
    try:
        return json.loads(raw_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SnaporaApiError("INVALID_RESPONSE", f"Malformed JSON from backend: {exc}") from exc


def _post_json(
    api_base: str,
    route_path: str,
    payload_dict: dict[str, Any],
    timeout_sec: float = 25.0,
) -> dict:
    """Send JSON POST request to Snapora backend and parse errors uniformly."""
    endpoint = f"{api_base.rstrip('/')}{route_path}"
    payload = json.dumps(payload_dict).encode("utf-8")
    req = urllib.request.Request(
        endpoint,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return _parse_json_response(resp.read())
    except urllib.error.HTTPError as err:
        body = _parse_json_response(err.read()) if err.fp else {}
        err_obj = body.get("error") if isinstance(body, dict) else None
        code = (err_obj or {}).get("code") or f"HTTP_{err.code}"
        msg = (err_obj or {}).get("message") or str(err)
        retry_after = (err_obj or {}).get("retryAfterSeconds")
        if retry_after is None:
            ra_hdr = err.headers.get("Retry-After") if err.headers else None
            if ra_hdr and ra_hdr.isdigit():
                retry_after = int(ra_hdr)
        raise SnaporaApiError(code, msg, status_code=err.code, retry_after=retry_after) from err
    except urllib.error.URLError as err:
        raise SnaporaApiError("CONNECTION_FAILED", f"Cannot reach Snapora backend: {err.reason}") from err


def resolve_url(
    api_base: str,
    target_url: str,
    timeout_sec: float = 25.0,
) -> dict:
    """Call POST /api/resolve and return parsed JSON response or raise SnaporaApiError."""
    return _post_json(api_base, "/api/resolve", {"url": target_url}, timeout_sec=timeout_sec)


def discover_profile(
    api_base: str,
    url_or_username: str,
    cursor: Optional[str] = None,
    timeout_sec: float = 25.0,
) -> dict:
    """Call POST /api/profile/discover for public creator profile items."""
    body: dict[str, Any] = {"url": url_or_username}
    if cursor:
        body["cursor"] = cursor
    return _post_json(api_base, "/api/profile/discover", body, timeout_sec=timeout_sec)


def merge_links(
    existing_links: Iterable[ParsedLink],
    new_urls: Iterable[str],
    platform_filter: str = "all",
) -> tuple[list[ParsedLink], int]:
    """Append deduplicated supported URLs onto existing links, returning (updated_links, added_count)."""
    merged = list(existing_links)
    seen = {item.dedupe_key for item in merged}
    added = 0
    for raw in new_urls:
        classified = classify_and_canonicalize(raw)
        if not classified:
            continue
        platform, item_id, canonical, dedupe_key = classified
        if platform_filter != "all" and platform != platform_filter:
            continue
        if dedupe_key in seen:
            continue
        seen.add(dedupe_key)
        merged.append(
            ParsedLink(
                index=len(merged) + 1,
                raw_url=raw.strip().rstrip(TRAILING_PUNCT),
                canonical_url=canonical,
                dedupe_key=dedupe_key,
                platform=platform,
                item_id=item_id,
            )
        )
        added += 1
    return (merged, added)


def _dedupe_output_path(dest: Path) -> Path:
    if not dest.exists():
        return dest
    stem = dest.stem
    suffix = dest.suffix
    counter = 1
    while True:
        candidate = dest.with_name(f"{stem}_{counter}{suffix}")
        if not candidate.exists():
            return candidate
        counter += 1


def _read_json_safe(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return default


def _write_json_atomic(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


def format_bytes(num_bytes: float) -> str:
    """Format byte counts cleanly (B, KB, MB, GB)."""
    size = max(0.0, float(num_bytes))
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024.0 or unit == "GB":
            return f"{int(size)} B" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024.0
    return f"{size:.1f} GB"


def format_duration(seconds: Optional[float]) -> str:
    """Format ETA seconds into human-readable compact string."""
    if seconds is None or seconds < 0:
        return "--"
    secs = int(round(seconds))
    if secs < 60:
        return f"~{secs}s"
    mins, rem = divmod(secs, 60)
    if mins < 60:
        return f"~{mins}m {rem:02d}s"
    hours, rem_m = divmod(mins, 60)
    return f"~{hours}h {rem_m:02d}m"


def load_settings(state_dir: Path = DEFAULT_STATE_DIR) -> DesktopSettings:
    raw = _read_json_safe(Path(state_dir) / "settings.json", {})
    if not isinstance(raw, dict):
        return DesktopSettings()
    defaults = DesktopSettings()
    return DesktopSettings(
        mode=str(raw.get("mode") or defaults.mode),
        custom_url=str(raw.get("custom_url") or defaults.custom_url),
        output_dir=str(raw.get("output_dir") or defaults.output_dir),
        platform_filter=str(raw.get("platform_filter") or defaults.platform_filter),
        quality=str(raw.get("quality") or defaults.quality),
        delay_seconds=float(raw.get("delay_seconds", defaults.delay_seconds)),
        subfolder_per_platform=bool(raw.get("subfolder_per_platform", defaults.subfolder_per_platform)),
        skip_existing=bool(raw.get("skip_existing", defaults.skip_existing)),
        check_internet=bool(raw.get("check_internet", defaults.check_internet)),
        track_history=bool(raw.get("track_history", defaults.track_history)),
        auto_save_reports=bool(raw.get("auto_save_reports", defaults.auto_save_reports)),
    )


def auto_save_batch_reports(
    links: Iterable[ParsedLink],
    output_dir: Path,
    *,
    reports_dir: Optional[Path] = None,
    now: Optional[datetime] = None,
) -> dict[str, Path]:
    """Write CSV summary report and skipped-links .txt file into _snapora_reports."""
    items = list(links)
    if not items:
        return {}
    ts = (now or datetime.now()).strftime("%Y%m%d_%H%M%S")
    target_dir = Path(reports_dir) if reports_dir else Path(output_dir) / "_snapora_reports"
    target_dir.mkdir(parents=True, exist_ok=True)

    saved: dict[str, Path] = {}
    csv_path = target_dir / f"snapora_report_{ts}.csv"
    with open(csv_path, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "index",
                "platform",
                "item_id",
                "status",
                "files_saved",
                "bytes_saved",
                "error_code",
                "note",
                "canonical_url",
                "saved_files",
            ]
        )
        for item in items:
            writer.writerow(
                [
                    item.index,
                    item.platform,
                    item.item_id,
                    item.status,
                    item.files_saved,
                    item.bytes_saved,
                    item.error_code,
                    item.note,
                    item.canonical_url,
                    "; ".join(item.saved_files),
                ]
            )
    saved["csv"] = csv_path

    skipped = [x for x in items if x.status != "completed"]
    if skipped:
        skipped_path = target_dir / f"snapora_skipped_{ts}.txt"
        skipped_path.write_text("\n".join(x.canonical_url for x in skipped) + "\n", encoding="utf-8")
        saved["skipped_txt"] = skipped_path

    return saved


def save_settings(settings: DesktopSettings, state_dir: Path = DEFAULT_STATE_DIR) -> None:
    _write_json_atomic(Path(state_dir) / "settings.json", asdict(settings))


def save_session_ledger(links: Iterable[ParsedLink], state_dir: Path = DEFAULT_STATE_DIR) -> None:
    payload = [asdict(link) for link in links]
    _write_json_atomic(Path(state_dir) / "session_ledger.json", payload)


def load_session_ledger(state_dir: Path = DEFAULT_STATE_DIR) -> list[ParsedLink]:
    raw = _read_json_safe(Path(state_dir) / "session_ledger.json", [])
    if not isinstance(raw, list):
        return []
    restored: list[ParsedLink] = []
    for idx, entry in enumerate(raw, start=1):
        if not isinstance(entry, dict) or not entry.get("canonical_url"):
            continue
        status = str(entry.get("status") or "pending")
        if status == "processing":
            status = "pending"
        restored.append(
            ParsedLink(
                index=int(entry.get("index") or idx),
                raw_url=str(entry.get("raw_url") or entry["canonical_url"]),
                canonical_url=str(entry["canonical_url"]),
                dedupe_key=str(entry.get("dedupe_key") or entry["canonical_url"]),
                platform=str(entry.get("platform") or "unknown"),
                item_id=str(entry.get("item_id") or ""),
                status=status,
                files_saved=int(entry.get("files_saved") or 0),
                note=str(entry.get("note") or ""),
                error_code=str(entry.get("error_code") or ""),
                saved_files=[str(x) for x in (entry.get("saved_files") or [])],
                bytes_saved=int(entry.get("bytes_saved") or 0),
            )
        )
    return restored


def clear_session_ledger(state_dir: Path = DEFAULT_STATE_DIR) -> None:
    path = Path(state_dir) / "session_ledger.json"
    if path.exists():
        path.unlink(missing_ok=True)


class DownloadHistoryStore:
    """Persistent registry of previously downloaded links and their saved filenames."""

    def __init__(self, state_dir: Path = DEFAULT_STATE_DIR) -> None:
        self.path = Path(state_dir) / "download_history.json"
        self._lock = threading.Lock()
        raw = _read_json_safe(self.path, {})
        self.entries: dict[str, dict[str, Any]] = raw if isinstance(raw, dict) else {}

    def classify_link(self, dedupe_key: str, dest_dir: Path) -> str:
        """Return 'new', 'present_same_path', or 'missing_from_path'."""
        with self._lock:
            entry = self.entries.get(dedupe_key)
        if not isinstance(entry, dict):
            return "new"
        files = entry.get("files") or []
        if not files:
            return "new"
        target_dir = Path(dest_dir)
        all_present = all((target_dir / name).is_file() and (target_dir / name).stat().st_size > 0 for name in files)
        return "present_same_path" if all_present else "missing_from_path"

    def get_recorded_files(self, dedupe_key: str) -> list[str]:
        with self._lock:
            entry = self.entries.get(dedupe_key) or {}
            return [str(f) for f in (entry.get("files") or [])]

    def record_download(
        self,
        link: ParsedLink,
        dest_dir: Path,
        saved_paths: list[Path],
        total_bytes: int,
    ) -> None:
        if not saved_paths:
            return
        with self._lock:
            self.entries[link.dedupe_key] = {
                "canonical_url": link.canonical_url,
                "platform": link.platform,
                "item_id": link.item_id,
                "saved_dir": str(Path(dest_dir)),
                "files": [p.name for p in saved_paths],
                "total_bytes": int(total_bytes),
                "downloaded_at": datetime.now(tz=timezone.utc).isoformat(),
            }
            _write_json_atomic(self.path, self.entries)

    def clear(self) -> None:
        with self._lock:
            self.entries.clear()
            if self.path.exists():
                self.path.unlink(missing_ok=True)


def check_internet_connectivity(timeout_sec: float = 2.5) -> bool:
    """Fast TCP probe checking external internet reachability."""
    for host, port in (("1.1.1.1", 443), ("8.8.8.8", 443), ("dns.google", 443)):
        try:
            with socket.create_connection((host, port), timeout=timeout_sec):
                return True
        except OSError:
            continue
    return False


def download_media_target(
    api_base: str,
    target: DownloadTarget,
    output_dir: Path,
    skip_existing: bool = True,
    timeout_sec: float = 120.0,
    bytes_out: Optional[list[int]] = None,
) -> tuple[Path, bool]:
    """Stream media via /api/download atomically to disk. Returns (path, was_skipped)."""
    output_dir.mkdir(parents=True, exist_ok=True)
    final_path = output_dir / sanitize_filename(target.filename)

    if final_path.exists() and final_path.stat().st_size > 0:
        if skip_existing:
            if bytes_out is not None:
                bytes_out.append(0)
            return (final_path, True)
        final_path = _dedupe_output_path(final_path)

    query = urllib.parse.urlencode(
        {
            "url": target.url,
            "filename": target.filename,
            "expectedType": target.expected_type,
        }
    )
    endpoint = f"{api_base.rstrip('/')}/api/download?{query}"
    req = urllib.request.Request(endpoint, method="GET")
    part_path = final_path.with_name(f"{final_path.name}.part")
    written = 0

    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            with open(part_path, "wb") as handle:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    handle.write(chunk)
                    written += len(chunk)
        os.replace(part_path, final_path)
        if bytes_out is not None:
            bytes_out.append(written)
        return (final_path, False)
    except urllib.error.HTTPError as err:
        if part_path.exists():
            part_path.unlink(missing_ok=True)
        ra_hdr = err.headers.get("Retry-After") if err.headers else None
        retry_after = int(ra_hdr) if ra_hdr and ra_hdr.isdigit() else None
        raise SnaporaApiError(
            f"DOWNLOAD_HTTP_{err.code}",
            f"Download proxy returned HTTP {err.code}",
            status_code=err.code,
            retry_after=retry_after,
        ) from err
    except Exception as exc:
        if part_path.exists():
            part_path.unlink(missing_ok=True)
        if isinstance(exc, SnaporaApiError):
            raise
        raise SnaporaApiError("DOWNLOAD_FAILED", str(exc)) from exc


def find_free_port(host: str = "127.0.0.1") -> int:
    """Allocate an available ephemeral loopback port."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


class LocalSnaporaBackend:
    """Manages an isolated local Node instance of backend/dist/index.js."""

    def __init__(self, repo_root: Path, host: str = "127.0.0.1") -> None:
        self.repo_root = Path(repo_root)
        self.host = host
        self.port: Optional[int] = None
        self.process: Optional[subprocess.Popen] = None

    @property
    def base_url(self) -> str:
        if not self.port:
            raise RuntimeError("Local backend is not started")
        return f"http://{self.host}:{self.port}"

    def is_running(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def start(self, timeout_sec: float = 15.0) -> str:
        """Start backend/dist/index.js cleanly and wait for /api/health."""
        if self.is_running() and self.check_health():
            return self.base_url

        entry = self.repo_root / "backend" / "dist" / "index.js"
        if not entry.exists():
            raise FileNotFoundError(
                f"Compiled backend not found at {entry}. Run 'npm run build' in the Snapora repo first."
            )

        self.port = find_free_port(self.host)
        env = os.environ.copy()
        env["PORT"] = str(self.port)
        env["HOST"] = self.host
        env["DEFAULT_PROVIDER"] = "public"
        env["NODE_ENV"] = "production"
        env["RATE_LIMIT_MAX"] = "300"
        env["RATE_LIMIT_WINDOW_MS"] = "60000"

        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        self.process = subprocess.Popen(
            ["node", str(entry)],
            cwd=str(self.repo_root),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            creationflags=creationflags,
        )

        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                output = self.process.stdout.read().decode("utf-8", errors="replace") if self.process.stdout else ""
                raise RuntimeError(f"Snapora local backend exited early: {output[:400]}")
            if self.check_health():
                return self.base_url
            time.sleep(0.25)

        self.stop()
        raise TimeoutError(f"Snapora local backend failed health check within {timeout_sec}s")

    def check_health(self, base_url: Optional[str] = None) -> bool:
        target = (base_url or (self.base_url if self.port else "")).rstrip("/")
        if not target:
            return False
        try:
            with urllib.request.urlopen(f"{target}/api/health", timeout=2.0) as resp:
                data = _parse_json_response(resp.read())
                return bool(data.get("ok"))
        except Exception:
            return False

    def stop(self) -> None:
        if self.process is None:
            return
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=4.0)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=2.0)
        if self.process.stdout:
            self.process.stdout.close()
        self.process = None


class QueueRunner:
    """Sequential background worker honoring Pause, Stop, offline auto-resume, history, and ETA."""

    def __init__(
        self,
        api_base: str,
        links: Iterable[ParsedLink],
        output_dir: Path,
        quality_preference: str = "hd",
        delay_seconds: float = 1.8,
        subfolder_per_platform: bool = False,
        skip_existing: bool = True,
        check_internet: bool = True,
        connectivity_fn: Callable[[], bool] = check_internet_connectivity,
        offline_poll_seconds: float = 4.0,
        history_store: Optional[DownloadHistoryStore] = None,
        bypass_history_keys: Optional[Iterable[str]] = None,
        on_item_update: Optional[Callable[[ParsedLink], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
        on_stats: Optional[Callable[[QueueStats], None]] = None,
        on_batch_complete: Optional[Callable[[BatchCompletionSummary], None]] = None,
        on_done: Optional[Callable[[bool], None]] = None,
    ) -> None:
        self.api_base = api_base
        self.links = list(links)
        self.output_dir = Path(output_dir)
        self.quality_preference = quality_preference
        self.delay_seconds = max(0.1, float(delay_seconds))
        self.subfolder_per_platform = subfolder_per_platform
        self.skip_existing = skip_existing
        self.check_internet = check_internet
        self.connectivity_fn = connectivity_fn
        self.offline_poll_seconds = max(0.1, float(offline_poll_seconds))
        self.history_store = history_store
        self.bypass_history_keys = set(bypass_history_keys or [])
        self.on_item_update = on_item_update
        self.on_log = on_log
        self.on_stats = on_stats
        self.on_batch_complete = on_batch_complete
        self.on_done = on_done

        self._stop_event = threading.Event()
        self._pause_event = threading.Event()
        self._pause_event.set()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def pause(self) -> None:
        self._pause_event.clear()

    def resume(self) -> None:
        self._pause_event.set()

    def is_paused(self) -> bool:
        return not self._pause_event.is_set()

    def stop(self) -> None:
        self._stop_event.set()
        self._pause_event.set()

    def _emit_log(self, message: str) -> None:
        if self.on_log:
            self.on_log(message)

    def _emit_item(self, link: ParsedLink) -> None:
        if self.on_item_update:
            self.on_item_update(link)

    def _emit_stats(
        self,
        *,
        processed: int,
        completed: int,
        files_saved: int,
        bytes_downloaded: int,
        active_seconds: float,
        offline_paused: bool,
        ignored_same_path: int,
        moved_missing: int,
    ) -> None:
        if not self.on_stats:
            return
        total = len(self.links)
        speed_bps = (bytes_downloaded / active_seconds) if active_seconds > 0.25 else 0.0
        remaining = max(0, total - processed)
        eta_seconds: Optional[float] = None
        if processed > 0 and remaining > 0 and active_seconds > 0.25:
            eta_seconds = (active_seconds / processed) * remaining
        self.on_stats(
            QueueStats(
                total=total,
                processed=processed,
                completed=completed,
                files_saved=files_saved,
                bytes_downloaded=bytes_downloaded,
                speed_bps=speed_bps,
                eta_seconds=eta_seconds,
                offline_paused=offline_paused,
                ignored_same_path=ignored_same_path,
                moved_missing=moved_missing,
            )
        )

    def _wait_interruptible(self, seconds: float) -> bool:
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if self._stop_event.is_set():
                return False
            self._pause_event.wait(timeout=0.2)
            time.sleep(min(0.2, max(0.0, end - time.monotonic())))
        return not self._stop_event.is_set()

    def _wait_until_online(self, item: ParsedLink, emit_stats_fn: Callable[[bool], None]) -> bool:
        """Pause processing cleanly until internet connectivity returns or stop is requested."""
        if not self.check_internet or self.connectivity_fn():
            return True

        prev_status = item.status
        item.status = "offline"
        item.note = "No internet connection — auto-paused, waiting to reconnect..."
        self._emit_item(item)
        emit_stats_fn(True)
        self._emit_log(f"[{item.index}] No internet detected — auto-paused queue until connection returns.")

        while not self._stop_event.is_set():
            if self._wait_interruptible(self.offline_poll_seconds) is False:
                item.status = prev_status
                return False
            if not self._pause_event.is_set():
                continue
            if self.connectivity_fn():
                item.status = prev_status
                emit_stats_fn(False)
                self._emit_log(f"[{item.index}] Internet connection restored — resuming queue.")
                return True

        item.status = prev_status
        return False

    def _run(self) -> None:
        stopped_early = False
        active_seconds = 0.0
        bytes_downloaded = 0
        same_path_ignored: list[ParsedLink] = []
        moved_or_missing: list[ParsedLink] = []

        done_statuses = {"completed", "login_wall", "preview_only", "failed", "already_downloaded"}

        def current_counts() -> tuple[int, int, int]:
            proc_cnt = sum(1 for x in self.links if x.status in done_statuses)
            comp_cnt = sum(1 for x in self.links if x.status == "completed")
            files_cnt = sum(x.files_saved for x in self.links)
            return proc_cnt, comp_cnt, files_cnt

        def push_stats(offline: bool = False) -> None:
            proc_cnt, comp_cnt, files_cnt = current_counts()
            self._emit_stats(
                processed=proc_cnt,
                completed=comp_cnt,
                files_saved=files_cnt,
                bytes_downloaded=bytes_downloaded,
                active_seconds=active_seconds,
                offline_paused=offline,
                ignored_same_path=len(same_path_ignored),
                moved_missing=len(moved_or_missing),
            )

        push_stats(False)

        for item in self.links:
            if self._stop_event.is_set():
                stopped_early = True
                break

            while not self._pause_event.is_set():
                if self._stop_event.is_set():
                    stopped_early = True
                    break
                time.sleep(0.2)
            if stopped_early:
                break

            if item.status == "completed":
                continue

            dest_dir = self.output_dir / item.platform if self.subfolder_per_platform else self.output_dir

            # Check download history before hitting network
            if self.history_store is not None and item.dedupe_key not in self.bypass_history_keys:
                hist_state = self.history_store.classify_link(item.dedupe_key, dest_dir)
                if hist_state == "present_same_path":
                    recorded = self.history_store.get_recorded_files(item.dedupe_key)
                    item.status = "completed"
                    item.files_saved = len(recorded)
                    item.saved_files = [str(dest_dir / name) for name in recorded]
                    item.note = f"Already saved at current path ({len(recorded)} file(s), ignored)"
                    same_path_ignored.append(item)
                    self._emit_item(item)
                    push_stats(False)
                    self._emit_log(f"[{item.index}] {item.item_id}: already present in save path (ignored)")
                    continue
                if hist_state == "missing_from_path":
                    item.status = "already_downloaded"
                    item.error_code = "MOVED_OR_MISSING_FROM_PATH"
                    item.note = "Already downloaded earlier (not in current save path — review at end)"
                    moved_or_missing.append(item)
                    self._emit_item(item)
                    push_stats(False)
                    self._emit_log(
                        f"[{item.index}] {item.item_id}: downloaded previously, missing from current path (queued for end prompt)"
                    )
                    continue

            # Resolve & download loop (retries automatically if internet drops mid-step)
            while True:
                if not self._wait_until_online(item, push_stats):
                    stopped_early = True
                    break

                step_start = time.monotonic()
                item.status = "processing"
                item.note = "Resolving metadata..."
                item.error_code = ""
                self._emit_item(item)

                resolved: Optional[dict] = None
                network_dropped = False

                try:
                    resolved = resolve_url(self.api_base, item.canonical_url)
                except SnaporaApiError as err:
                    if err.code in ("CONNECTION_FAILED", "NETWORK_ERROR") and self.check_internet and not self.connectivity_fn():
                        network_dropped = True
                    elif err.status_code == 429 or "RATE_LIMIT" in err.code:
                        wait_sec = min(120, max(10, err.retry_after or 30))
                        item.status = "rate_limited"
                        item.error_code = err.code
                        item.note = f"Rate limit hit; cooling down {wait_sec}s..."
                        self._emit_item(item)
                        self._emit_log(f"[{item.index}] {item.item_id}: 429 {err.code}; waiting {wait_sec}s")
                        if not self._wait_interruptible(wait_sec):
                            stopped_early = True
                            break
                        try:
                            resolved = resolve_url(self.api_base, item.canonical_url)
                        except SnaporaApiError as retry_err:
                            item.status = "rate_limited" if retry_err.status_code == 429 else "failed"
                            item.error_code = retry_err.code
                            item.note = retry_err.message[:140]
                            self._emit_item(item)
                            self._emit_log(f"[{item.index}] {item.item_id}: skipped ({retry_err.code})")
                    elif err.code in ("LOGIN_WALL_ENCOUNTERED", "CONTENT_PRIVATE", "PRIVATE_ACCOUNT", "HTTP_403_FORBIDDEN"):
                        item.status = "login_wall"
                        item.error_code = err.code
                        item.note = err.message[:140]
                        self._emit_item(item)
                        self._emit_log(f"[{item.index}] {item.item_id}: skipped ({err.code})")
                    else:
                        item.status = "failed"
                        item.error_code = err.code
                        item.note = err.message[:140]
                        self._emit_item(item)
                        self._emit_log(f"[{item.index}] {item.item_id}: failed ({err.code}: {err.message[:80]})")

                if network_dropped:
                    continue
                if stopped_early:
                    break
                if resolved is None:
                    active_seconds += time.monotonic() - step_start
                    push_stats(False)
                    break

                targets = pick_media_targets(resolved, quality_preference=self.quality_preference)
                if not targets:
                    item.status = "preview_only"
                    item.error_code = "PREVIEW_ONLY"
                    item.note = "Preview-only metadata; no direct downloadable stream."
                    self._emit_item(item)
                    self._emit_log(f"[{item.index}] {item.item_id}: preview only (0 downloadable files)")
                    active_seconds += time.monotonic() - step_start
                    push_stats(False)
                    break

                saved_paths: list[Path] = []
                saved_count = 0
                skipped_existing_count = 0
                item_bytes = 0
                last_label = targets[0].label or targets[0].quality or targets[0].expected_type
                author = resolved.get("author") or (resolved.get("preview") or {}).get("authorName")
                author_tag = f"@{author}, " if author else ""

                try:
                    for slide_idx, target in enumerate(targets, start=1):
                        if self._stop_event.is_set():
                            stopped_early = True
                            break
                        item.note = f"Downloading {slide_idx}/{len(targets)} ({target.quality or target.expected_type})..."
                        self._emit_item(item)
                        chunk_sizes: list[int] = []
                        saved_path, existed = download_media_target(
                            self.api_base,
                            target,
                            dest_dir,
                            skip_existing=self.skip_existing,
                            bytes_out=chunk_sizes,
                        )
                        saved_paths.append(saved_path)
                        written = chunk_sizes[0] if chunk_sizes else 0
                        item_bytes += written
                        bytes_downloaded += written
                        if existed:
                            skipped_existing_count += 1
                        else:
                            saved_count += 1
                        active_seconds += max(0.0, time.monotonic() - step_start)
                        step_start = time.monotonic()
                        push_stats(False)

                    if stopped_early:
                        item.status = "pending"
                        item.note = "Stopped before completing all files"
                        self._emit_item(item)
                        break

                    item.files_saved = saved_count + skipped_existing_count
                    item.saved_files = [str(p) for p in saved_paths]
                    item.bytes_saved += item_bytes
                    item.status = "completed"
                    if skipped_existing_count and not saved_count:
                        item.note = f"Already exists ({skipped_existing_count} file(s)) [{author_tag}{last_label}]"
                    else:
                        size_tag = f", {format_bytes(item_bytes)}" if item_bytes > 0 else ""
                        item.note = f"Saved {saved_count} file(s) [{author_tag}{last_label}{size_tag}]"

                    if self.history_store is not None:
                        self.history_store.record_download(item, dest_dir, saved_paths, item.bytes_saved)

                    self._emit_item(item)
                    push_stats(False)
                    self._emit_log(f"[{item.index}] {item.platform}/{item.item_id}: {item.note}")
                    break
                except SnaporaApiError as dl_err:
                    if (
                        dl_err.code in ("DOWNLOAD_FAILED", "CONNECTION_FAILED", "NETWORK_ERROR")
                        and self.check_internet
                        and not self.connectivity_fn()
                    ):
                        continue
                    item.status = "failed"
                    item.error_code = dl_err.code
                    item.note = dl_err.message[:140]
                    self._emit_item(item)
                    active_seconds += time.monotonic() - step_start
                    push_stats(False)
                    self._emit_log(f"[{item.index}] {item.item_id}: download failed ({dl_err.code})")
                    break

            if stopped_early:
                break
            if not self._wait_interruptible(self.delay_seconds):
                stopped_early = True
                break

        push_stats(False)
        if self.on_batch_complete:
            _, _, files_cnt = current_counts()
            self.on_batch_complete(
                BatchCompletionSummary(
                    stopped_early=stopped_early,
                    same_path_ignored=same_path_ignored,
                    moved_or_missing=moved_or_missing,
                    bytes_downloaded=bytes_downloaded,
                    files_saved=files_cnt,
                )
            )
        if self.on_done:
            self.on_done(stopped_early)
