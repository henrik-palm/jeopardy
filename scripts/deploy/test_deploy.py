import importlib.machinery
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, call

script = Path(__file__).with_name("jeopardy-deploy")
loader = importlib.machinery.SourceFileLoader("jeopardy_deploy", str(script))
spec = importlib.util.spec_from_loader(loader.name, loader)
deployment = importlib.util.module_from_spec(spec)
loader.exec_module(deployment)


class DeploymentTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.state = Path(directory.name)
        self.pending = self.state / "pending.json"
        self.digest = "sha256:" + "a" * 64
        self.candidate = f"{deployment.IMAGE}@{self.digest}"
        self.previous = "jeopardy-isolated:previous"
        self.running = {
            "Image": "previous-id",
            "Config": {"Image": self.previous, "Labels": {
                "com.docker.compose.project": deployment.PROJECT,
                "com.docker.compose.service": "app",
            }},
            "Mounts": [{"Name": deployment.VOLUME, "Destination": "/app/data"}],
        }
        state = patch.multiple(deployment, STATE=self.state, PENDING=self.pending)
        state.start()
        self.addCleanup(state.stop)

    def test_rolls_back_after_failed_verification(self):
        candidate = {"Id": "candidate-id", "Os": "linux", "Architecture": "arm64"}
        with (patch.object(deployment, "inspect", side_effect=[
                self.running, {"Id": "previous-id"}, candidate, {"Id": "previous-id"}]),
              patch.object(deployment, "verify_release") as verify,
              patch.object(deployment, "run") as run,
              patch.object(deployment, "recreate", side_effect=[RuntimeError("unhealthy"), None]) as recreate):
            with self.assertRaisesRegex(RuntimeError, "unhealthy"):
                deployment.deploy(self.digest)
            verify.assert_called_once_with(self.candidate)
            run.assert_called_once_with("docker", "pull", self.candidate, timeout=300)
            self.assertEqual(recreate.call_args_list, [
                call(self.candidate, "candidate-id"), call(self.previous, "previous-id"),
            ])
        self.assertFalse(self.pending.exists())

    def test_rejects_untrusted_release_before_pull_or_restart(self):
        with (patch.object(deployment, "inspect", return_value=self.running),
              patch.object(deployment, "verify_release", side_effect=RuntimeError("untrusted")),
              patch.object(deployment, "run") as run,
              patch.object(deployment, "recreate") as recreate):
            with self.assertRaisesRegex(RuntimeError, "untrusted"):
                deployment.deploy(self.digest)
            run.assert_not_called()
            recreate.assert_not_called()
        self.assertFalse(self.pending.exists())

    def test_already_running_image_is_verified_without_restart(self):
        self.running["Config"]["Image"] = self.candidate
        with (patch.object(deployment, "inspect", return_value=self.running),
              patch.object(deployment, "verify_release"),
              patch.object(deployment, "verify_live") as verify,
              patch.object(deployment, "recreate") as recreate):
            deployment.deploy(self.digest)
            verify.assert_called_once_with("previous-id")
            recreate.assert_not_called()
