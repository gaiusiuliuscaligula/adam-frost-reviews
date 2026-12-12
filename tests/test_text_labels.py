import unittest
from unittest.mock import patch

from app import ai, references, tag_check, tagging as t


def fields(body, pros="", cons=""):
    return dict(review_text=body, pros=pros, cons=cons)


def tags(*names):
    return [{"tag_name": n, "description": n} for n in names]


CATALOG = tags(*t.TOPICS, t.REC, t.REPEAT, t.PRICE, t.POS, t.NEG)


def answers(row, *candidates):
    return set(t.reconcile(candidates, row, CATALOG))


class TextLabels(unittest.TestCase):
    def test_spelling_and_price(self):
        self.assertEqual(answers(fields("Больше Мерит")), {t.LARGE})
        self.assertEqual(answers(fields("Мало-мерит")), {t.SMALL})
        self.assertEqual(answers(fields("Не больше мерит"), t.LARGE), set())
        self.assertEqual(answers(fields("Не соответствует меркам.")), {t.SIZE})
        self.assertEqual(answers(fields("Цена на карточке меньше реальной")), {t.PRICE})
        self.assertEqual(answers(fields("Цена на карточек заказа меньше, а призаказе болше отказ")), {t.PRICE})
        self.assertNotIn(t.PRICE, answers(fields("После покупки упала в цене"), t.PRICE))
        self.assertNotIn(t.PRICE, answers(fields("Очень дорого"), t.PRICE))

    def test_mixed_topics(self):
        self.assertEqual(answers(fields("Куртка хорошая, ткань качественная, рукав коротковат, отказ"),
                                 t.NOT_STYLE, t.SLEEVES), {t.FABRIC, t.CUT})
        self.assertEqual(answers(fields("", "Фурнитура отличная, ткань приятная", "Рукава короткие")),
                         {t.FABRIC, t.HARDWARE_OK, t.CUT})
        self.assertNotIn(t.FABRIC, answers(fields("Ткань не очень хорошая")))
        self.assertNotIn(t.FABRIC, answers(fields("Качество материала среднее")))
        self.assertNotIn(t.CUT, answers(fields("Рукава не короткие")))
        self.assertNotIn(t.SEAM, answers(fields("Хорошо сшита, нитки не торчат"), t.SEAM))
        self.assertEqual(answers(fields("Сидит по фигуре, хорошая посадка, пошив отличный")),
                         {t.TAILOR, t.STITCH})
        self.assertEqual(answers(fields("В груди широко", "Молния отличная", "Дырка в кармане")),
                         {t.HARDWARE_OK, t.SEAM})
        self.assertEqual(answers(fields("Куртка не такая тяжёлая, как ожидала")), {t.LIGHT})
        self.assertNotIn(t.SMALL, answers(fields("Взяли на размер меньше"), t.SMALL))
        self.assertNotIn(t.LARGE, answers(fields("Взяли на размер больше"), t.LARGE))
        self.assertEqual(t.reconcile([], fields("Ткань отличная"), tags("Новая тема")), [])

    def test_secondary_evidence_and_neutral_comments(self):
        for text in ("Взяли на размер меньше", "Заказала побольше размер"):
            self.assertEqual(tag_check.merge([], [t.SIZE], fields(text), CATALOG), [])
        for text in ("Вернули, выбрали другую", "Качество, размер", "Надо мерить. Отказ."):
            self.assertEqual(tag_check.merge([], [t.NEG], fields(text), CATALOG), [])
        self.assertEqual(answers(fields("После недели носки начали отходить карманы по шву"), t.SEAM),
                         {t.SEAM})

    def test_empty_fields_and_reserved_name(self):
        with patch("app.ai.completion") as model:
            self.assertEqual(ai.classify_rows(CATALOG, [fields("\n", "\u00a0", "\t")]), [[]])
            model.assert_not_called()
        for name in ["Без текста", "БЕЗ  теКСТа"]:
            with self.assertRaises(ValueError):
                references.parse_rows("tags", [["Тег", "Описание тега", "Тональность", "Связан с моделью"],
                                                [name, "Служебная", "Положительная", "Нет"]])

    def test_recheck_requires_matching_own_quote(self):
        query = {"r0": fields("", "Спина сухая"), "r1": fields("Без комментариев")}
        out = {"r0": [{"tag": "Защита", "quote": "Спина сухая"},
                      {"tag": "Защита", "quote": "Спина сухая"},
                      {"tag": t.CUT, "quote": "Спина сухая"}],
               "r1": [{"tag": "Защита", "quote": "Спина сухая"}]}
        with patch("app.ai.completion", return_value=out) as complete:
            result = tag_check.supported(tags("Защита", t.CUT), query, complete, ai.InvalidModelOutput)
        self.assertEqual(result["r1"], [])
        self.assertEqual(result["r0"].count("Защита"), 1)
        with self.assertRaises(ai.InvalidModelOutput):
            tag_check.supported(tags("Открытка"), query, complete, ai.InvalidModelOutput)

    @patch("app.ai.completion")
    def test_conditional_second_pass(self, model):
        model.side_effect = [{"r0": [], "r1": [t.REC]},
                             {"r0": [{"quote": "от ветра спасает", "tag": "Ветрозащита"}]}]
        self.assertEqual(ai.classify_rows(tags(t.REC, "Ветрозащита"),
                         [fields("От ветра спасает"), fields("Рекомендую"), fields("")]),
                         [["Ветрозащита"], [t.REC], []])
        self.assertEqual(set(model.call_args.args[1]["reviews"]), {"r0"})
