import type { Crepe } from '@milkdown/crepe';
import { expect, test, vi } from 'vitest';

import { syncWriterTitle } from '../src/writer';

test('retains body input when the title changes before the Markdown listener fires', () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', globalThis);
  try {
    const action = vi.fn();
    const editor = {
      getMarkdown: () => '# 原标题\n\n旧正文\n\n刚输入的文字',
      editor: { action },
    } as unknown as Crepe;
    const markdownRef = { current: '# 原标题\n\n旧正文' };
    const syncingRef = { current: false };

    syncWriterTitle({ editor, markdownRef, syncingRef, title: '新标题' });

    expect(markdownRef.current).toBe('# 新标题\n\n旧正文\n\n刚输入的文字');
    expect(action).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(syncingRef.current).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
