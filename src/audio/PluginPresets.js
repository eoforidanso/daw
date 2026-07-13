// User-saved plugin parameter presets, scoped by plugin type (pluginId) —
// a saved "VOID EQ" preset applies to any VOID EQ instance on any track.
const KEY = 'void_plugin_presets';
const MAX_PER_PLUGIN = 30;

// Date.now() alone can collide when save() is called more than once within
// the same millisecond; a monotonic counter suffix keeps ids unique.
let _pid = 1;
const nextId = () => `pp_${Date.now()}_${_pid++}`;

function readAll() {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
}

function writeAll(map) {
  localStorage.setItem(KEY, JSON.stringify(map));
}

export const PluginPresets = {
  getAll(pluginId) {
    return readAll()[pluginId] ?? [];
  },

  save(pluginId, name, params) {
    if (!pluginId || !name?.trim()) return null;
    const map = readAll();
    const list = map[pluginId] ?? [];
    const entry = { id: nextId(), name: name.trim(), params: { ...params }, savedAt: Date.now() };
    map[pluginId] = [entry, ...list].slice(0, MAX_PER_PLUGIN);
    writeAll(map);
    return entry;
  },

  get(pluginId, id) {
    return this.getAll(pluginId).find(p => p.id === id) ?? null;
  },

  remove(pluginId, id) {
    const map = readAll();
    if (!map[pluginId]) return;
    map[pluginId] = map[pluginId].filter(p => p.id !== id);
    writeAll(map);
  },
};
