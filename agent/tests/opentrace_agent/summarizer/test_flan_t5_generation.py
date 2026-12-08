# Copyright 2026 OpenTrace Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Real Flan-T5 generation — runs only when the ``summarization`` extra is installed.

``onnxruntime`` is in the base install (via markitdown), so gate on the two
packages only the extra brings. The model (~360 MB) is fetched from the HF Hub
on first run; if it isn't cached and the Hub is unreachable, the test skips
rather than fails.
"""

from __future__ import annotations

import pytest

pytest.importorskip("tokenizers")
pytest.importorskip("huggingface_hub")

from huggingface_hub.errors import LocalEntryNotFoundError  # noqa: E402

from opentrace_agent.summarizer.base import SummarizerConfig  # noqa: E402
from opentrace_agent.summarizer.flan_t5 import FlanT5Summarizer  # noqa: E402


@pytest.fixture(scope="module")
def anyio_backend():
    return "asyncio"


@pytest.fixture(scope="module")
async def summarizer():
    s = FlanT5Summarizer(SummarizerConfig())
    try:
        await s.init()
    except LocalEntryNotFoundError as exc:
        pytest.skip(f"flan-t5 model not cached and HF Hub unreachable: {exc}")
    yield s
    await s.dispose()


@pytest.mark.anyio
async def test_summarize_generates_text(summarizer: FlanT5Summarizer):
    # Call summarize() directly: summarize_batch() swallows errors into "".
    result = await summarizer.summarize("def add(a, b):\n    return a + b", "function")
    assert isinstance(result, str)
    assert result
    assert "add" in result


@pytest.mark.anyio
async def test_summarize_batch_matches_single(summarizer: FlanT5Summarizer):
    # Uneven lengths (one past max_input_length) exercise padding, truncation
    # and sequences hitting EOS at different steps.
    long_source = "\n".join(f"def handler_{i}(req):\n    return respond(req, {i})" for i in range(200))
    items = [
        ("x = 1", "function"),
        ("class UserRepository:\n    def get(self, id): return self.db.find(id)", "class"),
        (long_source, "file"),
    ]
    batch = await summarizer.summarize_batch(items)
    assert len(batch) == len(items)
    assert all(batch)
    # Padding perturbs logits slightly, so only pin the short inputs to their
    # unbatched output; the long one could flip a near-tie on other CPUs.
    singles = [await summarizer.summarize(source, kind) for source, kind in items[:2]]
    assert batch[:2] == singles
