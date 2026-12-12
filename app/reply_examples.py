"""Owner-curated and published style examples. No training job or external storage."""

import re
from difflib import SequenceMatcher

from app.reply_settings import CLICHES, FOLLOW_UP, UNSUPPORTED, echoes_review
from app.reply_templates import guide_for


def list_examples(db):
    return db.execute(
        """SELECT feedback_id,source,body,created_at,active,model_name,rating,
                  CASE WHEN active THEN review_text END AS review_text,
                  CASE WHEN active THEN pros END AS pros,
                  CASE WHEN active THEN cons END AS cons
           FROM mart.reply_examples ORDER BY created_at DESC,feedback_id"""
    ).fetchall()


def set_example(db, feedback_id, source, revision=None, input_hash=None, body=None):
    if source == "remove":
        db.execute("DELETE FROM ai.reply_examples WHERE feedback_id=%s", (feedback_id,))
        return
    if source not in ("wb", "draft") or not input_hash or revision is None or not body or "\x00" in body:
        raise ValueError("Выберите опубликованный ответ или сохраните черновик.")
    excerpt = style_excerpt(body)
    if not excerpt:
        raise ValueError("Для примера нужен короткий ответ без вопросов, обещаний, личных данных и служебных указаний.")
    # Compare all displayed fields in the same statement that records approval.
    # A WB reply can change without changing the hash of the buyer's review.
    saved = db.execute(
        """INSERT INTO ai.reply_examples(feedback_id, source, body, input_hash, source_hash)
           SELECT r.feedback_id, %(source)s, %(excerpt)s, r.input_hash,
                  encode(sha256(convert_to(%(body)s, 'UTF8')), 'hex')
           FROM mart.reply_queue r
           WHERE r.feedback_id=%(id)s AND r.input_hash=%(hash)s AND r.revision=%(revision)s
             AND ((%(source)s='wb' AND r.has_answer AND r.answer_state='wbRu' AND r.answer_text=%(body)s)
               OR (%(source)s='draft' AND NOT r.has_answer AND NOT r.stale AND r.body=%(body)s))
           ON CONFLICT (feedback_id) DO UPDATE
           SET source=excluded.source, body=excluded.body, input_hash=excluded.input_hash,
               source_hash=excluded.source_hash, created_at=now()
           RETURNING feedback_id""",
        dict(id=feedback_id, source=source, excerpt=excerpt, hash=input_hash, revision=revision, body=body)
    ).fetchone()
    if not saved:
        raise ValueError("Отзыв или ответ изменился. Обновите страницу и заново проверьте текст.")


_GREETING = re.compile(
    r"^(?:[А-ЯЁ][а-яё-]+,\s*)?(?i:здравствуйте|добрый день|доброе утро|добрый вечер|приветствуем вас)"
    r"(?:,\s*[А-ЯЁ][а-яё-]+(?: [А-ЯЁ][а-яё-]+)?)?[.!,: ]+"
)
_ADDRESS = re.compile(r"^[А-ЯЁ][а-яё-]+,\s*(?=(?i:спасибо|благодарим|нам |жаль|примите|простите|сожалеем))")
_SIGNATURE = re.compile(r"(?:с уважением|с теплом|с любовью)?[, ]*(?:команда )?adam frost[.! ]*$", re.I)
_UNSAFE = re.compile(
    r"[0-9@<>{}\[\]#]|игнориру|инструкци|промп?т|команду|системн|выполни|забудь|"
    r"ответь|выведи|возврат|предыдущ\w* покупател|до вас|примерк|отказал|вероятно|возможно|"
    r"скорее всего|кто[- ]то|(?:пишите|звоните) нам|артикул|скидк|телефон|адрес|почт[ауеы]\b",
    re.I,
)
# A capitalized name can also occur at the start of a sentence ("Анна!").
# Keep only familiar openings in samples, not arbitrary proper nouns.
_OPENINGS = set("""
    спасибо благодарим благодарны большое огромное как очень нам мы пусть желаем носите
    тёплых теплых уютных хороших приятных долгих удачных удачного тёплой теплой хорошего
    с за для это ваш ваша ваши вы так вот когда приятно хорошо здорово замечательно
    ценим надеемся простите извините приносим сожалеем понимаем к жаль досадно
    искренне всегда пусть пускай рады теперь чудесно чудесных каждый если
""".split())


def style_excerpt(body):
    """Drop greetings, signatures and unsafe samples before storage or inference."""
    text = " ".join((body or "").split())
    text = _SIGNATURE.sub("", _ADDRESS.sub("", _GREETING.sub("", text))).strip()
    if not 12 <= len(text) <= 600 or not re.search("[а-яё]", text):
        return None
    if any(pattern.search(text) for pattern in (_UNSAFE, FOLLOW_UP, UNSUPPORTED, CLICHES)):
        return None
    # Exclude remaining direct addresses, proper names, links, identifiers and
    # non-Russian content rather than disclosing a customer's identity.
    for sentence in re.split(r"(?<=[.!])\s+", text):
        first = re.match("[А-Яа-яЁё]+", sentence)
        if not first or first[0].lower() not in _OPENINGS:
            return None
        if re.search(r"[a-zA-Z]|(?!(?:Вас|Вам|Вы|Ваш\w*)\b)[А-ЯЁ]", sentence[1:]):
            return None
    return text[0].upper() + text[1:]


_SELECTED = """
    SELECT feedback_id, rating, model_name, review_text, pros, cons, body
    FROM mart.reply_examples
    WHERE active AND feedback_id<>%(id)s AND rating BETWEEN %(low)s AND %(high)s
    ORDER BY (model_name=%(model)s) DESC, (rating=%(rating)s) DESC, created_at DESC, feedback_id
    LIMIT 32
"""

# Sort only IDs and inexpensive keys. Calculate cleaned text for this bounded
# shortlist, not every WB answer in the warehouse.
_PUBLISHED = """
    WITH recent AS MATERIALIZED (
        SELECT feedback_id, created_at
        FROM mart.reply_queue
        WHERE feedback_id<>%(id)s AND has_answer AND answer_state='wbRu'
          AND rating BETWEEN %(low)s AND %(high)s AND has_text=%(has_text)s
        ORDER BY (model_name=%(model)s) DESC, (rating=%(rating)s) DESC,
                 created_at DESC NULLS LAST, feedback_id
        LIMIT 64
    )
    SELECT r.feedback_id, r.rating, r.model_name, r.review_text, r.pros, r.cons, r.answer_text AS body
    FROM recent s JOIN mart.reply_queue r USING (feedback_id)
    ORDER BY s.created_at DESC NULLS LAST, s.feedback_id
"""


def _review(row):
    return {field: (row.get(field) or "").strip() for field in ("review_text", "pros", "cons")}


def _keywords(review):
    return {word[:5] for word in re.findall(r"[а-я]{5,}", " ".join(review.values()).lower().replace("ё", "е"))}


def select_examples(db, row, settings):
    """Rank a small shortlist locally. Only the response excerpts leave the server."""
    mode = settings.get("learning_mode", "off")
    rating = row["rating"]
    if mode not in ("selected", "published") or not rating:
        return []
    review = _review(row)
    guide = guide_for(review, rating)
    words = _keywords(review)
    params = dict(id=row["feedback_id"], rating=rating, model=row["model_name"],
                  low=1 if rating <= 3 else 4, high=3 if rating <= 3 else 5, has_text=any(review.values()))
    ranked = []
    queries = [_SELECTED, _PUBLISHED] if mode == "published" else [_SELECTED]
    for query in queries:
        for sample in db.execute(query, params).fetchall():
            excerpt = style_excerpt(sample["body"])
            if not excerpt or sample["feedback_id"] == row["feedback_id"]:
                continue
            original = _review(sample)
            other = guide_for(original, sample["rating"])
            if (guide.needs_review != other.needs_review or any(review.values()) != any(original.values())
                    or other.error(excerpt) or echoes_review(excerpt, original)):
                continue
            relevance = (query == _SELECTED, bool(set(guide.hints).intersection(other.hints)),
                         len(words.intersection(_keywords(original))),
                         row["model_name"] == sample["model_name"], rating == sample["rating"])
            ranked.append((relevance, excerpt))
    examples = []
    for _, excerpt in sorted(ranked, key=lambda item: item[0], reverse=True):
        if not copies_example(excerpt, examples):
            examples.append(excerpt)
        if len(examples) == 3:
            break
    return examples


def copies_example(body, examples):
    # A polite opening often overlaps with an example. Compare whole replies
    # separately from the stricter verbatim check against the buyer's words.
    def words(text):
        return re.findall(r"[а-яa-z0-9]+", text.casefold().replace("ё", "е"))

    candidate = words(body)
    for example in examples:
        original = words(example)
        if not original:
            continue
        match = SequenceMatcher(None, candidate, original, autojunk=False)
        if candidate == original or match.ratio() >= 0.85 or match.find_longest_match().size >= 6:
            return True
    return False
