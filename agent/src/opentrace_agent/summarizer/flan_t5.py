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

"""Flan-T5 summarizer running the Xenova ONNX export directly on ONNX Runtime.

This deliberately does not go through Hugging Face Optimum: Optimum sizes the
empty first-step KV cache as ``d_model // num_heads`` instead of T5's
``d_kv``, which breaks every ``flan-t5-small`` generation (512 // 6 = 85, but
the export expects 64). Driving the encoder and merged decoder ourselves is a
short greedy loop and drops torch/transformers from the dependency tree.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import TYPE_CHECKING, Any, Sequence

from opentrace_agent.summarizer.base import (
    PROMPT_TEMPLATES,
    NodeKind,
    SummarizerConfig,
)

if TYPE_CHECKING:
    import numpy as np
    from tokenizers import Tokenizer

logger = logging.getLogger(__name__)

MAX_NEW_TOKENS = 64

_ENCODER_FILE = "onnx/encoder_model.onnx"
_DECODER_FILE = "onnx/decoder_model_merged.onnx"
_MODEL_FILES = ("config.json", "tokenizer.json", _ENCODER_FILE, _DECODER_FILE)

# The same clean-up transformers applies when ``clean_up_tokenization_spaces``
# is set, as it is in the flan-t5 tokenizer config.
_CLEANUP = (
    (" .", "."),
    (" ?", "?"),
    (" !", "!"),
    (" ,", ","),
    (" ' ", "'"),
    (" n't", "n't"),
    (" 'm", "'m"),
    (" 's", "'s"),
    (" 've", "'ve"),
    (" 're", "'re"),
)


def _clean_up_tokenization(text: str) -> str:
    for old, new in _CLEANUP:
        text = text.replace(old, new)
    return text


class _OnnxT5:
    """Greedy seq2seq generation over an encoder + merged-decoder ONNX pair."""

    def __init__(self, encoder: Any, decoder: Any, config: dict[str, Any]) -> None:
        self._encoder = encoder
        self._decoder = decoder
        self._decoder_start_id = int(config.get("decoder_start_token_id", 0))
        self._eos_id = int(config["eos_token_id"])
        self._pad_id = int(config.get("pad_token_id", 0))

        self._output_names = [o.name for o in decoder.get_outputs()]
        past = [i for i in decoder.get_inputs() if i.name.startswith("past_key_values.")]
        if not past or "use_cache_branch" not in {i.name for i in decoder.get_inputs()}:
            raise ValueError(f"{_DECODER_FILE} is not a merged decoder with a KV cache")
        self._past_names = [i.name for i in past]

        # Shape is [batch, heads, seq, head_dim]. Read it from the graph and
        # fall back to the T5 config (num_heads / d_kv — not d_model // heads).
        _, heads, _, head_dim = past[0].shape
        self._num_heads = heads if isinstance(heads, int) else int(config["num_heads"])
        self._head_dim = head_dim if isinstance(head_dim, int) else int(config["d_kv"])

    def generate(
        self,
        input_ids: np.ndarray,
        attention_mask: np.ndarray,
        max_new_tokens: int = MAX_NEW_TOKENS,
    ) -> np.ndarray:
        """Return ``[batch, steps]`` token ids, starting with the decoder start token.

        Sequences that finish early are padded with ``pad_token_id`` after EOS.
        """
        import numpy as np

        batch = input_ids.shape[0]
        (encoder_hidden_states,) = self._encoder.run(
            ["last_hidden_state"],
            {"input_ids": input_ids, "attention_mask": attention_mask},
        )

        # Step 0 runs the no-cache branch; the merged graph still wants every
        # past input bound, so feed zero-length placeholders.
        empty = np.zeros((batch, self._num_heads, 0, self._head_dim), dtype=np.float32)
        past: dict[str, np.ndarray] = {name: empty for name in self._past_names}

        tokens = np.full((batch, 1), self._decoder_start_id, dtype=np.int64)
        generated = [tokens]
        finished = np.zeros(batch, dtype=bool)

        for step in range(max_new_tokens):
            outputs = self._decoder.run(
                None,
                {
                    "input_ids": tokens,
                    "encoder_hidden_states": encoder_hidden_states,
                    "encoder_attention_mask": attention_mask,
                    "use_cache_branch": np.array([step > 0]),
                    **past,
                },
            )
            result = dict(zip(self._output_names, outputs))

            next_ids = result["logits"][:, -1, :].argmax(axis=-1).astype(np.int64)
            next_ids = np.where(finished, self._pad_id, next_ids)
            tokens = next_ids[:, None]
            generated.append(tokens)
            finished |= next_ids == self._eos_id
            if finished.all():
                break

            for name in self._past_names:
                # Cross-attention KVs are computed once on step 0; on the cache
                # branch the graph only passes them through, so keep the first.
                if step == 0 or ".decoder." in name:
                    past[name] = result[name.replace("past_key_values.", "present.", 1)]

        return np.concatenate(generated, axis=1)


class FlanT5Summarizer:
    """Summarizer backed by ``Xenova/flan-t5-small`` (ONNX).

    Requires the ``summarization`` optional dependency group::

        uv pip install opentraceai[summarization]

    which installs ``onnxruntime``, ``tokenizers`` and ``huggingface-hub``.
    ``config.model`` is a Hugging Face repo id or a local directory with the
    same layout (``tokenizer.json``, ``config.json``, ``onnx/encoder_model.onnx``,
    ``onnx/decoder_model_merged.onnx``).
    """

    def __init__(self, config: SummarizerConfig) -> None:
        self._config = config
        self._model: _OnnxT5 | None = None
        self._tokenizer: Tokenizer | None = None

    async def init(self) -> None:
        """Load the ONNX model and tokenizer."""
        try:
            import onnxruntime as ort
            from tokenizers import Tokenizer
        except ImportError as exc:
            raise ImportError(
                "Summarization requires the 'summarization' extras. "
                "Install with: uv pip install opentraceai[summarization]"
            ) from exc

        logger.info("Loading summarizer model: %s", self._config.model)
        files = self._resolve_files()
        config = json.loads(files["config.json"].read_text(encoding="utf-8"))

        tokenizer = Tokenizer.from_file(str(files["tokenizer.json"]))
        tokenizer.enable_truncation(max_length=self._config.max_input_length)
        pad_id = int(config.get("pad_token_id", 0))
        tokenizer.enable_padding(pad_id=pad_id, pad_token=tokenizer.id_to_token(pad_id))

        self._model = _OnnxT5(
            ort.InferenceSession(str(files[_ENCODER_FILE]), providers=["CPUExecutionProvider"]),
            ort.InferenceSession(str(files[_DECODER_FILE]), providers=["CPUExecutionProvider"]),
            config,
        )
        self._tokenizer = tokenizer
        logger.info("Summarizer model loaded")

    def _resolve_files(self) -> dict[str, Path]:
        local = Path(self._config.model).expanduser()
        if local.is_dir():
            return {name: local / name for name in _MODEL_FILES}

        try:
            from huggingface_hub import hf_hub_download
        except ImportError as exc:
            raise ImportError(
                "Summarization requires the 'summarization' extras. "
                "Install with: uv pip install opentraceai[summarization]"
            ) from exc

        return {
            name: Path(hf_hub_download(self._config.model, name, cache_dir=self._config.cache_dir))
            for name in _MODEL_FILES
        }

    async def summarize(self, source: str, kind: NodeKind) -> str:
        """Generate a one-sentence summary for a code snippet."""
        return (await self._generate([self._build_prompt(source, kind)]))[0]

    def _build_prompt(self, source: str, kind: NodeKind) -> str:
        max_chars = self._config.max_input_length * 4
        truncated = source[:max_chars] if len(source) > max_chars else source
        return PROMPT_TEMPLATES[kind] + truncated

    async def _generate(self, prompts: list[str]) -> list[str]:
        if self._model is None or self._tokenizer is None:
            raise RuntimeError("Summarizer not initialized — call init() first")

        import numpy as np

        encodings = self._tokenizer.encode_batch(prompts)
        input_ids = np.array([e.ids for e in encodings], dtype=np.int64)
        attention_mask = np.array([e.attention_mask for e in encodings], dtype=np.int64)

        output_ids = self._model.generate(input_ids, attention_mask, MAX_NEW_TOKENS)
        decoded = self._tokenizer.decode_batch(output_ids.tolist(), skip_special_tokens=True)
        return [_clean_up_tokenization(text).strip() for text in decoded]

    async def summarize_batch(
        self,
        items: Sequence[tuple[str, NodeKind]],
    ) -> list[str]:
        """Summarize a batch of items using batched tokenization and generation.

        Pads inputs to equal length and runs a single generation loop per
        batch, which is significantly faster than sequential calls.
        """
        if not items:
            return []

        if self._model is None or self._tokenizer is None:
            raise RuntimeError("Summarizer not initialized — call init() first")

        prompts = [self._build_prompt(source, kind) for source, kind in items]

        try:
            return await self._generate(prompts)
        except Exception:
            # Fall back to sequential on batch failure
            logger.warning("Batch summarization failed, falling back to sequential", exc_info=True)
            results: list[str] = []
            for source, kind in items:
                try:
                    summary = await self.summarize(source, kind)
                    results.append(summary)
                except Exception:
                    logger.warning("Failed to summarize item, skipping", exc_info=True)
                    results.append("")
            return results

    async def dispose(self) -> None:
        """Release model resources."""
        self._model = None
        self._tokenizer = None
