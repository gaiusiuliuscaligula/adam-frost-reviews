"""Set AF_TEST_PG_BIN to a PostgreSQL bin directory for offline SQL integration tests."""
import os
import re
import subprocess
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import HTTPException
from psycopg import sql

from app import auto_publish
from app.auto_replies import CANDIDATES, RESERVE
from app.web import replies


def queue(**filters):
    params = dict(offset=0, q="", rating=None) | filters
    return replies(SimpleNamespace(state=SimpleNamespace(role="reader")), **params)


def automation_checks():
    # Move the unanswered review "a" before activation. The answered "b" and
    # drafted "d" are new enough and match the rating filter but must be skipped.
    yield """
        RESET ROLE;
        UPDATE raw.wb_reviews SET created_at=now()-interval '1 day';
        UPDATE raw.wb_reviews SET created_at=now()-interval '1 minute' WHERE feedback_id IN ('b','d');
        INSERT INTO raw.wb_reviews(feedback_id,nm_id,created_at,payload) VALUES
          ('future',101,now()+interval '1 day','{"productValuation":5}'),
          ('x',101,now()-interval '7 minutes','{"productValuation":5,"photoLinks":[{}]}'),
          ('y',101,now()-interval '6 minutes','{"productValuation":5,"video":{"id":2},"pros":"Ткань"}'),
          ('z',102,now()-interval '5 minutes','{"productValuation":5,"text":"Цвет"}'),
          ('w',101,now()-interval '4 minutes','{"productValuation":2,"cons":"Длина"}');
        SET ROLE afweb;
        UPDATE ai.reply_settings SET auto_since=now()-interval '2 hours', auto_ratings='{1,3,5}';
    """

    def expect(ids, label, budget=10):
        query = CANDIDATES % dict(revision=0, budget=budget,
                                  window="date_bin('10 minutes',now(),'2000-01-01'::timestamptz)")
        return f"""
            DO $$ BEGIN
                IF (SELECT coalesce(string_agg(feedback_id,''),'') FROM ({query}) candidates) <> '{ids}'
                THEN RAISE EXCEPTION 'automatic drafts: {label}'; END IF;
            END $$;
        """

    yield expect("", "disabled by default")
    yield "UPDATE ai.reply_settings SET auto_enabled=true;"
    yield expect("xyz", "date, rating, answer and draft")
    yield expect("xy", "budget", budget=2)
    for content, ids in [("text", "yz"), ("media", "xy"), ("empty", "x"), ("all", "xyz")]:
        yield f"UPDATE ai.reply_settings SET auto_content='{content}';"
        yield expect(ids, content)
    yield "UPDATE ai.reply_settings SET auto_models='{1}';"
    yield expect("xy", "model")
    reserve = RESERVE % dict(feedback_id="'x'", revision=0, input_hash=(
        "(SELECT input_hash FROM mart.reply_inputs WHERE feedback_id='x')")) + ";"
    yield reserve
    yield expect("y", "one attempt per window")
    yield "UPDATE ai.reply_attempts SET attempted_at=now()-interval '1 hour';"
    yield expect("yx", "new before retry")
    yield reserve
    yield "UPDATE ai.reply_attempts SET attempted_at=now()-interval '1 hour';"
    yield expect("y", "maximum two attempts")


def publication_checks():
    yield """
        RESET ROLE;
        INSERT INTO raw.wb_reviews(feedback_id,nm_id,created_at,payload)
        SELECT id, 101, now()-interval '2 minutes', '{"productValuation":5,"text":"Отлично"}'::jsonb
        FROM unnest(ARRAY['ready','editor','edited','unsafe','stale','changed','manual','answered']) id;
        UPDATE raw.wb_reviews SET payload=payload || '{"answer":{"state":"wbRu","text":"Ответ"}}'::jsonb
            WHERE feedback_id='answered';
        SET ROLE afweb;
        UPDATE ai.reply_settings SET publish_since=now()-interval '5 minutes',publish_key='sample';
        INSERT INTO ai.reply_attempts(feedback_id,input_hash,settings_revision,result)
          SELECT feedback_id,input_hash,0,'saved' FROM mart.reply_inputs
          WHERE feedback_id NOT IN ('x','manual');
        INSERT INTO ai.reply_drafts(feedback_id,input_hash,body,model,revision,needs_review,settings_revision)
          SELECT feedback_id,CASE WHEN feedback_id='stale' THEN 'old' ELSE input_hash END,
                 'Спасибо!',CASE WHEN feedback_id='editor' THEN 'editor' ELSE 'test' END,
                 CASE WHEN feedback_id='edited' THEN 2 ELSE 1 END,feedback_id='unsafe',
                 CASE WHEN feedback_id='changed' THEN 1 ELSE 0 END
          FROM mart.reply_inputs ON CONFLICT (feedback_id) DO NOTHING;
        SET ROLE afpublish;
        DO $$ BEGIN
            IF has_schema_privilege('raw','USAGE')
               OR has_column_privilege('ai.reply_settings','auto_publish','UPDATE')
               OR has_column_privilege('ai.reply_drafts','body','UPDATE')
            THEN RAISE EXCEPTION 'excessive publisher privileges'; END IF;
        END $$;
    """
    params = dict(fingerprint="'sample'", revision=0, window="date_trunc('minute',now())", budget=10,
                  feedback_id="'ready'", text="'Отлично'", pros="''", cons="''", media="false",
                  input_hash="(SELECT input_hash FROM mart.reply_queue WHERE feedback_id='ready')")

    def expect(query, count):
        return f"""
            DO $$ BEGIN
                IF (SELECT count(*) FROM ({query}) results) <> {count}
                THEN RAISE EXCEPTION 'unexpected publisher eligibility'; END IF;
            END $$;
        """

    shortlist = auto_publish.CANDIDATES % params
    yield expect(shortlist, 0)
    yield "SET ROLE afweb; UPDATE ai.reply_settings SET auto_publish=true; SET ROLE afpublish;"
    yield expect(shortlist, 1)
    yield expect(auto_publish.CANDIDATES % (params | {"fingerprint": "'other'"}), 0)
    yield auto_publish.RESERVE % params + ";"
    yield expect(shortlist, 0)
    yield expect(auto_publish.LOCKED % params, 1)
    yield expect(auto_publish.LOCKED % (params | {"text": "'Исправлено'"}), 0)
    yield "SET ROLE afweb; UPDATE ai.reply_settings SET auto_publish=false; SET ROLE afpublish;"
    yield expect(auto_publish.LOCKED % params, 0)


class ReplyFiltersTest(unittest.TestCase):
    @patch("app.web.web_db")
    def test_invalid_range(self, connect):
        with self.assertRaises(HTTPException) as error:
            queue(start=date(2026, 1, 2), end=date(2026, 1, 1))
        self.assertEqual(error.exception.status_code, 422)
        connect.assert_not_called()

    @patch("app.web.web_db")
    def test_empty_page_keeps_total(self, connect):
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchall.return_value = [{"n": 23, "feedback_id": None}]
        self.assertEqual(queue(offset=25), {"total": 23, "reviews": [], "has_more": False, "can_edit": False})

    @unittest.skipUnless(os.getenv("AF_TEST_PG_BIN"), "Requires local PostgreSQL binaries")
    @patch("app.web.web_db")
    def test_selection(self, connect):
        # Use a temporary single-user database without a listener or credentials.
        binaries = Path(os.environ["AF_TEST_PG_BIN"])
        migrations = Path(__file__).resolve().parents[1] / "sql"
        roles = ("afweb", "afagent", "afingest", "afexport", "af_manager", "af_reviewer")
        statements = [f"CREATE ROLE {role};" for role in roles]
        statements += [file.read_text(encoding="utf8") for file in sorted(migrations.glob("*.sql"))]
        grants = (migrations.parent / "ops/grants.sql").read_text(encoding="utf8")
        statements.append(grants.replace("ON DATABASE adam_frost", "ON DATABASE postgres"))
        statements.append("""
            INSERT INTO ref.products VALUES (101,'1','Пальто','1','Синий'),(102,'2','Куртка','2','Белый');
            INSERT INTO ref.tags VALUES ('Похвала', 'Общая оценка', 'positive', false);
            INSERT INTO raw.sheet_snapshots(source,content_hash,spreadsheet_id,sheet_gid,rows)
                VALUES ('tags','snapshot','test',0,'[]');
            INSERT INTO ref.sync_state VALUES ('tags','snapshot','current',now(),now());
            INSERT INTO raw.wb_reviews(feedback_id,nm_id,created_at,payload) VALUES
              ('a',101,'2026-01-01 20:59:59+00','{"productValuation":5,"text":"Хорошо","photoLinks":[{}]}'),
              ('b',101,'2026-01-01 21:00:00+00','{"productValuation":3,"pros":"Ткань","video":{"id":1},
                "answer":{"text":"Добрый день","state":"wbRu"}}'),
              ('c',101,'2026-01-02 20:59:59.999+00','{"productValuation":4,"text":" \\u00a0\\n ","photoLinks":[],"video":{},
                "answer":{"text":"Напишите user@example.org","state":"rejectedAntispam"}}'),
              ('d',102,'2026-01-02 21:00:00+00','{"productValuation":1,"cons":"Размер"}'),
              ('e',102,'2026-01-02 21:01:00+00','{"productValuation":2,"answer":{"text":"Спасибо","state":"wbRu"}}');
            INSERT INTO ai.classifications(feedback_id,input_hash,tag_names,model)
                SELECT feedback_id, CASE WHEN feedback_id='d' THEN 'old' ELSE input_hash END,
                       CASE WHEN feedback_id='a' THEN ARRAY['Похвала'] ELSE '{}'::text[] END, 'test'
                FROM mart.tag_inputs WHERE feedback_id <> 'e';
            INSERT INTO ai.reply_drafts(feedback_id,input_hash,body,model) VALUES
              ('b','old',' Добрый   день ','test'),('d','old','Сожалеем.','editor'),('e','old','Благодарим','editor');
            SET ROLE afweb;
            DO $$ BEGIN
                IF has_schema_privilege('raw','USAGE') OR
                   (SELECT answer_text FROM mart.reply_queue WHERE feedback_id='c') <> 'Напишите [email]'
                THEN RAISE EXCEPTION 'reply privacy'; END IF;
            END $$;
        """)
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchall.return_value = [{"n": 0, "feedback_id": None}]
        day = date(2026, 1, 2)
        cases = [
            ("da", {}), ("edcba", dict(answer="all")), ("ecb", dict(answer="answered")),
            ("eb", dict(answer="published")), ("ec", dict(answer="external")), ("b", dict(answer="matched")),
            ("c", dict(answer="rejected")), ("b", dict(q="ДЕНЬ", answer="all")), ("d", dict(q="сожалеем")),
            ("", dict(q="user@example.org", answer="all")), ("a", dict(model_id="1")), ("a", dict(rating=5)),
            ("ce", dict(answer="all", content="empty", sort="oldest")), ("ba", dict(answer="all", content="media")),
            ("dba", dict(answer="all", content="text")), ("d", dict(status="review", answer="all")),
            # Only "b" has a current, completed classification without a topic and nonblank text.
            ("b", dict(answer="all", content="untagged")), ("", dict(content="untagged")),
            ("b", dict(answer="answered", content="untagged", q="ткань", start=day, end=day)),
            ("", dict(answer="all", content="untagged", rating=1)),
            ("", dict(answer="all", content="empty", with_text=True)),
            ("a", dict(status="new")), ("edb", dict(status="draft", answer="all")),
            ("cb", dict(start=day, end=day, answer="all")), ("debca", dict(answer="all", sort="low")),
            ("acbed", dict(answer="all", sort="high")),
        ]
        for index, (ids, params) in enumerate(cases):
            queue(**params)
            query, bindings = db.execute.call_args.args
            query = query % {k: sql.Literal(v).as_string() for k, v in bindings.items()}
            statements.append(f"""
                DO $$ BEGIN
                    IF NOT (SELECT max(n) = {len(ids)} AND coalesce(string_agg(feedback_id,''),'') = '{ids}'
                            FROM ({query}) results)
                    THEN RAISE EXCEPTION 'filter case {index}'; END IF;
                END $$;
            """)
            if params == {"answer": "all"}:
                statements.append(f"""
                    DO $$ BEGIN
                        IF (SELECT count(*) FROM ({query}) q WHERE
                             has_text IS DISTINCT FROM (feedback_id IN ('a','b','d'))
                          OR service_tag IS DISTINCT FROM CASE WHEN feedback_id IN ('c','e') THEN 'Без текста' END
                          OR classification_complete IS DISTINCT FROM (feedback_id IN ('a','b','c'))
                          OR tag_names IS DISTINCT FROM CASE WHEN feedback_id='a' THEN ARRAY['Похвала'] ELSE '{{}}'::text[] END
                        ) <> 0 THEN RAISE EXCEPTION 'reply tag and text metadata'; END IF;
                    END $$;
                """)
        statements.extend(automation_checks())
        statements.extend(publication_checks())
        statements.append("SELECT 'queue_checks_passed';")
        script = "\n".join(" ".join(re.sub(r"--[^\n]+", "", s).splitlines()) for s in statements)
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "db"
            subprocess.run([binaries / "initdb", "--no-sync", "--no-locale", "-U", "postgres",
                            "-E", "UTF8", "-A", "reject",
                            "-D", db_path], capture_output=True, check=True)
            result = subprocess.run([binaries / "postgres", "--single", "-D", db_path,
                                     "-c", "exit_on_error=on", "postgres"],
                                    input=(script + "\n").encode(), capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr.decode(errors="replace"))
            self.assertIn(b"queue_checks_passed", result.stdout)
