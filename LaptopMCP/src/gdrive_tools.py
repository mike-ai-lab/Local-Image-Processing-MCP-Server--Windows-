"""Google Drive query and management tools for LaptopMCP.

Quota protections built-in:
- In-memory cache for list/search/info calls (TTL: 60s default)
- Per-user rate limiter: max 10 requests/second (Drive API limit is 100/s, we stay well under)
- Daily request counter with soft warning at 800k (hard limit is 1B/day — almost impossible to hit)
- On HTTP 429/403 quota errors: auto-retry with exponential backoff (max 3 retries)
"""

from __future__ import annotations

import logging
import os
import time
import threading
from collections import deque
from functools import wraps
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

logger = logging.getLogger("local-image-agent")

# ---------------------------------------------------------------------------
# Quota / rate-limit state (module-level, shared across all calls)
# ---------------------------------------------------------------------------

_lock = threading.Lock()

# Simple token-bucket rate limiter: max 10 req/s
_RATE_LIMIT_RPS = 10
_request_times: deque = deque(maxlen=_RATE_LIMIT_RPS)

# Daily counter (resets at midnight)
_daily_count: dict = {"date": None, "count": 0}
_DAILY_SOFT_WARN = 800_000   # warn at 800k
_DAILY_HARD_STOP = 950_000   # refuse at 950k (buffer before Google's 1B limit)

# Cache: key → (timestamp, result)
_cache: dict[str, tuple[float, Any]] = {}
_CACHE_TTL = 60  # seconds


def _check_rate_limit():
    """Block if we're exceeding the per-second rate limit."""
    with _lock:
        now = time.monotonic()
        # Drop entries older than 1 second
        while _request_times and now - _request_times[0] > 1.0:
            _request_times.popleft()
        if len(_request_times) >= _RATE_LIMIT_RPS:
            sleep_for = 1.0 - (now - _request_times[0])
            if sleep_for > 0:
                time.sleep(sleep_for)
        _request_times.append(time.monotonic())


def _check_daily_quota() -> None:
    """Track daily usage and raise if we're near the limit."""
    import datetime
    with _lock:
        today = datetime.date.today().isoformat()
        if _daily_count["date"] != today:
            _daily_count["date"] = today
            _daily_count["count"] = 0
        _daily_count["count"] += 1
        count = _daily_count["count"]

    if count >= _DAILY_HARD_STOP:
        raise RuntimeError(
            f"Daily Drive API quota guard triggered at {count} requests. "
            "Refusing to make more calls today to protect your quota. "
            "Resets at midnight Pacific time."
        )
    if count >= _DAILY_SOFT_WARN and count % 10_000 == 0:
        logger.warning("Drive API daily usage: %d requests (approaching limit)", count)


def _get_quota_status() -> dict:
    """Return current quota usage stats."""
    import datetime
    today = datetime.date.today().isoformat()
    with _lock:
        if _daily_count["date"] != today:
            return {"date": today, "requests_today": 0, "soft_warn_at": _DAILY_SOFT_WARN, "hard_stop_at": _DAILY_HARD_STOP}
        return {
            "date": _daily_count["date"],
            "requests_today": _daily_count["count"],
            "soft_warn_at": _DAILY_SOFT_WARN,
            "hard_stop_at": _DAILY_HARD_STOP,
            "pct_used": round(_daily_count["count"] / _DAILY_HARD_STOP * 100, 2),
        }


def _cached(key: str, ttl: float = _CACHE_TTL):
    """Decorator that caches the result of a Drive API call."""
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            now = time.monotonic()
            if key in _cache:
                ts, result = _cache[key]
                if now - ts < ttl:
                    logger.debug("gdrive cache hit: %s", key)
                    return {**result, "_cached": True, "_cache_age_s": round(now - ts, 1)}
            result = fn(*args, **kwargs)
            _cache[key] = (time.monotonic(), result)
            return result
        return wrapper
    return decorator


def _api_call_with_retry(fn, *args, max_retries=3, **kwargs):
    """Execute a Google API call with exponential backoff on 429/quota errors."""
    from googleapiclient.errors import HttpError
    from google.auth.exceptions import RefreshError
    for attempt in range(max_retries + 1):
        try:
            _check_rate_limit()
            _check_daily_quota()
            return fn(*args, **kwargs).execute()
        except RefreshError:
            # Token revoked mid-session — bust the cache and let _get_service re-raise
            _invalidate_service_cache()
            raise
        except HttpError as e:
            status = e.resp.status if hasattr(e, 'resp') else 0
            if status in (429, 403) and attempt < max_retries:
                wait = (2 ** attempt) + 0.5
                logger.warning("Drive API quota/rate error (HTTP %s), retrying in %.1fs (attempt %d/%d)", status, wait, attempt + 1, max_retries)
                time.sleep(wait)
            else:
                raise
    raise RuntimeError("Max retries exceeded on Drive API call")


# ---------------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------------

_service_cache: dict = {"svc": None, "ts": 0}
_SERVICE_TTL = 3600  # reuse service client for 1 hour

_KIRO_DIR = Path("C:/Users/Administrator/.kiro")
_TOKEN_PATH = Path(os.environ.get("GDRIVE_TOKEN_PATH", str(_KIRO_DIR / "gdrive_token.json")))
_CREDS_PATH = Path(os.environ.get("GDRIVE_CREDENTIALS_PATH", str(_KIRO_DIR / "gdrive_credentials.json")))


def _invalidate_service_cache():
    """Clear the cached service so the next call forces a fresh auth."""
    with _lock:
        _service_cache["svc"] = None
        _service_cache["ts"] = 0


def _get_service():
    """Build and return an authenticated Google Drive service client (cached)."""
    try:
        from google.oauth2.credentials import Credentials
        from google.auth.transport.requests import Request
        from google_auth_oauthlib.flow import InstalledAppFlow
        from googleapiclient.discovery import build
        from google.auth.exceptions import RefreshError
    except ImportError as e:
        raise ImportError(
            f"Google Drive dependencies not installed: {e}. "
            "Run: pip install google-api-python-client google-auth-httplib2 google-auth-oauthlib"
        )

    now = time.monotonic()
    if _service_cache["svc"] and now - _service_cache["ts"] < _SERVICE_TTL:
        return _service_cache["svc"]

    SCOPES = ["https://www.googleapis.com/auth/drive"]

    creds = None
    if _TOKEN_PATH.exists():
        creds = Credentials.from_authorized_user_file(str(_TOKEN_PATH), SCOPES)

    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            try:
                creds.refresh(Request())
                _TOKEN_PATH.write_text(creds.to_json())
            except RefreshError as e:
                # Token is permanently revoked (invalid_grant). Delete it so
                # the next call doesn't loop, and surface a clear error.
                logger.error("Google Drive token refresh failed (invalid_grant). Deleting stale token: %s", _TOKEN_PATH)
                _invalidate_service_cache()
                try:
                    _TOKEN_PATH.unlink(missing_ok=True)
                except Exception:
                    pass
                raise RuntimeError(
                    "Google Drive token has been revoked or expired (invalid_grant). "
                    "Re-run the auth script to get a new token:\n"
                    "  python C:/Users/Administrator/.kiro/gdrive_auth.py\n"
                    f"Original error: {e}"
                ) from e
        else:
            if not _CREDS_PATH.exists():
                raise FileNotFoundError(
                    f"Google Drive credentials not found at {_CREDS_PATH}. "
                    "Run the auth script: python C:/Users/Administrator/.kiro/gdrive_auth.py"
                )
            flow = InstalledAppFlow.from_client_secrets_file(str(_CREDS_PATH), SCOPES)
            creds = flow.run_local_server(port=0)
            _TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
            _TOKEN_PATH.write_text(creds.to_json())

    svc = build("drive", "v3", credentials=creds)
    with _lock:
        _service_cache["svc"] = svc
        _service_cache["ts"] = time.monotonic()
    return svc


# ---------------------------------------------------------------------------
# gdrive_list_files
# ---------------------------------------------------------------------------

class GDriveListFilesInput(BaseModel):
    folder_id: str | None = Field(None, description="Folder ID to list. Defaults to 'root'.")
    query: str | None = Field(None, description="Extra Drive API query string (e.g. \"mimeType='image/jpeg'\").")
    page_size: int = Field(50, ge=1, le=1000, description="Max results to return.")
    include_trashed: bool = Field(False, description="Include trashed files.")
    order_by: str = Field("modifiedTime desc", description="Sort order.")


def gdrive_list_files(params: GDriveListFilesInput) -> dict[str, Any]:
    """List files/folders in a Google Drive folder."""
    service = _get_service()
    parent = params.folder_id or "root"
    q_parts = [f"'{parent}' in parents"]
    if not params.include_trashed:
        q_parts.append("trashed = false")
    if params.query:
        q_parts.append(f"({params.query})")

    cache_key = f"list:{parent}:{params.query}:{params.page_size}:{params.order_by}"
    now = time.monotonic()
    if cache_key in _cache:
        ts, result = _cache[cache_key]
        if now - ts < _CACHE_TTL:
            return {**result, "_cached": True, "_cache_age_s": round(now - ts, 1)}

    q = " and ".join(q_parts)
    fields = "files(id,name,mimeType,size,modifiedTime,parents,webViewLink)"
    result = _api_call_with_retry(
        service.files().list,
        q=q, pageSize=params.page_size, fields=fields, orderBy=params.order_by,
    )
    files = result.get("files", [])
    out = {"count": len(files), "folder_id": parent, "files": files, "quota": _get_quota_status()}
    _cache[cache_key] = (time.monotonic(), out)
    return out


# ---------------------------------------------------------------------------
# gdrive_search
# ---------------------------------------------------------------------------

class GDriveSearchInput(BaseModel):
    query: str = Field(..., description="Search term — searches file names by default.")
    full_text: bool = Field(False, description="Also search file content (fullText contains). Uses more quota.")
    mime_type: str | None = Field(None, description="Filter by MIME type e.g. 'application/pdf'.")
    page_size: int = Field(50, ge=1, le=1000)
    include_trashed: bool = False


def gdrive_search(params: GDriveSearchInput) -> dict[str, Any]:
    """Search Google Drive by name or content."""
    service = _get_service()

    cache_key = f"search:{params.query}:{params.full_text}:{params.mime_type}:{params.page_size}"
    now = time.monotonic()
    if cache_key in _cache:
        ts, result = _cache[cache_key]
        if now - ts < _CACHE_TTL:
            return {**result, "_cached": True, "_cache_age_s": round(now - ts, 1)}

    q_parts = []
    if params.full_text:
        q_parts.append(f"fullText contains '{params.query}'")
    else:
        q_parts.append(f"name contains '{params.query}'")
    if params.mime_type:
        q_parts.append(f"mimeType = '{params.mime_type}'")
    if not params.include_trashed:
        q_parts.append("trashed = false")

    fields = "files(id,name,mimeType,size,modifiedTime,parents,webViewLink)"
    result = _api_call_with_retry(
        service.files().list,
        q=" and ".join(q_parts), pageSize=params.page_size,
        fields=fields, orderBy="modifiedTime desc",
    )
    files = result.get("files", [])
    out = {"count": len(files), "query": params.query, "files": files, "quota": _get_quota_status()}
    _cache[cache_key] = (time.monotonic(), out)
    return out


# ---------------------------------------------------------------------------
# gdrive_get_file_info
# ---------------------------------------------------------------------------

class GDriveGetFileInfoInput(BaseModel):
    file_id: str = Field(..., description="The Google Drive file ID.")


def gdrive_get_file_info(params: GDriveGetFileInfoInput) -> dict[str, Any]:
    """Get detailed metadata for a specific Google Drive file."""
    service = _get_service()

    cache_key = f"info:{params.file_id}"
    now = time.monotonic()
    if cache_key in _cache:
        ts, result = _cache[cache_key]
        if now - ts < _CACHE_TTL:
            return {**result, "_cached": True, "_cache_age_s": round(now - ts, 1)}

    fields = (
        "id,name,mimeType,size,createdTime,modifiedTime,"
        "parents,webViewLink,webContentLink,description,"
        "owners,lastModifyingUser,shared,starred"
    )
    result = _api_call_with_retry(service.files().get, fileId=params.file_id, fields=fields)
    _cache[cache_key] = (time.monotonic(), result)
    return {**result, "quota": _get_quota_status()}


# ---------------------------------------------------------------------------
# gdrive_download_file  (no cache — binary, always fresh)
# ---------------------------------------------------------------------------

class GDriveDownloadFileInput(BaseModel):
    file_id: str = Field(..., description="The Google Drive file ID to download.")
    output_path: str = Field(..., description="Local path to save the downloaded file.")


def gdrive_download_file(params: GDriveDownloadFileInput) -> dict[str, Any]:
    """Download a file from Google Drive to a local path."""
    import io
    from googleapiclient.http import MediaIoBaseDownload
    from googleapiclient.errors import HttpError

    service = _get_service()
    _check_rate_limit()
    _check_daily_quota()

    dst = Path(params.output_path)
    dst.parent.mkdir(parents=True, exist_ok=True)

    meta = _api_call_with_retry(service.files().get, fileId=params.file_id, fields="name,mimeType,size")
    mime = meta.get("mimeType", "")

    export_map = {
        "application/vnd.google-apps.document": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
        "application/vnd.google-apps.spreadsheet": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"),
        "application/vnd.google-apps.presentation": ("application/vnd.openxmlformats-officedocument.presentationml.presentation", ".pptx"),
    }

    if mime in export_map:
        export_mime, ext = export_map[mime]
        if not dst.suffix:
            dst = dst.with_suffix(ext)
        request = service.files().export_media(fileId=params.file_id, mimeType=export_mime)
    else:
        request = service.files().get_media(fileId=params.file_id)

    buf = io.BytesIO()
    downloader = MediaIoBaseDownload(buf, request)
    done = False
    while not done:
        _, done = downloader.next_chunk()

    dst.write_bytes(buf.getvalue())
    size_kb = round(dst.stat().st_size / 1024, 2)
    return {
        "output_path": str(dst),
        "file_name": meta.get("name"),
        "mime_type": mime,
        "size_kb": size_kb,
        "status": "downloaded",
        "quota": _get_quota_status(),
    }


# ---------------------------------------------------------------------------
# gdrive_list_shared_drives
# ---------------------------------------------------------------------------

def gdrive_list_shared_drives() -> dict[str, Any]:
    """List all shared drives (Team Drives) accessible to the account."""
    service = _get_service()
    cache_key = "shared_drives"
    now = time.monotonic()
    if cache_key in _cache:
        ts, result = _cache[cache_key]
        if now - ts < _CACHE_TTL:
            return {**result, "_cached": True, "_cache_age_s": round(now - ts, 1)}

    result = _api_call_with_retry(service.drives().list, pageSize=50, fields="drives(id,name,createdTime)")
    drives = result.get("drives", [])
    out = {"count": len(drives), "drives": drives, "quota": _get_quota_status()}
    _cache[cache_key] = (time.monotonic(), out)
    return out


# ---------------------------------------------------------------------------
# gdrive_quota_status  — check usage without making a Drive API call
# ---------------------------------------------------------------------------

def gdrive_quota_status() -> dict[str, Any]:
    """Return current Drive API quota usage stats (no API call made)."""
    return _get_quota_status()


# ---------------------------------------------------------------------------
# gdrive_delete_file  — trash or permanently delete a single file
# ---------------------------------------------------------------------------

class GDriveDeleteFileInput(BaseModel):
    file_id: str = Field(..., description="The Google Drive file ID to delete.")
    permanent: bool = Field(False, description="If True, permanently delete (bypass Trash). If False (default), move to Trash.")


def gdrive_delete_file(params: GDriveDeleteFileInput) -> dict[str, Any]:
    """Trash or permanently delete a file from Google Drive.

    By default moves to Trash (recoverable). Set permanent=True to skip Trash entirely.
    """
    service = _get_service()
    _check_rate_limit()
    _check_daily_quota()

    # Fetch name for confirmation output
    try:
        meta = _api_call_with_retry(service.files().get, fileId=params.file_id, fields="name,mimeType")
        name = meta.get("name", params.file_id)
        mime = meta.get("mimeType", "")
    except Exception:
        name = params.file_id
        mime = ""

    if params.permanent:
        service.files().delete(fileId=params.file_id).execute()
        action = "permanently_deleted"
    else:
        service.files().update(fileId=params.file_id, body={"trashed": True}).execute()
        action = "trashed"

    # Bust any cached results that may include this file
    keys_to_drop = [k for k in list(_cache.keys()) if k.startswith(("list:", "search:", f"info:{params.file_id}"))]
    for k in keys_to_drop:
        _cache.pop(k, None)

    return {
        "file_id": params.file_id,
        "file_name": name,
        "mime_type": mime,
        "action": action,
        "status": "ok",
        "quota": _get_quota_status(),
    }


# ---------------------------------------------------------------------------
# gdrive_empty_trash  — permanently delete ALL trashed files
# ---------------------------------------------------------------------------

def gdrive_empty_trash() -> dict[str, Any]:
    """Permanently delete ALL files currently in Google Drive Trash.

    This is irreversible. Use with caution.
    """
    service = _get_service()
    _check_rate_limit()
    _check_daily_quota()

    service.files().emptyTrash().execute()

    # Clear entire cache since Trash state has changed globally
    _cache.clear()

    return {
        "action": "empty_trash",
        "status": "ok",
        "note": "All files in Google Drive Trash have been permanently deleted.",
        "quota": _get_quota_status(),
    }
