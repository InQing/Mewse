import { describe, expect, it } from 'vitest';

import { canAutoFetchModels } from '@/components/modals/llm-model-picker';

describe('canAutoFetchModels', () => {
  it('accepts valid http/https URLs with real hosts', () => {
    expect(canAutoFetchModels('https://cn.sidrune.ai')).toBe(true);
    expect(canAutoFetchModels('https://api.deepseek.com/v1/')).toBe(true);
    expect(canAutoFetchModels('http://127.0.0.1:11434')).toBe(true);
    expect(canAutoFetchModels('http://localhost:1234/v1')).toBe(true);
    expect(canAutoFetchModels('  https://open.bigmodel.cn/api/paas/v4  ')).toBe(true);
  });

  it('rejects empty, bare scheme, invalid scheme and incomplete hosts', () => {
    expect(canAutoFetchModels('')).toBe(false);
    expect(canAutoFetchModels('   ')).toBe(false);
    expect(canAutoFetchModels('https://')).toBe(false);
    expect(canAutoFetchModels('http://')).toBe(false);
    expect(canAutoFetchModels('https://a')).toBe(false);
    expect(canAutoFetchModels('https://example.')).toBe(false);
    expect(canAutoFetchModels('https://.example.com')).toBe(false);
    expect(canAutoFetchModels('ftp://example.com')).toBe(false);
    expect(canAutoFetchModels('not-a-url')).toBe(false);
  });
});
