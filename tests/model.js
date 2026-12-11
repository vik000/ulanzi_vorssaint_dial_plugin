/* Shared, dependency-free configuration model for Ulanzi Studio's Property Inspector.
 * Only four non-Vorssaint actions are configurable; the radial menu keys are fixed.
 */
(function(root) {
  'use strict';
  const slots = Object.freeze([
    { id: 'idle_anticlockwise', label: 'Normal · anticlockwise' },
    { id: 'idle_clockwise', label: 'Normal · clockwise' },
    { id: 'hold_anticlockwise', label: 'Hold + anticlockwise' },
    { id: 'hold_clockwise', label: 'Hold + clockwise' }
  ]);
  const keys = Object.freeze([
    ['left', 'Left arrow'], ['right', 'Right arrow'],
    ['up', 'Up arrow'], ['down', 'Down arrow'],
    ['tab', 'Tab'], ['space', 'Space'], ['return', 'Return'],
    ['escape', 'Escape'], ['delete', 'Delete'],
    ['home', 'Home'], ['end', 'End'], ['pageup', 'Page Up'],
    ['pagedown', 'Page Down'],
    ...'abcdefghijklmnopqrstuvwxyz'.split('').map(c => [c, c.toUpperCase()])
  ]);
  const modifiers = Object.freeze(['command', 'control', 'option', 'shift']);
  const keySet = new Set(keys.map(item => item[0]));
  const slotSet = new Set(slots.map(item => item.id));
  function cleanDefinition(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    if (v.type === 'none') return {type:'none'};
    if (v.type === 'volume' && Number.isInteger(v.step) && v.step >= -20 && v.step <= 20 && v.step !== 0) {
      return {type:'volume', step:v.step};
    }
    if (v.type === 'key' && keySet.has(v.key) && Array.isArray(v.modifiers) &&
        v.modifiers.length <= 4 && v.modifiers.every(m => modifiers.includes(m)) &&
        new Set(v.modifiers).size === v.modifiers.length) {
      return {type:'key', key:v.key, modifiers:modifiers.filter(m => v.modifiers.includes(m))};
    }
    return null;
  }
  function normalise(settings) {
    let raw = settings && typeof settings === 'object' ? (settings.rotation || settings) : {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
    const result = {};
    for (const [id, value] of Object.entries(raw)) {
      if (!slotSet.has(id)) continue;
      const cleaned = cleanDefinition(value);
      if (cleaned) result[id] = cleaned;
    }
    return result;
  }
  root.VorssaintRotationModel = Object.freeze({slots, keys, modifiers, cleanDefinition, normalise});
})(typeof window !== 'undefined' ? window : globalThis);
