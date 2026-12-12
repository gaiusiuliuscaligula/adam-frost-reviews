"""No network, credentials or real buyer data. Every WB request is simulated."""
import unittest
from unittest.mock import MagicMock, patch

import requests

from app import auto_publish as worker


class PublishTest(unittest.TestCase):
    def setUp(self):
        self.db = MagicMock(autocommit=True)
        self.config = dict(revision=4, publish_key="current", auto_limit=2, window="start")
        self.usage = dict(paused=False, used=0)
        self.review = dict(feedback_id="r", input_hash="input", rating=5, nm_id=101)
        self.live = dict(id="r", productValuation=5, answer=None, text="Уютно", pros="", cons="")
        self.draft = dict(body="Желаем вам тёплой зимы!")
        self.reserved = False
        self.audit = []
        self.db.execute.side_effect = self.execute
        self.key = self.mock("key_info", return_value=dict(can_publish=True, fingerprint="current"))
        self.mock("time.sleep")
        self.client = self.mock("requests.Session")
        self.session = self.client.return_value.__enter__.return_value
        self.session.get.return_value.status_code = 200
        self.session.get.return_value.json.return_value = dict(error=False, data=self.live)
        self.session.post.return_value.status_code = 204

    def mock(self, name, **options):
        hook = patch("app.auto_publish." + name, **options)
        self.addCleanup(hook.stop)
        return hook.start()

    def execute(self, statement, params=None):
        cursor = MagicMock()
        if "SELECT revision, publish_key" in statement:
            cursor.fetchone.return_value = self.config
        elif "pg_try_advisory_lock" in statement:
            cursor.fetchone.return_value = {"ok": True}
        elif "AS paused" in statement:
            cursor.fetchone.return_value = self.usage
        elif statement == worker.CANDIDATES:
            cursor.fetchall.return_value = [self.review]
        elif statement == worker.RESERVE:
            cursor.fetchone.return_value = None if self.reserved else {"feedback_id": "r"}
            self.reserved = True
        elif statement == worker.LOCKED:
            cursor.fetchone.return_value = self.draft
        elif "UPDATE ai.reply_publications" in statement:
            self.audit.append(params)
        else:
            self.fail("Unexpected query")
        return cursor

    def run_worker(self):
        return worker.process(self.db, "simulated")

    def test_disabled_or_key_not_authorized(self):
        self.config["publish_key"] = "previous"
        self.assertEqual(self.run_worker()["blocked"], 1)
        self.config["publish_key"] = "current"
        self.key.return_value["can_publish"] = False
        self.assertEqual(self.run_worker()["blocked"], 1)
        self.config = None
        self.assertEqual(self.run_worker()["enabled"], 0)
        self.client.assert_not_called()

    def test_budget_and_cooldown(self):
        self.usage.update(used=2)
        self.assertEqual(self.run_worker()["sent"], 0)
        self.usage.update(used=0, paused=True)
        self.assertEqual(self.run_worker()["throttled"], 1)
        self.client.assert_not_called()

    def test_sends_once_and_only_with_lock(self):
        def submit(*args, **kwargs):
            self.assertTrue(self.reserved)
            self.db.transaction.return_value.__enter__.assert_called_once()
            self.db.transaction.return_value.__exit__.assert_not_called()
            return MagicMock(status_code=204)

        self.session.post.side_effect = submit
        self.assertEqual(self.run_worker()["sent"], 1)
        self.session.get.assert_called_once_with(worker.FEEDBACK, params={"id": "r"},
                                                 allow_redirects=False, timeout=worker.TIMEOUT)
        self.session.post.assert_called_once_with(worker.API + "/answer",
                                                  json={"id": "r", "text": self.draft["body"]},
                                                  timeout=worker.TIMEOUT, allow_redirects=False)
        self.assertEqual(self.audit, [("sent", 204, None, "r")])
        self.assertEqual(self.run_worker()["sent"], 0)
        self.assertEqual(self.session.post.call_count, 1)

    def test_missing_or_changed_review_and_new_wb_answer(self):
        for edit in (dict(id="different"), dict(productValuation=4), dict(answer={"text": "Ответ"}),
                     dict(productDetails={"nmId": 102}), dict(text=[]), {}):
            with self.subTest(field=list(edit)):
                live = self.live | edit
                if not edit:
                    del live["answer"]
                self.session.get.return_value.json.return_value = dict(error=False, data=live)
                self.reserved = False
                self.assertEqual(self.run_worker()["skipped"], 1)
        self.session.post.assert_not_called()

    def test_recheck_changed_or_disabled_before_submit(self):
        self.draft = None
        self.assertEqual(self.run_worker()["skipped"], 1)
        self.session.post.assert_not_called()

    def test_get_failure_can_be_rechecked(self):
        self.session.get.side_effect = requests.ConnectionError()
        self.assertEqual(self.run_worker()["unavailable"], 1)
        self.assertFalse(self.reserved)
        self.session.post.assert_not_called()

    def test_explicit_rate_limit_stops_batch(self):
        for method in (self.session.post, self.session.get):
            self.reserved = False
            method.return_value.status_code = 429
            method.return_value.headers = {"X-Ratelimit-Retry": "300"}
            self.assertEqual(self.run_worker()["throttled"], 1)
            self.assertEqual(self.audit[-1], ("throttled", 429, 300, "r"))
        self.assertEqual(self.session.post.call_count, 1)

    def test_timeout_and_crash_do_not_resend(self):
        self.session.post.side_effect = requests.Timeout()
        self.assertEqual(self.run_worker()["unknown"], 1)
        self.assertEqual(self.audit[-1], ("unknown", None, None, "r"))
        self.run_worker()
        self.assertEqual(self.session.post.call_count, 1)
        self.reserved = False
        self.session.post.side_effect = RuntimeError("simulated abrupt exit")
        with self.assertRaises(RuntimeError):
            self.run_worker()
        self.run_worker()
        self.assertEqual(self.session.post.call_count, 2)

    def test_only_204_is_acknowledged(self):
        for status, expected in [(200, "unknown"), (302, "unknown"), (403, "rejected"),
                                 (408, "unknown"), (502, "unknown")]:
            self.reserved = False
            self.session.post.return_value.status_code = status
            self.assertEqual(self.run_worker()[expected], 1)
