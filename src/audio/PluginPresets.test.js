// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { PluginPresets } from './PluginPresets.js';

describe('PluginPresets', () => {
  beforeEach(() => localStorage.clear());

  it('returns an empty list for a plugin type with no saved presets', () => {
    expect(PluginPresets.getAll('void.eq')).toEqual([]);
  });

  it('saves a preset and lists it back for that plugin type', () => {
    PluginPresets.save('void.eq', 'Bass Boost', { lowGain: 12, midGain: 0, highGain: 0 });
    const list = PluginPresets.getAll('void.eq');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Bass Boost', params: { lowGain: 12, midGain: 0, highGain: 0 } });
    expect(list[0].id).toBeTruthy();
  });

  it('scopes presets per plugin type — a void.comp preset never leaks into void.eq', () => {
    PluginPresets.save('void.eq', 'EQ Preset', { lowGain: 5 });
    PluginPresets.save('void.comp', 'Comp Preset', { ratio: 8 });
    expect(PluginPresets.getAll('void.eq')).toHaveLength(1);
    expect(PluginPresets.getAll('void.comp')).toHaveLength(1);
    expect(PluginPresets.getAll('void.eq')[0].name).toBe('EQ Preset');
  });

  it('get() retrieves a single preset by id, scoped to its plugin type', () => {
    const saved = PluginPresets.save('void.eq', 'Preset A', { lowGain: 3 });
    expect(PluginPresets.get('void.eq', saved.id)).toMatchObject({ name: 'Preset A' });
    expect(PluginPresets.get('void.comp', saved.id)).toBeNull(); // wrong plugin type
    expect(PluginPresets.get('void.eq', 'does-not-exist')).toBeNull();
  });

  it('remove() deletes only the targeted preset', () => {
    const a = PluginPresets.save('void.eq', 'A', {});
    const b = PluginPresets.save('void.eq', 'B', {});
    PluginPresets.remove('void.eq', a.id);
    const list = PluginPresets.getAll('void.eq');
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(b.id);
  });

  it('does not save when name is blank or pluginId is missing', () => {
    expect(PluginPresets.save('void.eq', '', { lowGain: 1 })).toBeNull();
    expect(PluginPresets.save('void.eq', '   ', { lowGain: 1 })).toBeNull();
    expect(PluginPresets.save(null, 'Name', { lowGain: 1 })).toBeNull();
    expect(PluginPresets.getAll('void.eq')).toEqual([]);
  });

  it('persists across separate calls via localStorage (not just in-memory)', () => {
    PluginPresets.save('void.crush', 'Lo-Fi', { bits: 4 });
    // Simulate a fresh read with no shared module state beyond localStorage itself
    const raw = JSON.parse(localStorage.getItem('void_plugin_presets'));
    expect(raw['void.crush']).toHaveLength(1);
    expect(raw['void.crush'][0].params).toEqual({ bits: 4 });
  });
});
