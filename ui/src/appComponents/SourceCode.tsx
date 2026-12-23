/*
 * Copyright 2026 OpenTrace Contributors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { memo, useEffect, useState } from 'react';
import {
  Highlight,
  type PrismTheme,
  type RenderProps,
} from 'prism-react-renderer';

/** Lines added per step. A file can be thousands of lines with a dozen elements
 *  each; rendering all of them at once froze slow devices right after a click. */
const CHUNK_LINES = 150;

type Tokens = RenderProps['tokens'];

const LineChunk = memo(function LineChunk({
  tokens,
  start,
  firstLine,
  getLineProps,
  getTokenProps,
}: Pick<RenderProps, 'tokens' | 'getLineProps' | 'getTokenProps'> & {
  start: number;
  firstLine: number;
}) {
  return tokens.slice(start, start + CHUNK_LINES).map((line, i) => (
    <div {...getLineProps({ line })} key={i} className="source-line">
      <span className="line-number">{firstLine + start + i}</span>
      <span className="line-content">
        {line.map((token, j) => (
          <span key={j} {...getTokenProps({ token })} />
        ))}
      </span>
    </div>
  ));
});

function Lines({
  tokens,
  firstLine,
  ...props
}: Pick<RenderProps, 'tokens' | 'getLineProps' | 'getTokenProps'> & {
  firstLine: number;
}) {
  const [shown, setShown] = useState<{ tokens: Tokens; chunks: number }>({
    tokens,
    chunks: 1,
  });
  // Other code came in: start again from its first chunk.
  const chunks = shown.tokens === tokens ? shown.chunks : 1;
  const total = Math.ceil(tokens.length / CHUNK_LINES);

  useEffect(() => {
    if (chunks >= total) return;
    // A timer, so the browser can paint and take input between chunks.
    const timer = setTimeout(() => setShown({ tokens, chunks: chunks + 1 }), 0);
    return () => clearTimeout(timer);
  }, [tokens, chunks, total]);

  return Array.from({ length: Math.min(chunks, total) }, (_, i) => (
    <LineChunk
      key={i}
      tokens={tokens}
      start={i * CHUNK_LINES}
      firstLine={firstLine}
      {...props}
    />
  ));
}

/** Highlighted source with line numbers, filled in from the top. */
export default function SourceCode({
  code,
  language,
  theme,
  firstLine = 1,
}: {
  code: string;
  language: string;
  theme: PrismTheme;
  firstLine?: number;
}) {
  return (
    <Highlight theme={theme} code={code} language={language}>
      {({ tokens, getLineProps, getTokenProps, style }) => (
        <pre className="source-code" style={style}>
          <code>
            <Lines
              tokens={tokens}
              firstLine={firstLine}
              getLineProps={getLineProps}
              getTokenProps={getTokenProps}
            />
          </code>
        </pre>
      )}
    </Highlight>
  );
}
