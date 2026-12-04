"""The chat REST API (src/lambda/chat/*): ownership from the token, validation and the send flow.

Run from the backend root: python -m unittest discover -s test/python -v
"""
import unittest
from unittest import mock

import chat_support as support
from chat_support import CHAT, OTHER_USER, USER, agent, data, error_code, media, request, store

list_conversations = support.load_lambda("chat", "list-conversations")
get_messages = support.load_lambda("chat", "get-messages")
delete_conversation = support.load_lambda("chat", "delete-conversation")
send_message = support.load_lambda("chat", "send-message")
upload_url = support.load_lambda("chat", "upload-url")

UPLOAD_KEY = f"uploads/{USER}/{CHAT}/0f0f0f0f-1111-2222-3333-444444444444.png"


def stored_message(role="user", message_type="text", text="Hola", **extra) -> dict:
    return {
        "conversation_id": f"{USER}#{CHAT}",
        "date": "2026-12-01T10:00:00.000+00:00",
        "message_id": extra.pop("message_id", "m-1"),
        "user_id": USER,
        "chat_id": CHAT,
        "role": role,
        "type": message_type,
        "status": "sent",
        "message": text,
        **extra,
    }


class ReadingTest(unittest.TestCase):
    def test_lists_only_the_callers_conversations(self):
        item = {"user_id": USER, "chat_id": CHAT, "title": "Hola", "last_message": "Hola", "last_message_at": "2026-12-01T10:00:00.000+00:00"}
        with mock.patch.object(store, "list_conversations", return_value=[item]) as listing:
            response = list_conversations.handler(request("GET", "/chat/conversations"), None)
        listing.assert_called_once_with(USER)
        self.assertEqual(response["statusCode"], 200)
        self.assertEqual(data(response)["conversations"][0]["id"], CHAT)

    def test_without_a_user_in_the_token_nothing_is_read(self):
        with mock.patch.object(store, "list_conversations") as listing:
            response = list_conversations.handler(request("GET", "/chat/conversations", user=""), None)
        self.assertEqual(response["statusCode"], 403)
        listing.assert_not_called()

    def test_messages_of_a_chat_that_is_not_the_callers_are_not_found(self):
        with mock.patch.object(store, "get_conversation", return_value=None) as lookup:
            response = get_messages.handler(
                request("GET", "/chat/conversations/{chatId}/messages", user=OTHER_USER, path={"chatId": CHAT}), None
            )
        lookup.assert_called_once_with(OTHER_USER, CHAT)
        self.assertEqual((response["statusCode"], error_code(response)), (404, "NOT_FOUND"))

    def test_a_page_of_messages_keeps_the_cursor(self):
        page = {"messages": [stored_message()], "next_before": "2026-12-01T09:00:00.000+00:00"}
        with mock.patch.object(store, "get_conversation", return_value={"chat_id": CHAT}), mock.patch.object(
            store, "list_messages", return_value=page
        ) as listing, mock.patch.object(media, "presign_download", return_value="https://signed"):
            response = get_messages.handler(
                request("GET", "/chat/conversations/{chatId}/messages", query={"limit": "20"}, path={"chatId": CHAT}), None
            )
        self.assertEqual(listing.call_args.args[0], USER)
        self.assertEqual(listing.call_args.args[3], 20)
        body = data(response)
        self.assertEqual(body["nextBefore"], "2026-12-01T09:00:00.000+00:00")
        self.assertEqual(body["messages"][0]["text"], "Hola")

    def test_a_malformed_chat_id_or_limit_is_a_validation_error(self):
        bad_id = get_messages.handler(request("GET", "/x", path={"chatId": "no"}), None)
        bad_limit = get_messages.handler(request("GET", "/x", query={"limit": "500"}, path={"chatId": CHAT}), None)
        self.assertEqual([bad_id["statusCode"], bad_limit["statusCode"]], [422, 422])

    def test_deleting_removes_the_files_and_answers_no_content(self):
        deleted = [stored_message(media={"key": UPLOAD_KEY})]
        with mock.patch.object(store, "delete_conversation", return_value=deleted) as removal, mock.patch.object(
            media, "delete_files"
        ) as files:
            response = delete_conversation.handler(request("DELETE", "/x", path={"chatId": CHAT}), None)
        removal.assert_called_once_with(USER, CHAT)
        files.assert_called_once_with([UPLOAD_KEY])
        self.assertEqual(response["statusCode"], 204)


class UploadUrlTest(unittest.TestCase):
    def setUp(self):
        patches = [
            mock.patch.object(media, "presign_upload", return_value="https://upload"),
            mock.patch.object(upload_url.capabilities, "accepted_types", return_value=media.accepted_types(True, True)),
        ]
        for patch in patches:
            patch.start()
        self.addCleanup(mock.patch.stopall)

    def call(self, files, user=USER):
        return upload_url.handler(request("POST", "/chat/uploads", {"chatId": CHAT, "files": files}, user=user), None)

    def test_keys_are_under_the_callers_own_prefix(self):
        response = self.call([{"filename": "a.png", "contentType": "image/png", "size": 1000}])
        key = data(response)["uploads"][0]["key"]
        self.assertTrue(media.owns_upload(USER, CHAT, key))
        self.assertFalse(media.owns_upload(OTHER_USER, CHAT, key))

    def test_unknown_types_and_oversized_files_are_refused(self):
        self.assertEqual(self.call([{"filename": "a.exe", "contentType": "application/x-msdownload", "size": 10}])["statusCode"], 422)
        self.assertEqual(self.call([{"filename": "a.png", "contentType": "image/png", "size": 5_000_000}])["statusCode"], 422)
        self.assertEqual(self.call([{"filename": "a.png", "contentType": "image/png", "size": 50_000_000}])["statusCode"], 413)

    def test_a_file_must_be_listed(self):
        self.assertEqual(self.call([])["statusCode"], 422)


class SendMessageTest(unittest.TestCase):
    def setUp(self):
        self.stored = []

        def save_message(user_id, chat_id, role, message_type, text="", **extra):
            item = stored_message(role, message_type, text, message_id=f"m-{len(self.stored) + 1}", **extra)
            item.update(user_id=user_id, chat_id=chat_id)
            self.stored.append(item)
            return item

        patches = [
            mock.patch.object(agent, "configured", return_value=True),
            mock.patch.object(agent, "enabled", return_value=True),
            mock.patch.object(agent, "take_turn", return_value=True),
            mock.patch.object(agent, "build_job", side_effect=lambda *a, **k: {"job": True, "args": a}),
            mock.patch.object(agent, "enqueue"),
            mock.patch.object(store, "save_message", side_effect=save_message),
            mock.patch.object(store, "touch_conversation"),
            mock.patch.object(store, "mark_message"),
            mock.patch.object(send_message.realtime, "announce_message"),
            mock.patch.object(media, "presign_download", return_value="https://signed"),
            mock.patch.object(media, "uploaded_object", return_value={"mimeType": "image/png", "size": 2048}),
            mock.patch.object(send_message.capabilities, "accepted_types", return_value=media.accepted_types(True, True)),
        ]
        self.mocks = {p.attribute: p.start() for p in patches}
        self.addCleanup(mock.patch.stopall)

    def send(self, body, user=USER):
        return send_message.handler(request("POST", "/chat/messages", body, user=user), None)

    def test_a_text_is_stored_announced_and_queued(self):
        response = self.send({"chatId": CHAT, "text": "  Hola  "})
        self.assertEqual(response["statusCode"], 202)
        self.assertEqual(data(response)["message"]["text"], "Hola")
        self.assertEqual(data(response)["message"]["role"], "user")
        self.mocks["enqueue"].assert_called_once()
        self.mocks["announce_message"].assert_called_once()
        self.assertEqual(self.mocks["save_message"].call_args.args[:3], (USER, CHAT, "user"))

    def test_the_user_comes_from_the_token_never_from_the_body(self):
        self.send({"chatId": CHAT, "text": "Hola", "userId": OTHER_USER, "user_id": OTHER_USER})
        self.assertEqual(self.mocks["save_message"].call_args.args[0], USER)
        self.assertEqual(self.mocks["build_job"].call_args.args[0], USER)

    def test_an_image_carries_the_text_as_its_caption(self):
        response = self.send(
            {
                "chatId": CHAT,
                "text": "¿Qué es esto?",
                "attachments": [{"key": UPLOAD_KEY, "type": "image", "name": "foto.png", "contentType": "image/png", "size": 1}],
            }
        )
        self.assertEqual(response["statusCode"], 202)
        messages = data(response)["messages"]
        self.assertEqual([m["type"] for m in messages], ["image"])
        self.assertEqual(messages[0]["text"], "¿Qué es esto?")
        self.assertEqual(messages[0]["media"]["name"], "foto.png")
        attachments = self.mocks["build_job"].call_args.args[4]
        self.assertEqual(attachments[0]["messageId"], "m-1")

    def test_a_voice_note_and_a_text_are_two_messages_in_order(self):
        key = f"uploads/{USER}/{CHAT}/0f0f0f0f-1111-2222-3333-444444444445.webm"
        with mock.patch.object(media, "uploaded_object", return_value={"mimeType": "audio/webm", "size": 4096}):
            response = self.send(
                {
                    "chatId": CHAT,
                    "text": "Mira",
                    "attachments": [{"key": key, "type": "audio", "name": "nota.webm", "durationSeconds": 3.2}],
                }
            )
        self.assertEqual([m["type"] for m in data(response)["messages"]], ["text", "audio"])

    def test_an_attachment_of_another_user_is_refused(self):
        foreign = f"uploads/{OTHER_USER}/{CHAT}/0f0f0f0f-1111-2222-3333-444444444444.png"
        response = self.send({"chatId": CHAT, "attachments": [{"key": foreign, "type": "image"}]})
        self.assertEqual((response["statusCode"], error_code(response)), (422, "VALIDATION_ERROR"))
        self.mocks["save_message"].assert_not_called()

    def test_an_empty_message_and_a_bad_chat_id_are_refused(self):
        self.assertEqual(self.send({"chatId": CHAT})["statusCode"], 422)
        self.assertEqual(self.send({"chatId": "x", "text": "Hola"})["statusCode"], 422)
        self.assertEqual(self.send({"chatId": CHAT, "text": "a" * 2001})["statusCode"], 422)

    def test_a_switched_off_agent_answers_a_conflict_and_stores_nothing(self):
        self.mocks["enabled"].return_value = False
        response = self.send({"chatId": CHAT, "text": "Hola"})
        self.assertEqual((response["statusCode"], error_code(response)), (409, "AGENT_DISABLED"))
        self.mocks["save_message"].assert_not_called()

    def test_over_the_limit_nothing_is_stored(self):
        self.mocks["take_turn"].return_value = False
        response = self.send({"chatId": CHAT, "text": "Hola"})
        self.assertEqual((response["statusCode"], error_code(response)), (429, "RATE_LIMITED"))
        self.mocks["save_message"].assert_not_called()

    def test_a_queue_failure_marks_the_messages_as_failed(self):
        self.mocks["enqueue"].side_effect = RuntimeError("SQS down")
        response = self.send({"chatId": CHAT, "text": "Hola"})
        self.assertEqual(response["statusCode"], 500)
        self.mocks["mark_message"].assert_called_once_with("m-1", status=store.FAILED)
        self.mocks["announce_message"].assert_not_called()


class RealtimeTest(unittest.TestCase):
    def test_every_event_goes_to_the_owners_own_channel(self):
        with mock.patch.object(support.realtime, "publish", return_value=True) as publish, mock.patch.object(
            media, "presign_download", return_value="https://signed"
        ):
            support.realtime.announce_message(stored_message())
            support.realtime.announce_typing(USER, CHAT)
            support.realtime.announce_failed(USER, CHAT, "m-1", "No se pudo")
        channels = {call.args[0] for call in publish.call_args_list}
        self.assertEqual(channels, {f"chat-{USER}"})
        types = [call.args[1] for call in publish.call_args_list]
        self.assertEqual(types, ["message", "agent_typing", "message_failed"])
        self.assertEqual(publish.call_args_list[0].kwargs["payload"]["chatId"], CHAT)
        self.assertEqual(publish.call_args_list[2].kwargs["payload"]["messageId"], "m-1")

    def test_without_an_api_url_nothing_is_published_and_nothing_raises(self):
        with mock.patch.object(support.realtime, "APPSYNC_GRAPHQL_URL", ""):
            self.assertFalse(support.realtime.publish("chat-x", "message", {}))


class MediaTest(unittest.TestCase):
    def test_validate_upload_checks_type_and_size(self):
        allowed = media.accepted_types(True, True)
        self.assertEqual(media.validate_upload("image", "image/png; charset=x", 100, allowed), "image/png")
        with self.assertRaises(media.MediaRejected):
            media.validate_upload("file", "image/png", 100, allowed)
        with self.assertRaises(media.MediaRejected):
            media.validate_upload("", "image/png", 0, allowed)
        with self.assertRaises(media.MediaRejected):
            media.validate_upload("image", "image/png", media.MAX_IMAGE_BYTES + 1, allowed)
        with self.assertRaises(media.MediaRejected):
            media.validate_upload("audio", "audio/webm", 1000, media.accepted_types(True, False))

    def test_owns_upload_rejects_traversal_and_foreign_prefixes(self):
        self.assertTrue(media.owns_upload(USER, CHAT, UPLOAD_KEY))
        self.assertFalse(media.owns_upload(USER, CHAT, f"uploads/{USER}/{CHAT}/../x/0f0f0f0f-1111-2222-3333-444444444444.png"))
        self.assertFalse(media.owns_upload(USER, CHAT, f"replies/{USER}/{CHAT}/0f0f0f0f-1111-2222-3333-444444444444.mp3"))
        self.assertFalse(media.owns_upload(USER, CHAT, ""))


class StoreTest(unittest.TestCase):
    def test_a_message_is_keyed_by_the_owner_and_the_chat(self):
        table = mock.MagicMock()
        with mock.patch.object(store, "messages_table", table):
            item = store.save_message(USER, CHAT, store.USER, "text", "Hola")
        self.assertEqual(item["conversation_id"], f"{USER}#{CHAT}")
        self.assertEqual(table.put_item.call_args.kwargs["Item"]["user_id"], USER)

    def test_chat_ids_are_validated(self):
        self.assertTrue(store.valid_chat_id(CHAT))
        for bad in ("", "short", "a/b/c/d/e/f/g/h", "x" * 65, store.PROFILE_KEY):
            self.assertFalse(store.valid_chat_id(bad), bad)

    def test_titles_are_one_short_line(self):
        self.assertEqual(store.clean_title("  hola\n  mundo "), "hola mundo")
        self.assertLessEqual(len(store.clean_title("a" * 200)), store.TITLE_MAX_CHARS)


if __name__ == "__main__":
    unittest.main()
