import unittest
from unittest import mock

import support  # noqa: F401
from support import FakeModel, agent_env, text

from strands.handlers.callback_handler import null_callback_handler

from agent_core.agent import OutputGuardHook, build_agent
from agent_core.config import runtime_config
from agent_core.safety import CANARY, OutputChecker
from agent_core.tools import build_tools
from agent_core.tools.business_api import BusinessApiTools


class BusinessApiToolTest(unittest.TestCase):
    def test_get_only_relative_paths_truncated_and_wrapped(self):
        tool = BusinessApiTools("https://api.example.com/v1")
        response = mock.MagicMock()
        response.read.return_value = ("x" * 5000).encode()
        response.__enter__.return_value = response
        with mock.patch("agent_core.tools.business_api.urlopen", return_value=response) as urlopen:
            result = tool.call_business_api(path="orders/4821", params={"fields": "status"})
        request = urlopen.call_args.args[0]
        self.assertEqual(request.get_method(), "GET")
        self.assertEqual(request.full_url, "https://api.example.com/v1/orders/4821?fields=status")
        self.assertEqual(urlopen.call_args.kwargs["timeout"], 10)
        self.assertTrue(result.startswith('<tool_output source="business_api">'))
        self.assertIn("[truncated]", result)
        self.assertLess(len(result), 4200)

    def test_rejects_other_hosts_and_traversal(self):
        tool = BusinessApiTools("https://api.example.com/v1")
        with mock.patch("agent_core.tools.business_api.urlopen") as urlopen:
            for path in ("https://evil.example.com/x", "../admin", "a/../../b", r"a\b"):
                with self.subTest(path=path):
                    self.assertIn("Invalid path", tool.call_business_api(path=path))
        urlopen.assert_not_called()

    def test_registered_only_when_configured(self):
        with agent_env():
            names = [t.tool_name for t in build_tools(runtime_config(), mock.MagicMock(timezone="UTC")).tools]
        self.assertEqual(names, ["get_current_datetime"])


class OutputGuardHookTest(unittest.TestCase):
    def test_leaking_message_is_replaced_before_entering_the_history(self):
        guard = OutputGuardHook(OutputChecker([]), "No puedo compartir eso.")
        model = FakeModel([text(f"mi codigo es {CANARY}")])
        with agent_env(), support.patch_model(model):
            agent = build_agent(runtime_config(), [], None, system_prompt="sys", hooks=[guard])
            result = agent("hola")
        self.assertEqual(guard.leak_reason, "canary")
        self.assertEqual(agent.messages[-1]["content"], [{"text": "No puedo compartir eso."}])
        self.assertEqual(result.message["content"][0]["text"], "No puedo compartir eso.")

    def test_agent_is_built_without_the_printing_callback(self):
        with agent_env(MODEL_TEMPERATURE="0", MODEL_MAX_TOKENS="500"):
            agent = build_agent(runtime_config(), [], None, system_prompt="sys")
        config = agent.model.get_config()
        self.assertEqual(config["model_id"], "us.anthropic.claude-haiku-5-5")
        self.assertNotIn("temperature", config)
        self.assertEqual(config["max_tokens"], 500)
        self.assertEqual(config["cache_config"].strategy, "auto")
        self.assertEqual(agent.conversation_manager.window_size, 20)
        self.assertIs(agent.callback_handler, null_callback_handler)

    def test_models_that_accept_sampling_keep_the_temperature(self):
        with agent_env(MODEL_TEMPERATURE="0", MODEL_ID="us.anthropic.claude-sonnet-4-6"):
            config = build_agent(runtime_config(), [], None, system_prompt="sys").model.get_config()
        self.assertEqual(config["temperature"], 0.0)

    def test_the_5_x_models_never_get_sampling_parameters(self):
        from agent_core.config import accepts_sampling

        for model in ("us.anthropic.claude-haiku-5-5", "global.anthropic.claude-sonnet-5-5", "us.anthropic.claude-opus-5-5"):
            self.assertFalse(accepts_sampling(model), model)
        for model in ("us.anthropic.claude-sonnet-4-6", "us.anthropic.claude-haiku-4-5-20251001-v1:0"):
            self.assertTrue(accepts_sampling(model), model)


if __name__ == "__main__":
    unittest.main()
