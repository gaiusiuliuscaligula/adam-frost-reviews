"""Credential broker checks with synthetic JWTs, mock sockets and no external I/O."""

import base64
import hashlib
import io
import json
import stat
import unittest
from unittest.mock import MagicMock, patch

import requests

from app import wb_keys as keys


def token(**changes):
    def segment(value):
        return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")

    claims = dict(sid="synthetic-seller", t=False, s=1 << 7, exp=4102444800) | changes
    return ".".join((segment({"alg": "ES256", "typ": "JWT"}), segment(claims), segment("mock")))


def exchange(message):
    connection = MagicMock()
    connection.makefile.return_value = io.BytesIO(json.dumps(message).encode() + b"\n")
    keys._handle(connection)
    return json.loads(connection.sendall.call_args.args[0])


class KeyBrokerTest(unittest.TestCase):
    def setUp(self):
        session = patch("app.wb_keys.requests.Session")
        self.client = session.start().return_value.__enter__.return_value
        self.addCleanup(session.stop)
        response = self.client.get.return_value
        response.status_code = 200
        response.json.return_value = {"error": False, "data": {"feedbacks": []}}
        self.original = token(s=(1 << 7) | (1 << 30))

    def test_permissions_and_metadata(self):
        for raw, status in ((self.original, "read_only"), (token(), "write"), (token(exp=1), "expired")):
            result = keys.key_info(raw)
            self.assertEqual(result["status"], status)
            self.assertEqual(result["can_publish"], status == "write")
            self.assertEqual(result["fingerprint"], hashlib.sha256(raw.encode()).hexdigest())
            self.assertNotIn(raw, str(result))
        self.assertEqual(keys.key_info(token())["expires_at"], "2100-01-01T00:00:00+00:00")
        self.client.get.assert_not_called()

    @patch("app.wb_keys._store")
    @patch("app.wb_keys._current")
    def test_bad_replacements_stop_before_network(self, current, store):
        current.return_value = self.original
        cases = ((token(t=True), "test"), (token(s=1 << 6), "scope"), (token(sid="foreign"), "seller"),
                 (token(exp=1), "expired"), (token(exp="fake"), "format"), (token(sid=""), "format"),
                 (token() + "\nOTHER=bad", "format"), ("a" * 8193, "format"), ("bad.jwt.x", "format"))
        for raw, reason in cases:
            with self.subTest(reason=reason):
                self.assertEqual(exchange({"op": "replace", "token": raw}), {"error": reason})
        self.client.get.assert_not_called()
        store.assert_not_called()

    @patch("app.wb_keys._store")
    @patch("app.wb_keys._current")
    def test_valid_rotation_uses_read_only_probe(self, current, store):
        current.return_value = token(exp=1)
        for raw in (token(), self.original):
            self.assertEqual(exchange({"op": "replace", "token": raw}), keys.key_info(raw))
            self.client.get.assert_called_with(
                "https://feedbacks-api.wildberries.ru/api/v1/feedbacks",
                headers={"Authorization": raw}, params={"take": 1, "skip": 0, "isAnswered": "false"},
                timeout=(3, 6), allow_redirects=False,
            )
            self.assertFalse(self.client.trust_env)
            store.assert_called_with(raw)
        self.client.post.assert_not_called()
        self.client.patch.assert_not_called()

    @patch("app.wb_keys._store")
    @patch("app.wb_keys._current")
    def test_failures_are_redacted_and_previous_key_is_kept(self, current, store):
        current.return_value = self.original
        request = {"op": "replace", "token": token()}
        response = self.client.get.return_value
        for code in (301, 401, 403, 429, 503):
            response.status_code = code
            self.assertIn(exchange(request)["error"], ("network", "rejected"))
        response.status_code = 200
        response.json.return_value = {"error": True, "errorText": token()}
        self.assertEqual(exchange(request), {"error": "rejected"})
        self.client.get.side_effect = requests.Timeout(token())
        self.assertEqual(exchange(request), {"error": "network"})
        store.assert_not_called()
        self.assertEqual(exchange({"op": "status"}), keys.key_info(self.original))
        self.assertEqual(exchange({"op": "read"}), {"error": "format"})

    @patch.object(keys.socket, "AF_UNIX", 1, create=True)
    @patch("app.wb_keys.socket.socket")
    def test_public_client_returns_only_sanitized_metadata(self, factory):
        sock = factory.return_value.__enter__.return_value
        result = keys.key_info(self.original)
        sock.makefile.return_value = io.BytesIO(json.dumps(result | {"secret": self.original}).encode() + b"\n")
        self.assertEqual(keys.replace_key(self.original), result)
        sock.makefile.return_value = io.BytesIO(json.dumps({"error": self.original}).encode() + b"\n")
        with self.assertRaises(ValueError) as caught:
            keys.replace_key(self.original)
        self.assertNotIn(self.original, str(caught.exception))
        sock.connect.side_effect = OSError(self.original)
        self.assertEqual(keys.key_status(), keys.UNAVAILABLE)
        with self.assertRaisesRegex(ValueError, "недоступна"):
            keys.replace_key(self.original)

    @patch.object(keys.os, "O_NOFOLLOW", 0, create=True)
    @patch.object(keys.os, "geteuid", return_value=42, create=True)
    @patch("app.wb_keys.os.fstat")
    @patch("app.wb_keys.os.fdopen")
    @patch("app.wb_keys.os.open")
    def test_file_precedence_and_corruption(self, opened, fdopen, fstat, uid):
        fstat.return_value.st_uid = 42
        fstat.return_value.st_mode = stat.S_IFREG | 0o600
        with patch.dict("os.environ", WB_TOKEN=self.original):
            opened.side_effect = FileNotFoundError()
            self.assertEqual(keys._current(), self.original)
            opened.side_effect = None
            stream = fdopen.return_value.__enter__.return_value
            stream.read.return_value = b"WB_TOKEN=" + token().encode() + b"\n"
            self.assertEqual(keys._current(), token())
            stream.read.return_value += b"EXTRA=value\n"
            self.assertEqual(exchange({"op": "status"}), {"error": "unavailable"})
            fstat.return_value.st_mode = stat.S_IFREG | 0o644
            self.assertEqual(exchange({"op": "status"}), {"error": "unavailable"})

    @patch.object(keys.os, "O_DIRECTORY", 0, create=True)
    @patch("app.wb_keys.Path.unlink")
    @patch("app.wb_keys.os.close")
    @patch("app.wb_keys.os.open", return_value=99)
    @patch("app.wb_keys.os.replace")
    @patch("app.wb_keys.os.fsync")
    @patch.object(keys.os, "fchmod", create=True)
    @patch("app.wb_keys.os.fdopen")
    @patch("app.wb_keys.tempfile.mkstemp", return_value=(8, "temp-name"))
    def test_atomic_save(self, mkstemp, fdopen, chmod, fsync, replace, opened, close, unlink):
        stream = fdopen.return_value.__enter__.return_value
        stream.fileno.return_value = 8
        keys._store(self.original)
        self.assertEqual(mkstemp.call_args.kwargs["dir"], keys.KEY_FILE.parent)
        chmod.assert_called_once_with(8, 0o600)
        stream.write.assert_called_once_with(b"WB_TOKEN=" + self.original.encode() + b"\n")
        self.assertEqual([c.args[0] for c in fsync.call_args_list], [8, 99])
        replace.assert_called_once_with("temp-name", keys.KEY_FILE)
        close.assert_called_once_with(99)
        replace.reset_mock()
        fsync.side_effect = OSError("write failed")
        with self.assertRaises(OSError):
            keys._store(self.original)
        replace.assert_not_called()


if __name__ == "__main__":
    unittest.main()
