"""Local tests for draft generation. No provider, WB access or credentials required."""
import unittest
from unittest.mock import patch

from pydantic import ValidationError

from app.ai import InvalidModelOutput, ModelUnavailable, generate_reply
from app.reply_settings import ReplyOptions, SettingsRequest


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
