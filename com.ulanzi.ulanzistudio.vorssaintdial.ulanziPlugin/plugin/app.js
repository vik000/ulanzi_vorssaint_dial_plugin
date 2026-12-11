/* Vorssaint Dial Bridge v0.9.7 (in-process CoreAudio volume).
 * Proven Ulanzi HTML-SDK event transport; localhost helper emits native macOS shortcuts.
 * Click on RELEASE, allowing press+rotate to be independent of click.
 */
(() => {
  'use strict';
  const UUID = 'com.ulanzi.ulanzistudio.vorssaintdial';
  const ENCODER = `${UUID}.encoder`;
  const TEST_KEY = `${UUID}.testkey`;
  const SDK_VOL_UP = `${UUID}.sdkvolup`;
  const SDK_VOL_DOWN = `${UUID}.sdkvoldown`;
  const CONFIG = window.VORSSAINT_BRIDGE;
  const MODEL = window.VorssaintRotationModel;
  const sessions = new Map();
  const BASE = CONFIG ? `http://127.0.0.1:${CONFIG.port}` : '';
  const MENU_IDLE_TIMEOUT_MS = 30000;
  const LONG_PRESS_RESET_MS = 950;

  const context = msg => msg.context || $UD.encodeContext(msg);
  const isEncoder = msg => msg.uuid === ENCODER;
  function title(msg, value) {
    if (isEncoder(msg)) $UD.setStateIcon(context(msg), value === 'READY' ? 0 : 1, value);
  }
  function log(message, level = 'info') { $UD.logMessage(`[Vorssaint bridge 0.9.7] ${message}`, level); }
  async function request(path, body) {
    if (!CONFIG) throw new Error('Bridge configuration missing. Re-run installer.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const result = await fetch(BASE + path, {
        method: body ? 'POST' : 'GET',
        headers: body ? {'Content-Type': 'application/json'} : {},
        body: body ? JSON.stringify({ token: CONFIG.token, ...body }) : undefined,
        signal: controller.signal,
        cache: 'no-store',
      });
      let reply;
      try { reply = await result.json(); } catch (_) { throw new Error(`Invalid helper response (${result.status})`); }
      if (!result.ok || !reply.ok) throw new Error(reply.error || `Helper HTTP ${result.status}`);
      return reply;
    } finally { clearTimeout(timeout); }
  }
  function send(action, definition, scope) {
    const body = {action};
    if (scope) body.scope = scope;
    if (definition) body.definition = definition;
    return request('/action', body);
  }
  function failure(err) {
    const message = err && err.message ? err.message : String(err);
    log(message, 'error');
    return message;
  }
  function freshSession() {
    return {
      menu: false, moves: 0, pressed: false, pressedAt: 0,
      heldRotation: false, longPressHandled: false, pressTimer: null,
      menuLastEvent: 0, modeRevision: 0, queue: Promise.resolve(), rotation: {}
    };
  }
  function clearPressTimer(s) {
    if (s.pressTimer !== null) {
      clearTimeout(s.pressTimer);
      s.pressTimer = null;
    }
  }
  function forgetAll() {
    for (const s of sessions.values()) clearPressTimer(s);
    sessions.clear();
  }
  function armLongPress(msg, s) {
    clearPressTimer(s);
    s.pressTimer = setTimeout(() => {
      s.pressTimer = null;
      if (!s.pressed || s.heldRotation) return;
      s.longPressHandled = true;
      resetMenu(msg, 'long press timer fired');
    }, LONG_PRESS_RESET_MS);
  }
  function state(msg) {
    const id = context(msg);
    if (!sessions.has(id)) sessions.set(id, freshSession());
    return sessions.get(id);
  }
  function enqueue(s, fn) {
    const work = s.queue.then(fn);
    s.queue = work.catch(() => undefined);
    return work;
  }
  // Vorssaint has no visibility callback. Recover from menus dismissed via mouse,
  // Escape or an external action after a conservative period of no knob input.
  function resetMenu(msg, reason) {
    const s = state(msg);
    const wasMenu = s.menu;
    s.menu = false;
    s.moves = 0;
    s.menuLastEvent = 0;
    s.modeRevision++;
    title(msg, 'READY');
    log(`mode reset (${reason}); previous menu=${wasMenu}`);
    // A reset does not simulate Escape: Vorssaint may already have closed,
    // and Escape could affect whichever unrelated app is in the foreground.
  }
  function expireMenu(msg) {
    const s = state(msg);
    if (s.menu && s.menuLastEvent > 0 && Date.now() - s.menuLastEvent >= MENU_IDLE_TIMEOUT_MS) {
      resetMenu(msg, '30s inactivity timeout');
    }
  }
  // Click is on dialup, never dialdown. Holding without turning for 950ms
  // explicitly resets bridge menu mode; hold+rotation keeps its separate action.
  function click(msg) {
    expireMenu(msg);
    const s = state(msg);
    if (!s.menu) {
      s.menu = true;
      s.menuLastEvent = Date.now();
      s.moves = 0;
      const revision = ++s.modeRevision;
      title(msg, 'OPENING');
      log('menu mode entered by click');
      enqueue(s, () => send('open', undefined, context(msg))).then(() => {
        if (s.modeRevision === revision) title(msg, 'MENU');
      }).catch(err => {
        if (s.modeRevision === revision) resetMenu(msg, 'open shortcut failed');
        title(msg, 'ERROR');
        failure(err);
      });
    } else {
      const action = s.moves > 0 ? 'select' : 'cancel';
      resetMenu(msg, `click ${action}`);
      const revision = s.modeRevision;
      title(msg, 'SELECTING');
      enqueue(s, () => send(action, undefined, context(msg))).then(() => {
        if (s.modeRevision === revision) title(msg, 'READY');
      }).catch(err => { title(msg, 'ERROR'); failure(err); });
    }
  }
  function rotate(msg) {
    expireMenu(msg);
    const s = state(msg);
    const direction = String(msg.rotateEvent || '');
    if (!['left','right','hold-left','hold-right'].includes(direction)) {
      log(`unrecognised dial direction: ${direction}`, 'warn');
      return;
    }
    const clockwise = direction.endsWith('right');
    // Both explicit SDK hold-* events and physical-down state count as held rotation.
    const held = direction.startsWith('hold-') || s.pressed;
    if (held) { s.heldRotation = true; clearPressTimer(s); }
    if (s.menu) s.menuLastEvent = Date.now();
    let action;
    if (held) action = clockwise ? 'hold_clockwise' : 'hold_anticlockwise';
    else if (s.menu) {
      action = clockwise ? 'clockwise' : 'anticlockwise';
      s.moves += 1;
      log(`menu navigation ${action}, item move=${s.moves}`);
    } else {
      action = clockwise ? 'idle_clockwise' : 'idle_anticlockwise';
      log(`idle rotation ${action}`);
    }
    // All rotation mappings are resolved and executed by the local helper.
    // Volume actions use CoreAudio device controls, with readback verification.
    // The helper audits the before/after volume; no undocumented SDK hotkey.
    enqueue(s, async () => {
      return await send(action, s.rotation[action], context(msg));
    }).then(reply => {
      if (s.menu && !held) title(msg, `ITEM ${s.moves}`);
      else if (!s.menu && reply && typeof reply.volume === 'number')
        title(msg, `VOL ${reply.volume}%`);
    }).catch(err => { title(msg, 'ERROR'); failure(err); });
  }

  function updateRotation(msg, settings) {
    if (!isEncoder(msg) || !settings || typeof settings !== 'object') return;
    const s = state(msg);
    s.rotation = MODEL.normalise(settings);
    log(`loaded ${Object.keys(s.rotation).length} knob-specific mappings`);
  }

  $UD.onConnected(() => { forgetAll(); log('HTML SDK connected; cleared menu state'); });
  $UD.onAdd(msg => {
    if (!isEncoder(msg)) return;
    const old = sessions.get(context(msg));
    if (old) clearPressTimer(old);
    sessions.set(context(msg), freshSession());
    updateRotation(msg, msg.param);
    title(msg, 'CHECKING');
    $UD.getSettings(context(msg));
    request('/health').then(() => title(msg, 'READY')).catch(() => title(msg, 'START HELP'));
  });
  $UD.onParamFromPlugin(msg => updateRotation(msg, msg.param));
  $UD.onParamFromApp(msg => updateRotation(msg, msg.param));
  $UD.onDidReceiveSettings(msg => updateRotation(msg, msg.settings));
  $UD.onDialDown(msg => {
    if (!isEncoder(msg)) return;
    const s = state(msg);
    // Some firmware/SDK versions repeat down events while physically held.
    // A duplicate must not reset the long-press start time.
    if (s.pressed) { log('duplicate dialdown ignored'); return; }
    s.pressed = true;
    s.pressedAt = Date.now();
    s.heldRotation = false;
    s.longPressHandled = false;
    armLongPress(msg, s);
    log('dialdown received; armed independent long-press timer');
  });
  $UD.onDialUp(msg => {
    if (!isEncoder(msg)) return;
    const s = state(msg);
    if (!s.pressed) { log('dialup without preceding dialdown', 'warn'); return; }
    s.pressed = false;
    clearPressTimer(s);
    const duration = Date.now() - s.pressedAt;
    s.pressedAt = 0;
    log(`dialup received after ${duration}ms; heldRotation=${s.heldRotation}; reset=${s.longPressHandled}`);
    if (s.heldRotation) {
      s.heldRotation = false;
      s.longPressHandled = false;
      title(msg, s.menu ? 'MENU' : 'READY');
      return;
    }
    if (s.longPressHandled || duration >= LONG_PRESS_RESET_MS) {
      if (!s.longPressHandled) resetMenu(msg, `long press by elapsed duration ${duration}ms`);
      s.longPressHandled = false;
      return;
    }
    click(msg);
  });
  // The property inspector can recover menu state without a long press. The
  // SDK transports this to the main service without changing saved mappings.
  $UD.onSendToPlugin(msg => {
    if (!isEncoder(msg) || !msg.payload || msg.payload.command !== 'reset_menu') return;
    const s = state(msg);
    clearPressTimer(s);
    s.longPressHandled = true;
    resetMenu(msg, 'explicit reset from Ulanzi Studio');
    $UD.sendToPropertyInspector({command: 'reset_menu_ack'}, context(msg));
  });
  $UD.onDialRotate(msg => { if (isEncoder(msg)) rotate(msg); });
  $UD.onRun(msg => {
    if (msg.uuid === SDK_VOL_UP || msg.uuid === SDK_VOL_DOWN) {
      // Explicit probe: exercise Ulanzi's public SDK rather than the macOS helper.
      // 'VolumeUp' / 'VolumeDown' are experimental names, not documented media keys.
      const key = msg.uuid === SDK_VOL_UP ? 'VolumeUp' : 'VolumeDown';
      log(`SDK volume probe requested: $UD.hotkey(${key})`);
      $UD.toast(`SDK volume probe: ${key} requested`);
      try { $UD.hotkey(key); } catch (err) { failure(err); }
      return;
    }
    if (msg.uuid !== TEST_KEY) return;
    $UD.toast('Vorssaint: test button received');
    send('open').then(() => log('test button open shortcut sent')).catch(err => failure(err));
  });
  $UD.onClear(msg => {
    if (Array.isArray(msg.param)) for (const placement of msg.param) {
      const id = context(placement);
      const s = sessions.get(id);
      if (s) clearPressTimer(s);
      sessions.delete(id);
    }
  });
  $UD.onSetActive(msg => {
    if (isEncoder(msg) && msg.active !== true && msg.active !== 'true') {
      const id = context(msg);
      const s = sessions.get(id);
      if (s) clearPressTimer(s);
      sessions.delete(id);
    }
  });
  $UD.connect(UUID);
})();
