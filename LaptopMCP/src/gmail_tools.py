"""Gmail tools for LaptopMCP.

Covers: search, list, get message/thread, trash, permanent delete,
        empty trash, empty spam, list labels, modify labels, storage quota.
Uses the same auth token as gdrive_tools (same OAuth scope set).
"""

from __future__ import annotations

import base64
import logging
import os
import time
import threading
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

logger = logging.getLogger("local-image-agent")

_lock = threading.Lock()
_service_cache: dict = {"svc": None, "ts": 0}
_SERVICE_TTL = 3600

_KIRO_DIR = Path("C:/Users/Administrator/.kiro")
_TOKEN_PATH = Path(os.environ.get("GDRIVE_TOKEN_PATH", str(_KIRO_DIR / "gdrive_token.json")))
_CREDS_PATH = Path(os.environ.get("GDRIVE_CREDENTIALS_PATH", str(_KIRO_DIR / "gdrive_credentials.json")))

# Gmail requires an additional scope beyond Drive
SCOPES = [
    "https://www.googleapis.com/auth/drive",
    "https://mail.google.com/",
]


def _invalidate_service_cache():
    with _lock:
        _service_cache["svc"] = None
        _service_cache["ts"] = 0


def _get_service():
    """Return an authenticated Gmail service client (cached 1h)."""
    try:
        from google.oauth2.credentials import Credentials
        from google.auth.transport.requests import Request
        from google_auth_oauthlib.flow import InstalledAppFlow
        from googleapiclient.discovery import build
        from google.auth.exceptions import RefreshError
    except ImportError as e:
        raise ImportError(f"Google packages not installed: {e}")

    now = time.monotonic()
    with _lock:
        if _service_cache["svc"] and now - _service_cache["ts"] < _SERVICE_TTL:
            return _service_cache["svc"]

    creds = None
    if _TOKEN_PATH.exists():
        creds = Credentials.from_authorized_user_file(str(_TOKEN_PATH), SCOPES)

    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            try:
                creds.refresh(Request())
                _TOKEN_PATH.write_text(creds.to_json())
            except RefreshError as e:
                _invalidate_service_cache()
                try:
                    _TOKEN_PATH.unlink(missing_ok=True)
                except Exception:
                    pass
                raise RuntimeError(
                    "Gmail/Drive token revoked (invalid_grant). Re-run:\n"
                    "  python C:/Users/Administrator/.kiro/gdrive_auth.py\n"
                    f"Original: {e}"
                ) from e
        else:
            if not _CREDS_PATH.exists():
                raise FileNotFoundError(
                    f"Credentials not found at {_CREDS_PATH}. "
                    "Run: python C:/Users/Administrator/.kiro/gdrive_auth.py"
                )
            flow = InstalledAppFlow.from_client_secrets_file(str(_CREDS_PATH), SCOPES)
            creds = flow.run_local_server(port=0)
            _TOKEN_PATH.parent.mkdir(parents=True, exist_ok=True)
            _TOKEN_PATH.write_text(creds.to_json())

    svc = build("gmail", "v1", credentials=creds, cache_discovery=False)
    with _lock:
        _service_cache["svc"] = svc
        _service_cache["ts"] = time.monotonic()
    return svc


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _decode_header_value(headers: list[dict], name: str) -> str:
    for h in headers:
        if h.get("name", "").lower() == name.lower():
            return h.get("value", "")
    return ""


def _summarise_message(msg: dict) -> dict:
    """Return a compact summary of a Gmail message resource."""
    payload = msg.get("payload", {})
    headers = payload.get("headers", [])
    size_bytes = msg.get("sizeEstimate", 0)
    return {
        "id": msg.get("id"),
        "thread_id": msg.get("threadId"),
        "label_ids": msg.get("labelIds", []),
        "snippet": msg.get("snippet", ""),
        "size_bytes": size_bytes,
        "size_kb": round(size_bytes / 1024, 1),
        "subject": _decode_header_value(headers, "Subject"),
        "from": _decode_header_value(headers, "From"),
        "to": _decode_header_value(headers, "To"),
        "date": _decode_header_value(headers, "Date"),
    }


# ---------------------------------------------------------------------------
# gmail_search_messages
# ---------------------------------------------------------------------------

class GmailSearchInput(BaseModel):
    query: str = Field(..., description="Gmail search query (same operators as Gmail search box, e.g. 'has:attachment larger:10M', 'from:noreply', 'in:spam').")
    max_results: int = Field(50, ge=1, le=500, description="Max messages to return.")
    page_token: str | None = Field(None, description="Page token for pagination (from previous response).")


def gmail_search_messages(params: GmailSearchInput) -> dict[str, Any]:
    """Search Gmail messages using Gmail query operators."""
    svc = _get_service()
    kwargs: dict = dict(userId="me", q=params.query, maxResults=params.max_results)
    if params.page_token:
        kwargs["pageToken"] = params.page_token

    result = svc.users().messages().list(**kwargs).execute()
    msg_stubs = result.get("messages", [])
    next_token = result.get("nextPageToken")
    total = result.get("resultSizeEstimate", len(msg_stubs))

    # Batch-fetch full metadata (format=metadata) for summaries
    messages = []
    for stub in msg_stubs:
        msg = svc.users().messages().get(
            userId="me", id=stub["id"], format="metadata",
            metadataHeaders=["Subject", "From", "To", "Date"],
        ).execute()
        messages.append(_summarise_message(msg))

    return {
        "count": len(messages),
        "total_estimate": total,
        "next_page_token": next_token,
        "query": params.query,
        "messages": messages,
    }


# ---------------------------------------------------------------------------
# gmail_search_threads
# ---------------------------------------------------------------------------

class GmailSearchThreadsInput(BaseModel):
    query: str = Field(..., description="Gmail search query.")
    max_results: int = Field(50, ge=1, le=500)
    page_token: str | None = None


def gmail_search_threads(params: GmailSearchThreadsInput) -> dict[str, Any]:
    """Search Gmail threads (conversations) using Gmail query operators."""
    svc = _get_service()
    kwargs: dict = dict(userId="me", q=params.query, maxResults=params.max_results)
    if params.page_token:
        kwargs["pageToken"] = params.page_token

    result = svc.users().threads().list(**kwargs).execute()
    stubs = result.get("threads", [])
    next_token = result.get("nextPageToken")

    threads = []
    for stub in stubs:
        t = svc.users().threads().get(
            userId="me", id=stub["id"], format="metadata",
            metadataHeaders=["Subject", "From", "Date"],
        ).execute()
        msgs = t.get("messages", [])
        first = msgs[0] if msgs else {}
        payload = first.get("payload", {})
        headers = payload.get("headers", [])
        total_size = sum(m.get("sizeEstimate", 0) for m in msgs)
        threads.append({
            "thread_id": t.get("id"),
            "snippet": t.get("snippet", ""),
            "message_count": len(msgs),
            "total_size_bytes": total_size,
            "total_size_kb": round(total_size / 1024, 1),
            "subject": _decode_header_value(headers, "Subject"),
            "from": _decode_header_value(headers, "From"),
            "date": _decode_header_value(headers, "Date"),
            "label_ids": first.get("labelIds", []),
        })

    return {
        "count": len(threads),
        "next_page_token": next_token,
        "query": params.query,
        "threads": threads,
    }


# ---------------------------------------------------------------------------
# gmail_get_message
# ---------------------------------------------------------------------------

class GmailGetMessageInput(BaseModel):
    message_id: str = Field(..., description="Gmail message ID.")
    include_body: bool = Field(False, description="If True, include decoded plain-text body (may be large).")


def gmail_get_message(params: GmailGetMessageInput) -> dict[str, Any]:
    """Get full metadata (and optionally body) of a single Gmail message."""
    svc = _get_service()
    fmt = "full" if params.include_body else "metadata"
    meta_headers = ["Subject", "From", "To", "Cc", "Date", "Content-Type"]
    msg = svc.users().messages().get(
        userId="me", id=params.message_id, format=fmt,
        metadataHeaders=meta_headers,
    ).execute()

    out = _summarise_message(msg)

    if params.include_body:
        body_text = ""
        payload = msg.get("payload", {})
        parts = payload.get("parts", [payload])
        for part in parts:
            if part.get("mimeType") == "text/plain":
                data = part.get("body", {}).get("data", "")
                if data:
                    body_text = base64.urlsafe_b64decode(data + "==").decode("utf-8", errors="replace")
                    break
        out["body_text"] = body_text[:4000]  # cap at 4k chars

    # List attachment names
    attachments = []
    payload = msg.get("payload", {})
    for part in payload.get("parts", []):
        fname = part.get("filename")
        if fname:
            attachments.append({
                "filename": fname,
                "mime_type": part.get("mimeType"),
                "size_bytes": part.get("body", {}).get("size", 0),
            })
    out["attachments"] = attachments

    return out


# ---------------------------------------------------------------------------
# gmail_list_labels
# ---------------------------------------------------------------------------

def gmail_list_labels() -> dict[str, Any]:
    """List all Gmail labels (system + user-created) with message counts."""
    svc = _get_service()
    result = svc.users().labels().list(userId="me").execute()
    labels = result.get("labels", [])

    detailed = []
    for lbl in labels:
        try:
            info = svc.users().labels().get(userId="me", id=lbl["id"]).execute()
            detailed.append({
                "id": info.get("id"),
                "name": info.get("name"),
                "type": info.get("type"),
                "messages_total": info.get("messagesTotal", 0),
                "messages_unread": info.get("messagesUnread", 0),
                "threads_total": info.get("threadsTotal", 0),
            })
        except Exception:
            detailed.append({"id": lbl.get("id"), "name": lbl.get("name")})

    return {"count": len(detailed), "labels": detailed}


# ---------------------------------------------------------------------------
# gmail_modify_labels
# ---------------------------------------------------------------------------

class GmailModifyLabelsInput(BaseModel):
    message_ids: list[str] = Field(..., description="List of Gmail message IDs to modify.")
    add_labels: list[str] = Field(default_factory=list, description="Label IDs to add (e.g. 'STARRED', 'UNREAD', or custom label ID).")
    remove_labels: list[str] = Field(default_factory=list, description="Label IDs to remove (e.g. 'UNREAD', 'INBOX').")


def gmail_modify_labels(params: GmailModifyLabelsInput) -> dict[str, Any]:
    """Bulk-modify labels on a list of Gmail messages."""
    svc = _get_service()
    body = {
        "ids": params.message_ids,
        "addLabelIds": params.add_labels,
        "removeLabelIds": params.remove_labels,
    }
    svc.users().messages().batchModify(userId="me", body=body).execute()
    return {
        "modified_count": len(params.message_ids),
        "added_labels": params.add_labels,
        "removed_labels": params.remove_labels,
        "status": "ok",
    }


# ---------------------------------------------------------------------------
# gmail_trash_message / gmail_trash_thread
# ---------------------------------------------------------------------------

class GmailTrashInput(BaseModel):
    message_id: str = Field(..., description="Gmail message ID to move to Trash.")


def gmail_trash_message(params: GmailTrashInput) -> dict[str, Any]:
    """Move a single Gmail message to Trash (recoverable)."""
    svc = _get_service()
    result = svc.users().messages().trash(userId="me", id=params.message_id).execute()
    return {"message_id": result.get("id"), "action": "trashed", "status": "ok"}


class GmailTrashThreadInput(BaseModel):
    thread_id: str = Field(..., description="Gmail thread ID to move to Trash.")


def gmail_trash_thread(params: GmailTrashThreadInput) -> dict[str, Any]:
    """Move an entire Gmail thread (conversation) to Trash."""
    svc = _get_service()
    result = svc.users().threads().trash(userId="me", id=params.thread_id).execute()
    return {"thread_id": result.get("id"), "action": "trashed", "status": "ok"}


# ---------------------------------------------------------------------------
# gmail_delete_message_permanently / gmail_delete_thread_permanently
# ---------------------------------------------------------------------------

class GmailDeleteInput(BaseModel):
    message_id: str = Field(..., description="Gmail message ID to permanently delete (bypasses Trash).")


def gmail_delete_message_permanently(params: GmailDeleteInput) -> dict[str, Any]:
    """Permanently delete a Gmail message — bypasses Trash, no undo."""
    svc = _get_service()
    svc.users().messages().delete(userId="me", id=params.message_id).execute()
    return {"message_id": params.message_id, "action": "permanently_deleted", "status": "ok"}


class GmailDeleteThreadInput(BaseModel):
    thread_id: str = Field(..., description="Gmail thread ID to permanently delete.")


def gmail_delete_thread_permanently(params: GmailDeleteThreadInput) -> dict[str, Any]:
    """Permanently delete an entire Gmail thread — bypasses Trash, no undo."""
    svc = _get_service()
    svc.users().threads().delete(userId="me", id=params.thread_id).execute()
    return {"thread_id": params.thread_id, "action": "permanently_deleted", "status": "ok"}


# ---------------------------------------------------------------------------
# gmail_empty_trash
# ---------------------------------------------------------------------------

def gmail_empty_trash() -> dict[str, Any]:
    """Permanently delete ALL messages in Gmail Trash. Irreversible."""
    svc = _get_service()

    deleted = 0
    page_token = None
    while True:
        kwargs: dict = dict(userId="me", q="in:trash", maxResults=500)
        if page_token:
            kwargs["pageToken"] = page_token
        result = svc.users().messages().list(**kwargs).execute()
        msgs = result.get("messages", [])
        if not msgs:
            break
        ids = [m["id"] for m in msgs]
        svc.users().messages().batchDelete(userId="me", body={"ids": ids}).execute()
        deleted += len(ids)
        page_token = result.get("nextPageToken")
        if not page_token:
            break

    return {"action": "empty_trash", "messages_deleted": deleted, "status": "ok"}


# ---------------------------------------------------------------------------
# gmail_empty_spam
# ---------------------------------------------------------------------------

def gmail_empty_spam() -> dict[str, Any]:
    """Permanently delete ALL messages in Gmail Spam. Irreversible."""
    svc = _get_service()

    deleted = 0
    page_token = None
    while True:
        kwargs: dict = dict(userId="me", q="in:spam", maxResults=500)
        if page_token:
            kwargs["pageToken"] = page_token
        result = svc.users().messages().list(**kwargs).execute()
        msgs = result.get("messages", [])
        if not msgs:
            break
        ids = [m["id"] for m in msgs]
        svc.users().messages().batchDelete(userId="me", body={"ids": ids}).execute()
        deleted += len(ids)
        page_token = result.get("nextPageToken")
        if not page_token:
            break

    return {"action": "empty_spam", "messages_deleted": deleted, "status": "ok"}


# ---------------------------------------------------------------------------
# gmail_get_storage  — Google account storage breakdown
# ---------------------------------------------------------------------------

def gmail_get_storage() -> dict[str, Any]:
    """Get Google account storage quota (total used vs available) via Drive API."""
    try:
        from google.oauth2.credentials import Credentials
        from google.auth.transport.requests import Request
        from googleapiclient.discovery import build
        from google.auth.exceptions import RefreshError
    except ImportError as e:
        raise ImportError(f"Google packages not installed: {e}")

    creds = None
    if _TOKEN_PATH.exists():
        creds = Credentials.from_authorized_user_file(str(_TOKEN_PATH), SCOPES)
    if not creds or not creds.valid:
        if creds and creds.expired and creds.refresh_token:
            creds.refresh(Request())

    drive_svc = build("drive", "v3", credentials=creds, cache_discovery=False)
    about = drive_svc.about().get(fields="storageQuota").execute()
    quota = about.get("storageQuota", {})

    def _mb(v):
        return round(int(v) / (1024 ** 2), 2) if v else None

    def _gb(v):
        return round(int(v) / (1024 ** 3), 3) if v else None

    limit = quota.get("limit")
    usage = quota.get("usage")
    usage_drive = quota.get("usageInDrive")
    usage_trash = quota.get("usageInDriveTrash")

    return {
        "limit_bytes": limit,
        "limit_gb": _gb(limit),
        "usage_bytes": usage,
        "usage_gb": _gb(usage),
        "usage_drive_bytes": usage_drive,
        "usage_drive_gb": _gb(usage_drive),
        "usage_trash_bytes": usage_trash,
        "usage_trash_gb": _gb(usage_trash),
        "pct_used": round(int(usage) / int(limit) * 100, 2) if limit and usage else None,
        "note": "usage includes Gmail + Drive + Photos combined.",
    }

# ---------------------------------------------------------------------------
# gmail_send_message
# ---------------------------------------------------------------------------

class GmailSendInput(BaseModel):
    to: str = Field(..., description="Recipient email address(es), comma-separated for multiple.")
    subject: str = Field(..., description="Email subject line.")
    body: str = Field(..., description="Plain-text email body.")
    cc: str | None = Field(None, description="CC recipients, comma-separated.")
    bcc: str | None = Field(None, description="BCC recipients, comma-separated.")
    reply_to_message_id: str | None = Field(None, description="Gmail message ID to reply to (threads the reply correctly).")
    attachment_paths: list[str] = Field(default_factory=list, description="List of local file paths to attach to the email.")
    gdrive_attachment_ids: list[str] = Field(default_factory=list, description="List of Google Drive file IDs to download and attach.")


def gmail_send_message(params: GmailSendInput) -> dict[str, Any]:
    """Send an email immediately via Gmail with optional file/Drive attachments. Actually sends — not a draft."""
    import email.message
    import mimetypes
    import io
    from googleapiclient.http import MediaIoBaseDownload

    svc = _get_service()

    # Get sender address from profile
    profile = svc.users().getProfile(userId="me").execute()
    sender = profile.get("emailAddress", "me")

    msg = email.message.EmailMessage()
    msg["From"] = sender
    msg["To"] = params.to
    msg["Subject"] = params.subject
    if params.cc:
        msg["Cc"] = params.cc
    if params.bcc:
        msg["Bcc"] = params.bcc
    msg.set_content(params.body)

    # Attach local files
    for fpath in params.attachment_paths:
        p = Path(fpath)
        if not p.exists():
            raise FileNotFoundError(f"Attachment not found: {fpath}")
        mime_type, _ = mimetypes.guess_type(str(p))
        maintype, subtype = (mime_type or "application/octet-stream").split("/", 1)
        msg.add_attachment(p.read_bytes(), maintype=maintype, subtype=subtype, filename=p.name)

    # Download Drive files and attach
    if params.gdrive_attachment_ids:
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
        creds = Credentials.from_authorized_user_file(str(_TOKEN_PATH), SCOPES)
        drive_svc = build("drive", "v3", credentials=creds, cache_discovery=False)

        for file_id in params.gdrive_attachment_ids:
            meta = drive_svc.files().get(fileId=file_id, fields="name,mimeType").execute()
            fname = meta.get("name", file_id)
            mime = meta.get("mimeType", "application/octet-stream")

            # Export Google Docs formats, otherwise get_media
            export_map = {
                "application/vnd.google-apps.document": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", fname + ".docx"),
                "application/vnd.google-apps.spreadsheet": ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", fname + ".xlsx"),
                "application/vnd.google-apps.presentation": ("application/vnd.openxmlformats-officedocument.presentationml.presentation", fname + ".pptx"),
            }
            if mime in export_map:
                export_mime, fname = export_map[mime]
                request = drive_svc.files().export_media(fileId=file_id, mimeType=export_mime)
                maintype, subtype = export_mime.split("/", 1)
            else:
                request = drive_svc.files().get_media(fileId=file_id)
                maintype, subtype = mime.split("/", 1) if "/" in mime else ("application", "octet-stream")

            buf = io.BytesIO()
            downloader = MediaIoBaseDownload(buf, request)
            done = False
            while not done:
                _, done = downloader.next_chunk()

            msg.add_attachment(buf.getvalue(), maintype=maintype, subtype=subtype, filename=fname)

    # Thread reply correctly if replying to an existing message
    thread_id = None
    if params.reply_to_message_id:
        try:
            orig = svc.users().messages().get(
                userId="me", id=params.reply_to_message_id, format="metadata",
                metadataHeaders=["Message-ID", "References", "Subject"],
            ).execute()
            orig_headers = orig.get("payload", {}).get("headers", [])
            orig_message_id = _decode_header_value(orig_headers, "Message-ID")
            orig_references = _decode_header_value(orig_headers, "References")
            if orig_message_id:
                msg["In-Reply-To"] = orig_message_id
                refs = f"{orig_references} {orig_message_id}".strip()
                msg["References"] = refs
            thread_id = orig.get("threadId")
        except Exception as e:
            logger.warning("Could not fetch original message for threading: %s", e)

    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    send_body: dict = {"raw": raw}
    if thread_id:
        send_body["threadId"] = thread_id

    result = svc.users().messages().send(userId="me", body=send_body).execute()

    return {
        "message_id": result.get("id"),
        "thread_id": result.get("threadId"),
        "from": sender,
        "to": params.to,
        "subject": params.subject,
        "attachments_sent": len(params.attachment_paths) + len(params.gdrive_attachment_ids),
        "status": "sent",
    }
