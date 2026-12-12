import unittest
from unittest.mock import patch

from app import ai, tagging as t


def assign(text, *predictions, pros="", cons="", extra=()):
    names = set(t.TOPICS) | {t.POS, t.NEG, t.REC, t.REPEAT, t.PRICE} | set(extra)
    tags = [{"tag_name": name} for name in names]
    return set(t.reconcile(predictions, dict(review_text=text, pros=pros, cons=cons), tags))


class TagRules(unittest.TestCase):
    def test_recommendation_is_not_repurchase(self):
        self.assertEqual(assign("Рекомендую к покупке!", t.REPEAT, t.POS), {t.REC})
        self.assertEqual(assign("Взял бы ещё в другом цвете."), {t.REPEAT})
        for phrase in ("Не купила бы ещё раз", "Купил неделю назад, ещё не носил",
                       "Заказала ещё и шарф", "Перезакажу ещё на размер меньше"):
            self.assertNotIn(t.REPEAT, assign(phrase, t.REPEAT))
        for phrase in ("Не рекомендую", "Не берите!", "Не покупайте!"):
            self.assertEqual(assign(phrase, t.REC), {t.NEG})

    def test_specific_observations_from_both_fields(self):
        self.assertEqual(assign("", t.POS, t.NEG, t.SIZE, t.FIT,
                                pros="Сшита аккуратно", cons="Слишком большая"),
                         {"Понравилось качество пошива", t.LARGE})
        self.assertEqual(assign("Мала", t.SIZE), {t.SMALL})
        self.assertEqual(assign("Не подошёл размер."), {t.SIZE})
        self.assertEqual(assign("Прислали не тот размер", t.SIZE, t.LABEL), {t.SHIPPED})
        self.assertNotIn(t.LARGE, assign("Большой плюс, что не продувает", t.LARGE))
        self.assertNotIn(t.LARGE, assign("Большой минус — плохая молния"))
        self.assertNotIn(t.LOOK, assign("Не очень красивая", t.LOOK))
        self.assertEqual(assign("Неудобные карманы", "Удобные карманы"), {"Слишком маленькие карманы"})

    def test_no_generic_or_fabricated_detail(self):
        self.assertEqual(assign("Куртка отличная!", t.FIT, t.STYLE, t.REC), {t.POS})
        self.assertEqual(assign("Слишком длинные рукава", t.CUT), {t.SLEEVES})
        self.assertEqual(assign("Этих денег не стоит", t.PRICE), {t.NEG})
        self.assertEqual(assign("Когда будет в наличии?"), set())
        self.assertEqual(assign("", t.FIT), set())

    @patch("app.ai.completion")
    def test_new_topic_without_changes_to_code(self, model):
        tags = [dict(tag_name=n, description="Описание") for n in (t.POS, "Сохраняет тепло")]
        model.return_value = {"r0": ["Сохраняет тепло", "Сохраняет тепло", t.POS]}
        rows = [dict(review_text="", pros="Тёплый", cons=""), dict(review_text="", pros="", cons="")]
        self.assertEqual(ai.classify_rows(tags, rows), [["Сохраняет тепло"], []])
        self.assertEqual(list(model.call_args.args[1]["reviews"]), ["r0"])
        model.return_value = {"r0": ["Удалённый тег"]}
        with self.assertRaises(ai.InvalidModelOutput):
            ai.classify_rows(tags, rows)
        model.return_value = {"r0": [1]}
        with self.assertRaises(ai.InvalidModelOutput):
            ai.classify_rows(tags, rows)
