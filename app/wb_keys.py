"""Local WB credential broker. The web process only receives key metadata."""

import base64
import hashlib
import json
import os
import re
import socket
import stat
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import requests


SOCKET = Path("/run/af-wb/keys.sock")
KEY_FILE = Path("/var/lib/af-wb/key.env")
API = "https://feedbacks-api.wildberries.ru/api/v1/feedbacks"
MAX_TOKEN = 8192
FEEDBACKS = 1 << 7
READ_ONLY = 1 << 30
UNAVAILABLE = dict(can_publish=False, status="unavailable", expires_at=None, fingerprint=None)
ERRORS = {
    "format": "Нужен действительный ключ API Wildberries в формате JWT.",
    "scope": "У ключа нет доступа к категории «Вопросы и отзывы».",
    "expired": "Срок действия ключа истёк.",
    "test": "Тестовый ключ нельзя использовать в рабочем кабинете.",
    "seller": "Ключ относится к другому продавцу Wildberries.",
    "rejected": "Wildberries не подтвердил доступ к отзывам. Ключ не заменён.",
    "network": "Сейчас не удалось проверить ключ в Wildberries. Попробуйте позже.",
    "unavailable": "Служба управления ключом недоступна. Проверьте состояние ключа позже.",
}


class _Invalid(ValueError):
    """Only fixed error codes may cross the service boundary."""


def _decode(segment):
    return base64.b64decode(segment + "=" * (-len(segment) % 4), altchars=b"-_", validate=True)


def _claims(token):
    if (not isinstance(token, str) or len(token) > MAX_TOKEN
            or not re.fullmatch(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", token)):
        raise _Invalid("format")
    try:
        header, payload, signature = token.split(".")
        header = json.loads(_decode(header))
        data = json.loads(_decode(payload))
        _decode(signature)
    except (ValueError, RecursionError):
        raise _Invalid("format") from None
    if (not isinstance(header, dict) or not isinstance(header.get("alg"), str)
            or header["alg"].strip().lower() in ("", "none") or not isinstance(data, dict)
            or not isinstance(data.get("sid"), str) or not data["sid"].strip()
            or type(data.get("exp")) is not int or not 0 < data["exp"] < 253402300800
            or type(data.get("s")) is not int or data["s"] < 0):
        raise _Invalid("format")
    if data.get("t", False) is not False:
        raise _Invalid("test")
    if not data["s"] & FEEDBACKS:
        raise _Invalid("scope")
    return data


def key_info(token):
    """Inspect the configured token locally. Verification at rotation is done by WB."""
    try:
        claims = _claims(token)
        expires = datetime.fromtimestamp(claims["exp"], timezone.utc).isoformat()
    except (_Invalid, OSError, OverflowError):
        return UNAVAILABLE.copy()
    status = "read_only" if claims["s"] & READ_ONLY else "write"
    if claims["exp"] <= time.time():
        status = "expired"
    return dict(status=status, can_publish=status == "write", expires_at=expires,
                fingerprint=hashlib.sha256(token.encode()).hexdigest())


def _verify_read(token):
    try:
        with requests.Session() as client:
            client.trust_env = False
            response = client.get(API, headers={"Authorization": token},
                                  params={"take": 1, "skip": 0, "isAnswered": "false"},
                                  timeout=(3, 6), allow_redirects=False)
            if response.status_code != 200:
                raise _Invalid("rejected" if response.status_code in (401, 403) else "network")
            result = response.json()
            if (not isinstance(result, dict) or result.get("error") is not False
                    or not isinstance(result.get("data"), dict)):
                raise _Invalid("rejected")
    except _Invalid:
        raise
    except (requests.RequestException, ValueError):
        raise _Invalid("network") from None


def _current():
    # Missing means first launch. Never fall back to the initial key on corruption.
    try:
        fd = os.open(KEY_FILE, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return os.environ.get("WB_TOKEN", "")
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid()
                or stat.S_IMODE(info.st_mode) != 0o600):
            raise _Invalid("unavailable")
        line = stream.read(MAX_TOKEN + 11)
    if not re.fullmatch(rb"WB_TOKEN=[A-Za-z0-9_.-]{1,8192}\n", line):
        raise _Invalid("unavailable")
    return line[9:-1].decode("ascii")


def _store(token):
    directory = KEY_FILE.parent
    fd, temporary = tempfile.mkstemp(prefix=".wb-", dir=directory)
    try:
        with os.fdopen(fd, "wb") as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(b"WB_TOKEN=" + token.encode("ascii") + b"\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, KEY_FILE)
        parent = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
    finally:
        Path(temporary).unlink(missing_ok=True)


def _rotate(token):
    candidate = _claims(token)
    if candidate["exp"] <= time.time():
        raise _Invalid("expired")
    try:
        active = _claims(_current())
    except _Invalid:
        raise _Invalid("unavailable") from None
    if candidate["sid"] != active["sid"]:
        raise _Invalid("seller")
    _verify_read(token)
    summary = key_info(token)
    if summary["status"] not in ("read_only", "write"):
        raise _Invalid("expired")
    _store(token)
    return summary


def _read_message(connection):
    limit = MAX_TOKEN + 512
    with connection.makefile("rb") as stream:
        line = stream.readline(limit)
    if not line.endswith(b"\n"):
        raise _Invalid("format")
    value = json.loads(line)
    if not isinstance(value, dict):
        raise _Invalid("format")
    return value


def _send(connection, message):
    connection.sendall(json.dumps(message, separators=(",", ":")).encode() + b"\n")


def _call(message):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(14 if message["op"] == "replace" else 3)
            client.connect(str(SOCKET))
            _send(client, message)
            response = _read_message(client)
    except (OSError, ValueError, RecursionError):
        raise ValueError(ERRORS["unavailable"]) from None
    if response == UNAVAILABLE:
        return UNAVAILABLE.copy()
    if "error" in response:
        code = response["error"]
        raise ValueError(ERRORS[code] if isinstance(code, str) and code in ERRORS else ERRORS["unavailable"])
    status = response.get("status")
    expires = response.get("expires_at")
    fingerprint = response.get("fingerprint")
    if (status not in ("expired", "read_only", "write") or not isinstance(expires, str)
            or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00", expires)
            or not isinstance(fingerprint, str) or not re.fullmatch("[a-f0-9]{64}", fingerprint)):
        raise ValueError(ERRORS["unavailable"])
    return dict(status=status, expires_at=expires, can_publish=status == "write", fingerprint=fingerprint)


def key_status():
    try:
        return _call({"op": "status"})
    except ValueError:
        return UNAVAILABLE.copy()


def replace_key(token):
    # Bound the request before opening the socket. The service validates it again.
    try:
        _claims(token)
    except _Invalid as exc:
        raise ValueError(ERRORS[str(exc)]) from None
    result = _call({"op": "replace", "token": token})
    if result["status"] not in ("write", "read_only"):
        raise ValueError(ERRORS["unavailable"])
    return result


def _handle(connection):
    try:
        request = _read_message(connection)
        if request == {"op": "status"}:
            response = key_info(_current())
        elif request.get("op") == "replace" and set(request) == {"op", "token"}:
            response = _rotate(request["token"])
        else:
            response = {"error": "format"}
    except _Invalid as exc:
        response = {"error": str(exc)}
    except Exception:
        # Do not log exceptions or the request. Provider errors may include credentials.
        response = {"error": "unavailable"}
    _send(connection, response)


def serve():
    import grp

    directory = KEY_FILE.parent
    directory.mkdir(mode=0o700, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid():
        raise RuntimeError("Проверьте владельца каталога службы управления ключом.")
    directory.chmod(0o700)
    if SOCKET.is_socket():
        SOCKET.unlink()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as server:
        server.bind(str(SOCKET))
        try:
            os.chown(SOCKET, -1, grp.getgrnam("afweb").gr_gid)
            SOCKET.chmod(0o660)
            server.listen(8)
            while True:
                connection, _ = server.accept()
                with connection:
                    connection.settimeout(3)
                    try:
                        _handle(connection)
                    except OSError:
                        pass
        finally:
            SOCKET.unlink(missing_ok=True)


if __name__ == "__main__":
    serve()
