import { describe, expect, it } from 'vitest';
import { getMetaColorSchemeContent, resolveNextTogglePreference } from './theme';
import { cn } from './utils';

describe('Web foundation theme & class helpers', () => {
  it('merges Tailwind class names cleanly via cn()', () => {
    expect(cn('px-2 py-1', 'px-4 text-sm')).toBe('py-1 px-4 text-sm');
  });

  it('toggles between system default and opposite literal override cleanly', () => {
    // OS is light, currently light -> pin dark override
    expect(resolveNextTogglePreference('light', 'light')).toBe('dark');
    // OS is light, currently dark -> revert to system (remove pin)
    expect(resolveNextTogglePreference('dark', 'light')).toBe('system');
    // OS is dark, currently dark -> pin light override
    expect(resolveNextTogglePreference('dark', 'dark')).toBe('light');
    // OS is dark, currently light -> revert to system
    expect(resolveNextTogglePreference('light', 'dark')).toBe('system');
  });

  it('maps theme preferences cleanly to meta[name="color-scheme"] content', () => {
    expect(getMetaColorSchemeContent('system')).toBe('light dark');
    expect(getMetaColorSchemeContent('light')).toBe('light');
    expect(getMetaColorSchemeContent('dark')).toBe('dark');
  });
});
