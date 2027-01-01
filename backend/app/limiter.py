from __future__ import annotations

import hashlib
import threading
import time
from collections import deque
from pathlib import Path

from fastapi import HTTPException, Request, UploadFile

CHUNK_SIZE = 1024 * 1024  # 1 MiB


def get_client_ip(request: Request, trust_proxy_headers: bool = False) -> str:
    """Resolve client IP, ignoring proxy headers unless explicitly trusted."""
    if trust_proxy_headers:
        xff = request.headers.get("x-forwarded-for", "")
        if xff:
            first_ip = xff.split(",")[0].strip()
            if first_ip:
                return first_ip[:64]
        xri = request.headers.get("x-real-ip", "").strip()
        if xri:
            return xri[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"


class RateLimiter:
    """Sliding-window per-client-IP rate limiter (Redis-backed or in-memory)."""

    def __init__(self, max_requests: int, window_sec: int = 60, redis_client=None):
        self.max_requests = max(0, int(max_requests))
        self.window_sec = max(1, int(window_sec))
        self.redis = redis_client
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = {}
        self._last_gc = time.monotonic()

    def check(self, client_ip: str) -> tuple[bool, int]:
        """Return (allowed, retry_after_seconds)."""
        if self.max_requests <= 0:
            return True, 0
        if self.redis is not None:
            return self._check_redis(client_ip)
        return self._check_memory(client_ip)

    def _check_redis(self, client_ip: str) -> tuple[bool, int]:
        now = time.time()
        window_start = now - self.window_sec
        key = f"aegis:rl:{client_ip}"
        member = f"{now:.6f}-{time.monotonic_ns()}"
        try:
            pipe = self.redis.pipeline()
            pipe.zremrangebyscore(key, "-inf", window_start)
            pipe.zcard(key)
            _, count = pipe.execute()
            if count >= self.max_requests:
                oldest = self.redis.zrange(key, 0, 0, withscores=True)
                retry = int(max(1, self.window_sec - (now - oldest[0][1]))) if oldest else self.window_sec
                return False, retry
            pipe = self.redis.pipeline()
            pipe.zadd(key, {member: now})
            pipe.expire(key, self.window_sec + 5)
            pipe.execute()
            return True, 0
        except Exception:
            # Degrade cleanly to in-memory limiter if Redis hiccups transiently
            return self._check_memory(client_ip)

    def _check_memory(self, client_ip: str) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - self.window_sec
        with self._lock:
            # Periodic eviction so one-off visitor IPs don't grow memory unboundedly
            if now - self._last_gc >= self.window_sec:
                stale = [k for k, dq in self._hits.items() if not dq or dq[-1] <= cutoff]
                for k in stale:
                    del self._hits[k]
                self._last_gc = now

            dq = self._hits.get(client_ip)
            if dq is None:
                dq = deque()
                self._hits[client_ip] = dq
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= self.max_requests:
                retry = int(max(1, (dq[0] + self.window_sec) - now))
                return False, retry
            dq.append(now)
            return True, 0


async def stream_save_with_limit(
    upload_file: UploadFile,
    dest: Path,
    max_bytes: int,
    max_upload_mb: int,
) -> tuple[str, int]:
    """Stream upload to disk while hashing SHA-256 and enforcing max_bytes."""
    hasher = hashlib.sha256()
    total = 0
    try:
        with dest.open("wb") as out:
            while chunk := await upload_file.read(CHUNK_SIZE):
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"File exceeds the maximum upload size of {max_upload_mb} MB.",
                    )
                hasher.update(chunk)
                out.write(chunk)
        if total == 0:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
        return hasher.hexdigest(), total
    except Exception:
        dest.unlink(missing_ok=True)
        raise
