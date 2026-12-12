"""Regression tests for the review pipeline. All input data is synthetic."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from psycopg import sql

from app import ai, quality, references, wb


ROOT = Path(__file__).resolve().parents[1]


def schema_sql():
    ddl = [f.read_text(encoding="utf8") for f in sorted((ROOT / "sql").glob("*.sql"))]
    grants = (ROOT / "ops/grants.sql").read_text(encoding="utf8")
    return [*ddl, grants.replace("ON DATABASE adam_frost", "ON DATABASE postgres")]


@contextmanager
def offline_database():
    """Run SQL in one disposable cluster, without network listeners or credentials."""
    binaries = Path(os.environ["AF_TEST_PG_BIN"])
    with tempfile.TemporaryDirectory() as tmp:
        db_path = Path(tmp) / "db"
        subprocess.run([binaries / "initdb", "--no-sync", "--no-locale", "-U", "postgres",
                        "-E", "UTF8", "-A", "reject", "-D", db_path], capture_output=True, check=True)

        def run(statements, query=None):
            # Hex preserves JSON strings across the standalone backend's COPY escaping.
            if query:
                statements = [*statements, f"""
                    COPY (SELECT 'RESULT', encode(convert_to(row_to_json(t)::text,'UTF8'),'hex')
                          FROM ({query}) AS t) TO STDOUT;
                """]
            script = "\n".join(" ".join(re.sub(r"--[^\n]+", "", s).splitlines()) for s in statements)
            result = subprocess.run([binaries / "postgres", "--single", "-D", db_path,
                                     "-c", "exit_on_error=on", "postgres"],
                                    input=(script + "\n").encode(), capture_output=True)
            if result.returncode:
                raise AssertionError(result.stderr.decode(errors="replace"))
            if query:
                value, = re.findall(rb"RESULT\t([0-9a-f]+)", result.stdout)
                return json.loads(bytes.fromhex(value.decode()))
            return result.stdout

        roles = ("afweb", "afagent", "afingest", "afexport", "af_manager", "af_reviewer")
        schema = [f"CREATE ROLE {role};" for role in roles]
        run(schema + schema_sql())
        yield run


@patch.dict(os.environ, DATABASE_URL="offline", AGENT_DATABASE_URL="offline",
            TAG_BATCH_SIZE="2", TAG_RUN_LIMIT="2")
class PipelineTest(unittest.TestCase):
    @patch("app.quality.psycopg.connect")
    def test_partial_or_missing_article_matches(self, connect):
        db = connect.return_value.__enter__.return_value
        for raw, matched, errors in [(5, 4, 0), (5, 0, 1), (0, 0, 1), (5, 6, 1)]:
            db.execute.return_value.fetchone.return_value = dict(
                raw_reviews=raw, reviews=matched, products=2, tags=3, pending=1,
                duplicate_tags=0, unknown_tags=0, duplicate_reviews=0)
            result = quality.check_quality()
            self.assertEqual(result["errors"], errors)
            self.assertEqual(result["unmatched_reviews"], raw - matched)

    @patch("app.ai.classify_rows")
    @patch("app.ai.psycopg.connect")
    def test_bad_item_can_retry_without_blocking_good_items(self, connect, classify):
        db = connect.return_value.__enter__.return_value
        db.execute.return_value.fetchone.return_value = {"ok": True}
        rows = [{"feedback_id": key, "input_hash": key} for key in ("a", "b")]
        db.execute.return_value.fetchall.side_effect = [[{"tag_name": "T"}], rows]
        cursor = db.cursor.return_value.__enter__.return_value
        cursor.rowcount = 1
        # First batch fails. Its first half succeeds, the second fails twice.
        classify.side_effect = [ai.InvalidModelOutput, [["T"]], ai.InvalidModelOutput,
                                ai.InvalidModelOutput]
        with self.assertLogs(level="WARNING"):
            self.assertEqual(ai.classify_pending(), {"classified": 1, "pending_retry": 1})
        self.assertEqual(cursor.executemany.call_args.args[1], [(["T"], ai.model_name(), "a", "a")])
        db.execute.return_value.fetchall.side_effect = [[{"tag_name": "T"}], rows]
        classify.side_effect = ai.ModelUnavailable
        with self.assertRaises(ai.ModelUnavailable):
            ai.classify_pending()

    @unittest.skipUnless(os.getenv("AF_TEST_PG_BIN"), "Requires local PostgreSQL binaries")
    @patch("app.ai.completion")
    @patch("app.references.fetch_sheet")
    @patch("app.ai.psycopg.connect")
    def test_new_sheet_tag_reclassifies_history_once(self, connect, fetch_sheet, completion):
        header = ["Тег", "Описание тега", "Тональность", "Связан с моделью"]
        size = ["Подошёл размер", "Размер подошёл", "положительная", "да"]
        fabric = ["Ткань", "Понравилась ткань", "положительная", "да"]
        pockets = ["Карманы", "Неудобные карманы", "отрицательная", "да"]
        db = connect.return_value.__enter__.return_value
        cursor = db.cursor.return_value.__enter__.return_value
        statements = ["""
            INSERT INTO ref.products VALUES (101,'1','Парка','1','Синий');
            INSERT INTO raw.wb_reviews(feedback_id,nm_id,created_at,payload) VALUES
              ('old',101,'2020-01-01','{"pros":"Размер подошёл","cons":"Неудобные карманы"}'),
              ('new',101,'2026-01-01','{"text":"Понравилась ткань"}'),
              ('blank',101,'2026-01-02','{}');
        """]

        # Collect actual SQL from the sheet synchronizer and classifier. The
        # standalone backend executes each phase and returns its persisted state.
        def execute(query, params=()):
            statements.append(query % tuple(sql.Literal(x).as_string() for x in params) + ";")

        def batch(query, rows):
            for params in rows:
                execute(query, params)
            cursor.rowcount = len(rows)

        cursor.execute.side_effect = execute
        cursor.executemany.side_effect = batch
        db.execute.return_value.fetchone.return_value = {"ok": True}
        previous = None
        with offline_database() as run:
            for index, sheet in enumerate(([size, fabric], [size, fabric, pockets],
                                           [pockets, fabric, size], [pockets, fabric, size])):
                changed = index < 2
                fetch_sheet.return_value = ("fake-sheet", 1, [header, *sheet])
                cursor.fetchone.return_value = (previous["normalized_hash"],) if previous else None
                statements.append("SET ROLE afingest;")
                references.sync_references("tags")
                statements.append("SET ROLE afagent;")
                ai.prepare_pending()
                statements.extend([db.execute.call_args.args[0] + ";", "RESET ROLE;"])
                state = run(statements, """
                    SELECT (SELECT jsonb_agg(t) FROM mart.tags t) AS tags,
                           (SELECT jsonb_agg(q ORDER BY q.created_at DESC)
                            FROM ai.classification_stage s JOIN mart.tag_queue q USING(feedback_id,input_hash)
                            WHERE s.tag_names IS NULL) AS rows,
                           (SELECT count(*) FROM mart.review_tags) AS visible,
                           (SELECT pending FROM mart.pipeline_quality) AS pending
                """)
                statements.clear()
                self.assertEqual(state["pending"], 3 if changed else 0)
                self.assertEqual(state["visible"], 0 if changed else 3)
                rows = state["rows"] or []
                self.assertEqual([r["feedback_id"] for r in rows], ["new", "old"] if changed else [])
                db.execute.return_value.fetchall.side_effect = [state["tags"], rows]
                completion.reset_mock()
                completion.return_value = {"r0": ["Ткань"], "r1": ["Подошёл размер"]}
                if index:
                    completion.return_value["r1"] += ["Карманы", "Карманы"]
                statements.append("SET ROLE afagent;")
                self.assertEqual(ai.classify_pending()["classified"], 2 if changed else 0)
                if changed:
                    completion.assert_called_once()
                    request = completion.call_args.args[1]
                    self.assertEqual(set(request["dictionary"]), {row[0] for row in sheet})
                    self.assertEqual(request["reviews"]["r1"]["cons"], "Неудобные карманы")
                else:
                    completion.assert_not_called()
                ai.store_pending()
                statements.extend([db.execute.call_args.args[0] + ";", "RESET ROLE;"])
                current = run(statements, """
                    SELECT content_hash, normalized_hash,
                           (SELECT jsonb_agg(c ORDER BY feedback_id) FROM ai.classifications c) AS stored,
                           (SELECT array_agg(tag_name ORDER BY tag_name) FROM mart.review_tags
                            WHERE feedback_id='old') AS old_tags,
                           (SELECT row_to_json(p) FROM mart.pipeline_quality p) AS quality
                    FROM ref.sync_state WHERE source='tags'
                """)
                statements.clear()
                self.assertCountEqual(current["old_tags"],
                                      ["Подошёл размер", "Карманы"] if index else ["Подошёл размер"])
                self.assertEqual(len(current["stored"]), 3)
                metrics = current["quality"]
                self.assertEqual(metrics["review_tags"], 3 if index else 2)
                for field in ("pending", "duplicate_reviews", "duplicate_tags", "unknown_tags"):
                    self.assertEqual(metrics[field], 0)
                if previous:
                    self.assertEqual(current["content_hash"] == previous["content_hash"], index == 3)
                    self.assertEqual(current["normalized_hash"] == previous["normalized_hash"], not changed)
                    if not changed:
                        self.assertEqual(current["stored"], previous["stored"])
                previous = current

    @unittest.skipUnless(os.getenv("AF_TEST_PG_BIN"), "Requires local PostgreSQL binaries")
    def test_service_label_and_partial_text_coverage(self):
        setup = r"""
            SET TIME ZONE 'UTC';
            INSERT INTO ref.products VALUES (101,'1','Парка','1','Синий');
            INSERT INTO ref.tags VALUES ('A','a','positive',true);
            INSERT INTO raw.sheet_snapshots VALUES ('tags','h','test',1,'[]');
            INSERT INTO ref.sync_state VALUES ('tags','h','v1',now(),now());
            INSERT INTO raw.wb_reviews(feedback_id,nm_id,created_at,payload) VALUES
              ('empty',101,'2026-01-01','{"text":" \t\n","pros":"\u00a0","cons":"\u202f","productValuation":5}'),
              ('empty_pending',101,'2026-01-01','{"text":null,"photoLinks":[{}]}'),
              ('tagged',101,'2026-01-01','{"pros":"A","productValuation":4}'),
              ('untagged',101,'2026-01-01','{"cons":"?","productValuation":2}'),
              ('pending',101,'2026-01-01','{"text":"A","productValuation":3}');
            INSERT INTO ai.classifications(feedback_id,input_hash,tag_names,model)
            SELECT feedback_id,input_hash,
                   CASE WHEN feedback_id='tagged' THEN '{A}'::text[] ELSE '{}'::text[] END,'test'
            FROM mart.tag_inputs WHERE feedback_id IN ('empty','tagged','untagged');
        """
        checks = """
            SELECT
               (SELECT count(*) FROM mart.review_labels) AS labels,
               (SELECT count(*) FROM mart.review_labels WHERE is_service AND sentiment IS NULL
                     AND tag_name='Без текста' AND feedback_id IN ('empty','empty_pending')) AS service,
               (SELECT count(*) FROM mart.review_tags) AS topics,
               (SELECT count(*) FROM mart.tags) AS dictionary,
               (SELECT count(*) FROM mart.reviews WHERE has_text=(service_tag IS NULL)) AS consistent,
               (SELECT count(*) FROM mart.reviews WHERE NOT has_text) AS empty,
               (SELECT row_to_json(d) FROM mart.dashboard_daily d) AS daily
        """
        with offline_database() as run:
            result = run([setup, "SET ROLE af_reviewer; BEGIN READ ONLY;"], checks)
            # A repeated migration must retain grants and not reset classifications.
            self.assertEqual(run([*schema_sql(), "SET ROLE af_reviewer;"], checks), result)
            self.assertEqual(result.pop("daily"), dict(
                day="2026-01-01", model_id="1", total_reviews=5, tagged_reviews=1, processed_reviews=3,
                rating_sum=14, rated_reviews=4, critical_reviews=0, empty_reviews=2,
                empty_rating_sum=5, empty_rated_reviews=1, empty_processed_reviews=1,
                untagged_text_reviews=1, untagged_text_rating_sum=2, untagged_text_rated_reviews=1))
            self.assertEqual(result, dict(labels=3, service=2, topics=1, dictionary=1, consistent=5, empty=2))
            reply = run(["SET ROLE afweb;"], """
                SELECT count(*) AS total, count(*) FILTER (WHERE NOT has_text) AS empty,
                       count(*) FILTER (WHERE has_photo AND NOT has_text) AS photo_only
                FROM mart.reply_queue
            """)
            self.assertEqual(reply, dict(total=5, empty=2, photo_only=1))
            changed = run(["""
                UPDATE raw.wb_reviews SET payload=payload || '{"pros":"A"}' WHERE feedback_id='empty';
                SET ROLE af_reviewer;
            """], checks)
            self.assertEqual(changed["service"], 1)
            self.assertEqual(changed["daily"]["empty_rating_sum"], 0)
            self.assertEqual(changed["daily"]["empty_processed_reviews"], 0)
            self.assertEqual(changed["daily"]["untagged_text_reviews"], 1)

    @unittest.skipUnless(os.getenv("AF_TEST_PG_BIN"), "Requires local PostgreSQL binaries")
    @patch("app.ai.psycopg.connect")
    def test_two_passes_and_read_only_checks(self, connect):
        # Capture production SQL without a network connection. Execute the two
        # passes and the customer queries in a disposable single-user cluster.
        db = connect.return_value.__enter__.return_value
        ai.prepare_pending()
        prepare = db.execute.call_args.args[0] + ";"
        ai.store_pending()
        store = db.execute.call_args.args[0] + ";"
        statements = ["""
            INSERT INTO ref.products VALUES (101,'1','Парка','1','Синий'),(102,'1','Парка','2','Белый');
            INSERT INTO ref.tags VALUES ('A','a','positive',true), ('B','b','negative',true),
                                        ('C','c','negative',false);
            INSERT INTO raw.sheet_snapshots VALUES ('tags','h','test',1,'[]');
            INSERT INTO ref.sync_state VALUES ('tags','h','v1',now(),now());
        """]
        page = [
            dict(id="a", productDetails={"nmId": 101}, createdDate="2026-01-01T20:59:59Z",
                 text="Парка", pros="A", cons="B C", productValuation=4),
            dict(id="b", productDetails={"nmId": 102}, createdDate="2026-01-01T21:00:00Z",
                 text=" \n\u00a0", pros="\t", cons="\u202f", productValuation=5),
            dict(id="c", productDetails={"nmId": 102}, createdDate="2026-01-02T11:00:00Z",
                 text="Без подходящего тега", productValuation=2),
            dict(id="d", productDetails={"nmId": 102}, createdDate="2026-01-02T12:00:00Z",
                 pros="A", productValuation=5),
            dict(id="e", productDetails={"nmId": 999}, createdDate="2026-01-02T15:00:00Z"),
        ]
        page.append(page[0])  # the API can repeat an item inside or across pages
        ingest = wb.STORE_PAGE % (sql.Literal(json.dumps(page)).as_string(), "'recent_unanswered'")
        for _ in range(2):
            statements.extend(["SET ROLE afingest;", ingest + ";", "SET ROLE afagent;", prepare, """
                UPDATE ai.classification_stage SET model='test', classified_at=now(),
                  tag_names=CASE feedback_id WHEN 'a' THEN '{A,B,C}'::text[]
                                             WHEN 'd' THEN '{A}'::text[] ELSE '{}'::text[] END
                WHERE tag_names IS NULL;
            """, store, """
                RESET ROLE;
                DO $$ BEGIN
                    IF (SELECT count(*) FROM raw.wb_review_versions) <> 5
                       OR (SELECT count(*) FROM raw.wb_reviews) <> 5
                       OR (SELECT count(*) FROM ai.classifications) <> 4
                       OR (SELECT count(*) FROM ai.classifications WHERE model='empty') <> 1
                       OR (SELECT count(*) FROM mart.review_tags) <> 4
                       OR (SELECT count(*) FROM mart.tag_queue) <> 0
                       OR (SELECT count(*) FROM mart.daily_models
                           WHERE day = '2026-01-02' AND total_reviews=3 AND tagged_reviews=1) <> 1
                    THEN RAISE EXCEPTION 'unexpected counts on repeat ingestion'; END IF;
                END $$;
            """])
        statements.append("""
            SET ROLE af_reviewer;
            BEGIN READ ONLY;
            DO $$ BEGIN
                IF has_schema_privilege('raw','USAGE')
                   OR has_table_privilege('ai.classifications','INSERT,UPDATE,DELETE,TRUNCATE')
                   OR has_table_privilege('ref.products','INSERT,UPDATE,DELETE,TRUNCATE')
                   OR has_table_privilege('ref.tags','INSERT,UPDATE,DELETE,TRUNCATE')
                   OR has_table_privilege('mart.review_labels','INSERT,UPDATE,DELETE')
                   OR has_table_privilege('ai.reply_settings','SELECT')
                THEN RAISE EXCEPTION 'unexpected reviewer grants'; END IF;
            END $$;
        """)
        checks = (ROOT / "examples/checks.sql").read_text(encoding="utf8")
        checks = checks.replace("(now() AT TIME ZONE 'Europe/Moscow')::date", "DATE '2026-01-02'")
        queries = [q for q in re.sub(r"--[^\n]*", "", checks).split(";") if q.strip()]
        expected = [
            "count(*)=1",
            "bool_and(raw_reviews=5 AND reviews=4 AND pending=0 AND review_tags=4)",
            "bool_and(duplicate_reviews+duplicate_classifications+duplicate_stored_tags+duplicate_visible_tags=0)",
            "count(*)=2 AND bool_and(total_reviews=4 AND tagged_reviews=2 AND critical_reviews=1 "
            "AND critical_pct=50 AND average_rating=4 AND coverage_pct=50 AND text_reviews=3 "
            "AND empty_reviews=1 AND untagged_text_reviews=1 AND text_coverage_pct=66.7)",
            "count(*)=3 AND bool_and(tagged_reviews=2 AND share_pct=CASE tag_name WHEN 'A' THEN 100 ELSE 50 END)",
            "count(*) FILTER (WHERE tag_name IN ('B','C') AND share_pct=50 AND tagged_reviews=2)=1",
            "count(*)=0",
            "count(*)=4 AND count(*) FILTER (WHERE classification='Без подходящих тегов' AND has_text)=1 "
            "AND count(*) FILTER (WHERE service_tag='Без текста' AND NOT has_text AND classification_complete)=1",
        ]
        self.assertEqual(len(queries), len(expected))
        for n, (query, condition) in enumerate(zip(queries, expected), 1):
            statements.append(f"""
                DO $$ BEGIN
                    IF (SELECT {condition} FROM ({query}) t) IS NOT TRUE
                    THEN RAISE EXCEPTION 'customer SQL check {n}'; END IF;
                END $$;
            """)
        statements.append("""
            COMMIT;
            RESET ROLE;
            UPDATE raw.wb_reviews SET payload = payload || '{"cons":"changed"}' WHERE feedback_id='a';
            DO $$ BEGIN
                IF (SELECT pending FROM mart.pipeline_quality) <> 1
                   OR EXISTS (SELECT FROM mart.review_tags WHERE feedback_id='a')
                THEN RAISE EXCEPTION 'stale tags still visible'; END IF;
            END $$;
            SELECT 'pipeline_checks_passed';
        """)
        with offline_database() as run:
            self.assertIn(b"pipeline_checks_passed", run(statements))
