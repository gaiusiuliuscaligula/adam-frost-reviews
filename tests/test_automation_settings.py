"""Configuration boundaries. Do not use a real DB, credential or WB request."""
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi import HTTPException
from pydantic import ValidationError

from app import web
from app.reply_settings import SettingsRequest, save_settings


class AutomationSettingsTest(unittest.TestCase):
    def setUp(self):
        self.admin = SimpleNamespace(state=SimpleNamespace(role="admin"))
        self.reader = SimpleNamespace(state=SimpleNamespace(role="reader"))

    def test_defaults_and_selections(self):
        options = SettingsRequest(revision=0)
        self.assertFalse(options.auto_enabled)
        self.assertFalse(options.auto_publish)
        self.assertEqual(options.learning_mode, "published")
        for bad in ({"auto_ratings": []}, {"auto_ratings": [0, 5]}, {"auto_ratings": [5, 5]},
                    {"auto_ratings": [True]}, {"auto_limit": 51}, {"auto_limit": 0},
                    {"auto_models": ["x", "x"]}, {"auto_content": "invalid"},
                    {"auto_publish": "true"}, {"learning_mode": "other"}):
            with self.subTest(bad=bad), self.assertRaises(ValidationError):
                SettingsRequest(revision=0, **bad)

    @patch("app.web.web_db")
    @patch("app.web.key_status")
    def test_read_only_cannot_opt_in(self, status, connect):
        status.return_value = {"can_publish": False, "status": "read_only", "fingerprint": "opaque"}
        options = SettingsRequest(revision=1, auto_enabled=True, auto_publish=True)
        with self.assertRaises(HTTPException) as failure:
            web.update_reply_settings(self.admin, options)
        self.assertEqual(failure.exception.status_code, 422)
        connect.return_value.__enter__.return_value.execute.assert_not_called()
        with self.assertRaises(ValueError):
            save_settings(MagicMock(), options)

    @patch("app.web.web_db")
    @patch("app.web.replace_key")
    def test_key_requires_owner_and_current_version(self, replace, connect):
        args = web.WBKeyRequest(token="synthetic", revision=1)
        self.assertNotIn("synthetic", repr(args))
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchone.return_value = {"revision": 2}
        for user, code in [(self.reader, 403), (self.admin, 409)]:
            with self.assertRaises(HTTPException) as failure:
                web.change_wb_key(user, args)
            self.assertEqual(failure.exception.status_code, code)
        replace.assert_not_called()

    @patch("app.web.list_examples", return_value=[])
    @patch("app.web.read_settings", return_value={"revision": 8, "auto_publish": False})
    @patch("app.web.web_db")
    @patch("app.web.replace_key")
    def test_rotation_disables_publication(self, replace, connect, read, samples):
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchone.return_value = {"revision": 7}
        replace.return_value = {"can_publish": True, "status": "write",
                                "expires_at": None, "fingerprint": "opaque"}
        result = web.change_wb_key(self.admin, web.WBKeyRequest(token="synthetic", revision=7))
        self.assertEqual(set(result["wb"]), {"can_publish", "status", "expires_at"})
        self.assertNotIn("synthetic", str(result))
        self.assertIn("auto_publish=false", db.execute.call_args.args[0])
        self.assertIn("publish_key=NULL", db.execute.call_args.args[0])
