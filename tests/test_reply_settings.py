"""Local tests for draft generation. No provider, WB access or credentials required."""
import unittest
from unittest.mock import patch

from pydantic import ValidationError

from app.ai import InvalidModelOutput, ModelUnavailable, draft_for, generate_reply
from app.reply_settings import ReplyOptions, SettingsRequest
from app.reply_templates import guide_for


class ReplySettingsTest(unittest.TestCase):
    def setUp(self):
        self.settings = ReplyOptions().model_dump()
        self.row = dict(review_text="Гуляли с дочкой почти до темноты. В куртке очень удобно.",
                        pros="", cons="", product_name="Куртка", model_name="Модель", rating=5)

    def test_invalid_settings(self):
        for case in (dict(tone="excited"), dict(max_chars=601), dict(max_chars=119),
                     dict(allow_emoji="false"), dict(prompt=" "), dict(signature="a\nb"),
                     dict(signature="а" * 61), dict(prompt="а" * 6001), dict(api_key="unexpected")):
            with self.subTest(case=next(iter(case))), self.assertRaises(ValidationError):
                SettingsRequest(revision=0, **case)

    @patch("app.ai.completion")
    def test_praise_with_media(self, call):
        row = self.row | dict(has_photo=True, has_video=True,
                              review_text="Подробно расскажу про посадку. Особенно оценила манжеты и удобные карманы.")
        call.return_value = {"reply": "Спасибо за такие тёплые слова!! Уютных прогулок!", "needs_review": False}
        body, flag = generate_reply(row, self.settings, examples=["Спасибо за такие подробности. Вы помогли нам!"])
        self.assertEqual((body, flag), ("Спасибо за такие тёплые слова! Уютных прогулок.", False))
        self.assertEqual(call.call_count, 1)
        self.assertTrue(call.call_args.args[1]["has_video"])
        self.assertTrue(call.call_args.args[1]["has_photo"])

    @patch("app.ai.completion")
    def test_safe_style_issue_is_manual_only(self, call):
        safe = "Рады, что вам было тепло на прогулке! Спасибо за добрые слова."
        call.side_effect = [{"reply": safe, "needs_review": False},
                            {"reply": "Напишите нам в чат.", "needs_review": False}]
        self.assertEqual(generate_reply(self.row, self.settings), (safe, True))
        self.assertEqual(call.call_count, 2)

    @patch("app.ai.completion")
    def test_template_never_overwrites_or_auto_sends(self, call):
        call.return_value = {"reply": "Что понравилось? Уточните, пожалуйста.", "needs_review": False}
        row = self.row | dict(has_photo=True, has_video=True)
        text, flag, author = draft_for(row, self.settings, None, [])
        self.assertEqual((flag, author), (True, "template"))
        self.assertIn("фото и видео", text)
        self.assertNotIn("?", text)
        with self.assertRaises(InvalidModelOutput):
            draft_for(row, self.settings, "Мой предыдущий ответ", [])
        call.side_effect = ModelUnavailable("offline")
        with self.assertRaisesRegex(ModelUnavailable, "offline"):
            draft_for(row, self.settings, None, [])

    @patch("app.ai.completion")
    def test_clothing_prompt_and_signature(self, call):
        self.settings.update(signature="Команда Adam Frost", max_chars=120, prompt="Просто и понятно.")
        call.return_value = {"reply": "Желаем ещё много долгих прогулок! 😊", "needs_review": False}
        self.assertEqual(generate_reply(self.row, self.settings),
                         ("Желаем ещё много долгих прогулок!\nКоманда Adam Frost", False))
        instructions, payload = call.call_args.args
        self.assertIn(self.settings["prompt"], instructions)
        self.assertNotIn(self.row["review_text"], instructions)
        self.assertEqual(payload["review_text"], self.row["review_text"])
        self.assertEqual(call.call_count, 1)

    @patch("app.ai.completion")
    def test_single_retry(self, call):
        valid = "Пусть у вас будет побольше времени на прогулки вдвоём!"
        previous = "Спасибо, что выбрали нашу марку!"
        for bad in ("Рады, что гуляли с дочкой почти до темноты!",
                    "Замечательно, что выбрали пуховик! Приятно слышать, что вы довольны.",
                    "Спасибо, что поделились впечатлениями! Здорово, что вы нашли универсальное решение.",
                    "Спасибо! Это прекрасно. Хорошей зимы!",
                    "Благодарим вас за положительный отзыв о куртке.",
                    "Вернём вам деньги.", "Вам сюда https://example.org", "я" * 301, previous):
            with self.subTest(bad=bad):
                call.reset_mock()
                call.side_effect = [{"reply": bad, "needs_review": False},
                                    {"reply": valid, "needs_review": False}]
                self.assertEqual(generate_reply(self.row, self.settings, previous), (valid, False))
                self.assertEqual(call.call_count, 2)

    @patch("app.ai.completion")
    def test_disputed_and_low_rating(self, call):
        call.return_value = {"reply": "Очень жаль, что покупка вас огорчила.", "needs_review": False}
        for updates in (dict(rating=2), dict(cons="Разошёлся шов")):
            self.assertTrue(generate_reply(self.row | updates, self.settings)[1])

    @patch("app.ai.completion")
    def test_photo_and_open_packaging(self, call):
        row = self.row | dict(review_text="На фото выглядит намного лучше. Кажется, до меня кто-то отказался.",
                              cons="К тому же упаковка была вскрыта.", rating=3)
        self.settings.update(prompt="Всегда спрашивай о причинах жалобы.")
        good = "Жаль, что вживую куртка вас разочаровала. Понимаем, как неприятно получить заказ во вскрытой упаковке."
        for bad in ("Сожалеем, что упаковка вас разочаровала. Поделитесь, какой момент вам не подошёл?",
                    "Жаль, что куртка вживую выглядит иначе.",
                    "Простите за внешний вид упаковки.",
                    "Жаль, что куртка выглядит иначе, а пакет открыли при примерке.",
                    "Похоже, это возврат. Простите за состояние упаковки и внешний вид куртки.",
                    "Кто-то вскрыл упаковку до вас, а фото не передало цвет."):
            with self.subTest(bad=bad):
                call.reset_mock()
                call.side_effect = [{"reply": bad, "needs_review": False}, {"reply": good, "needs_review": False}]
                self.assertEqual(generate_reply(row, self.settings), (good, True))
                self.assertEqual(call.call_count, 2)
                rules = call.call_args_list[0].args[0]
                self.assertIn("Упомяни обе проблемы", rules)
                self.assertIn("Не задавай вопросов", rules)
                self.assertNotIn(row["review_text"], rules)

    @patch("app.ai.completion")
    def test_clarification_and_promise_are_rejected_without_question_mark(self, call):
        row = self.row | dict(cons="На второй день разошёлся шов")
        for bad in ("Поделитесь подробностями.", "Напишите нам в чат.", "Просим прислать фото.",
                    "Будем благодарны за подробности.", "Сожалеем, что так вышло. Мы уже передали замечание.",
                    "Проверим эту партию.", "Свяжитесь с нами.", "Что именно случилось?"):
            with self.subTest(bad=bad):
                call.reset_mock()
                call.return_value = {"reply": bad, "needs_review": False}
                with self.assertRaises(InvalidModelOutput):
                    generate_reply(row, self.settings)
                self.assertEqual(call.call_count, 2)

    def test_clothing_guidance(self):
        for text, topic in (
            ("Цвет отличается от фото", "Отличие от фото"),
            ("Пришёл уже в открытом пакете", "Упаковка"),
            ("Куртка маломерит", "Размер и посадка"),
            ("Рукава короткие", "Длина"),
            ("Торчат нитки", "Пошив"),
            ("Молния заедает", "Застёжки"),
            ("Везде лезет пух", "Наполнитель"),
            ("Очень продувает спину", "Тепло"),
            ("После стирки появились катышки", "Износ или стирка"),
            ("Грубая ткань", "Материал"),
            ("В посылке не было пояса", "Комплектность"),
            ("Красиво, но дороговато", "Цена"),
            ("Нашла дырку на кармане", "Повреждение"),
            ("Пришлось вернуть", "Возврат"),
        ):
            with self.subTest(text=text):
                guide = guide_for({"review_text": "Смотрится отлично!", "cons": text}, 5)
                self.assertTrue(guide.needs_review)
                self.assertTrue(any(topic in hint for hint in guide.hints))

    @patch("app.ai.completion")
    def test_two_topics_keep_manual_review(self, call):
        row = self.row | dict(review_text="На фото смотрится лучше.", cons="Пакет открыт.", rating=3)
        call.return_value = {"reply": "Расскажите, что случилось?", "needs_review": False}
        first, flag = generate_reply(row, self.settings)
        self.assertTrue(flag)
        self.assertNotIn("?", first)
        self.assertIn("упаковк", first)
        self.assertIn("вживую", first)
        second, flag = generate_reply(row, self.settings, first)
        self.assertNotEqual(first, second)
        self.assertTrue(flag)

    def test_positive_and_empty_reviews(self):
        for praise in ("Не продувает, ни разу не замёрзла. Уже выгуляла три раза!",
                       "Куртка не маломерит и не электризуется. Нитки не торчат.",
                       "Вживую лучше, чем на фото. Упаковка не вскрыта.",
                       "Без брака, молния не заедает. Полностью соответствует фото."):
            with self.subTest(praise=praise):
                guide = guide_for({"pros": praise}, 5)
                self.assertFalse(guide.needs_review)
                self.assertFalse(guide.hints)
        self.assertIn("высокую оценку", guide_for({"pros": ""}, 5).hints[0])
        self.assertIn("только оценка", guide_for({"cons": ""}, 1).hints[0])
        self.assertTrue(guide_for({"review_text": "Отлично!"}, 1).needs_review)

    @patch("app.ai.completion")
    def test_repeated_failure_does_not_produce_a_draft(self, call):
        call.return_value = {"reply": self.row["review_text"], "needs_review": False}
        with self.assertRaises(InvalidModelOutput):
            generate_reply(self.row, self.settings)
        self.assertEqual(call.call_count, 2)

    @patch("app.ai.completion", side_effect=ModelUnavailable("offline"))
    def test_no_retries_for_transport_errors(self, call):
        with self.assertRaises(ModelUnavailable):
            generate_reply(self.row, self.settings)
        self.assertEqual(call.call_count, 1)


if __name__ == "__main__":
    unittest.main()
