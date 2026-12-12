"""Short-lived services. Only the AF_RESULT line is forwarded to Airflow."""
import argparse
import json
import logging
import time


JOBS = ("reviews", "products", "tags", "prepare", "classify", "store", "quality", "exports",
        "drafts", "publish")


def run(name):
    if name == "reviews":
        from app.wb import sync_reviews
        counts = sync_reviews()
        counts["completed_streams"] = len(counts.pop("completed"))
        return counts
    if name in ("products", "tags"):
        from app.references import sync_references
        return sync_references(name)
    if name in ("prepare", "classify", "store"):
        from app.ai import prepare_pending, classify_pending, store_pending
        return {"prepare": prepare_pending, "classify": classify_pending, "store": store_pending}[name]()
    if name == "quality":
        from app.quality import check_quality
        return check_quality()
    if name == "exports":
        from app.exports import export_snapshot
        return export_snapshot()
    if name == "drafts":
        from app.auto_replies import prepare_auto_replies
        return prepare_auto_replies()
    if name == "publish":
        from app.auto_publish import publish_pending
        return publish_pending()
    raise ValueError("Unknown job")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("job", choices=JOBS)
    name = parser.parse_args().job
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    start = time.monotonic()
    result = {"job": name, "status": "error"}
    try:
        counts = run(name)
        result.update({k: v for k, v in counts.items() if type(v) is int})
        if name == "quality" and counts["errors"]:
            raise ValueError("Quality check failed")
        result["status"] = "ok"
    except Exception as error:
        # Exception messages can contain SQL values, request URLs or user data.
        result["error"] = type(error).__name__
        raise SystemExit(1) from None
    finally:
        result["elapsed_ms"] = int((time.monotonic() - start) * 1000)
        print("AF_RESULT " + json.dumps(result, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    main()
