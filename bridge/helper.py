#!/usr/bin/env python3
"""Vorssaint Dial Bridge v0.9.8: native macOS volume-key events, with audited delivery.

The original five Vorssaint events are immutable. Four custom rotary events load
from rotation.json each time, so changes take effect without restarting launchd.
Only 127.0.0.1 HTTP is exposed and /action requires the installation token.
"""
import argparse
import ctypes
import functools
import queue
import json
import os
import re
import subprocess
import tempfile
import time
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PORT = 49327
COREAUDIO_LIBRARY = Path(__file__).with_name('libcoreaudio_volume.dylib')
MEDIA_KEY_LIBRARY = Path(__file__).with_name('libmedia_key_hud.dylib')
MEDIA_LOCK = threading.Lock()
KEY_CODES = {
    'space': 49, 'left': 123, 'right': 124, 'up': 126, 'down': 125,
    'return': 36, 'enter': 36, 'escape': 53, 'tab': 48, 'delete': 51,
    'pageup': 116, 'pagedown': 121, 'home': 115, 'end': 119,
    'a': 0, 'b': 11, 'c': 8, 'd': 2, 'e': 14, 'f': 3, 'g': 5,
    'h': 4, 'i': 34, 'j': 38, 'k': 40, 'l': 37, 'm': 46, 'n': 45,
    'o': 31, 'p': 35, 'q': 12, 'r': 15, 's': 1, 't': 17, 'u': 32,
    'v': 9, 'w': 13, 'x': 7, 'y': 16, 'z': 6,
}
MODIFIERS = {'command': 'command down', 'option': 'option down',
             'control': 'control down', 'shift': 'shift down'}
CUSTOM_ACTIONS = frozenset({
    'idle_anticlockwise', 'idle_clockwise', 'hold_anticlockwise', 'hold_clockwise'
})
VORSSAINT_CODES = {'open': 49, 'clockwise': 124, 'anticlockwise': 123,
                   'select': 36, 'cancel': 53}
ALLOWED_ACTIONS = CUSTOM_ACTIONS | VORSSAINT_CODES.keys()
SCOPE_PATTERN = re.compile(r'^com\.ulanzi\.ulanzistudio\.vorssaintdial\.encoder___[^\s/\\]{1,120}___[^\s/\\]{1,120}$')


def validate_scope(scope):
    if not isinstance(scope, str) or len(scope) > 400 or not SCOPE_PATTERN.fullmatch(scope):
        raise ValueError('Invalid Ulanzi knob assignment identifier')
    return scope


def load_saved_settings(path):
    try:
        data = json.loads(Path(path).read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    if not isinstance(data, dict):
        raise ValueError('Invalid saved settings file')
    return data


def write_saved_settings(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix='.studio-settings-', dir=str(path.parent))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as output:
            os.fchmod(output.fileno(), 0o600)
            json.dump(data, output, indent=2, sort_keys=True)
            output.write('\n')
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def validated_rotation(rotation):
    if not isinstance(rotation, dict) or len(rotation) > 4:
        raise ValueError('Rotation settings must be an object with at most four directions')
    result = {}
    for direction, definition in rotation.items():
        if direction not in CUSTOM_ACTIONS:
            raise ValueError('Unsupported rotation direction')
        user_script(definition)
        result[direction] = definition
    return result


def describe_definition(definition):
    if definition is None:
        return 'legacy default'
    if definition['type'] == 'volume':
        return f'volume step={definition["step"]:+d}'
    if definition['type'] == 'none':
        return 'do nothing'
    return f'key {definition["key"]} modifiers={",".join(definition["modifiers"])}'



def fixed_script(action):
    """Immutable menu navigation: user settings must not alter these actions."""
    if action not in VORSSAINT_CODES:
        raise ValueError('Unsupported fixed action')
    code = VORSSAINT_CODES[action]
    if action == 'open':
        return f'tell application "System Events" to key code {code} using {{control down, option down, command down}}'
    return f'tell application "System Events" to key code {code}'


def user_script(definition):
    if not isinstance(definition, dict):
        raise ValueError('Rotation setting must be an object')
    typ = definition.get('type')
    if typ == 'none':
        return None
    if typ == 'key':
        key = definition.get('key')
        mods = definition.get('modifiers', [])
        if not isinstance(key, str) or key not in KEY_CODES:
            raise ValueError('Unsupported keyboard key: ' + str(key))
        if not isinstance(mods, list) or len(mods) > 4 or any(m not in MODIFIERS for m in mods) or len(mods) != len(set(mods)):
            raise ValueError('Invalid keyboard modifier list')
        code = KEY_CODES[key]
        if mods:
            return f'tell application "System Events" to key code {code} using {{{", ".join(MODIFIERS[m] for m in mods)}}}'
        return f'tell application "System Events" to key code {code}'
    if typ == 'volume':
        step = definition.get('step')
        if type(step) is not int or step < -20 or step > 20 or step == 0:
            raise ValueError('Volume step must be a nonzero integer between -20 and 20')
        return None  # Volume must go through macOS native media-key events, never osascript
    raise ValueError('Unsupported action type: ' + str(typ))


def script_for(action, rotation_path, definition=None):
    if action in VORSSAINT_CODES:
        return fixed_script(action)
    if action not in CUSTOM_ACTIONS:
        raise ValueError('Unsupported action')
    if definition is not None:
        return user_script(definition)
    try:
        data = json.loads(Path(rotation_path).read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f'Cannot read rotation.json: {error}') from error
    if not isinstance(data, dict) or action not in data:
        raise ValueError(f'Rotation setting {action} is missing')
    return user_script(data[action])


def run_script(script):
    if script is None:
        return
    result = subprocess.run(['/usr/bin/osascript', '-e', script], capture_output=True,
                            text=True, timeout=10, check=False)
    if result.returncode:
        raise RuntimeError((result.stderr or result.stdout or 'osascript failed').strip())


class NativeVolumeResult(ctypes.Structure):
    _fields_ = [
        ('device', ctypes.c_uint32), ('method', ctypes.c_int32),
        ('before', ctypes.c_float), ('after', ctypes.c_float),
        ('effect', ctypes.c_int32), ('error', ctypes.c_int32),
    ]


@functools.lru_cache(maxsize=1)
def load_coreaudio_library(path=None):
    """Load once per helper process; never spawn a process per dial detent."""
    library = ctypes.CDLL(str(path or COREAUDIO_LIBRARY))
    library.vb_change.argtypes = [ctypes.c_int, ctypes.POINTER(NativeVolumeResult)]
    library.vb_change.restype = ctypes.c_int
    library.vb_probe.argtypes = [ctypes.POINTER(NativeVolumeResult)]
    library.vb_probe.restype = ctypes.c_int
    return library


def change_coreaudio_volume(action, definition, library=None):
    """Synchronous in-process CoreAudio adjustment, no AppleScript verification."""
    user_script(definition)
    if definition.get('type') != 'volume':
        raise ValueError('CoreAudio action requires a volume mapping')
    step = definition['step']
    started = time.monotonic_ns()
    with MEDIA_LOCK:
        result = NativeVolumeResult()
        backend = library if library is not None else load_coreaudio_library()
        rc = backend.vb_change(step, ctypes.byref(result))
        elapsed = (time.monotonic_ns() - started) / 1_000_000
        if rc:
            raise RuntimeError(f'CoreAudio adjustment failed: status={rc}, device={result.device}, detail={result.error}, effect={result.effect}')
        effect = {1: 'CHANGED', 0: 'AT_LIMIT', -1: 'UNCHANGED', -2: 'OPPOSITE_CHANGE'}.get(result.effect, 'UNKNOWN')
        if effect not in ('CHANGED', 'AT_LIMIT'):
            raise RuntimeError('CoreAudio readback did not confirm volume change: ' + effect)
        method = {1: 'master', 2: 'virtual-master', 3: 'channel'}.get(result.method, 'unknown')
        before = round(result.before * 100)
        after = round(result.after * 100)
        stamp = datetime.now(timezone.utc).isoformat(timespec='seconds')
        print(f'{stamp} FAST_COREAUDIO {action}: step={step:+d}; method={method}; device={result.device}; '
              f'volume_before={before}; volume_after={after}; control_effect={effect}; '
              f'elapsed_ms={elapsed:.1f}; verification=CoreAudio_readback; backend=ctypes_in_process', flush=True)
        return {'effect': effect, 'before': before, 'after': after, 'method': method,
                'elapsed_ms': round(elapsed, 2), 'backend': 'CoreAudio', 'control_effect': effect}



@functools.lru_cache(maxsize=1)
def load_media_key_library(path=None):
    """Load the native media-key mechanism, proven independently in the Terminal probe."""
    library = ctypes.CDLL(str(path or MEDIA_KEY_LIBRARY))
    library.vb_media_preflight.argtypes = []
    library.vb_media_preflight.restype = ctypes.c_int
    library.vb_media_send.argtypes = [ctypes.c_int, ctypes.c_int]
    library.vb_media_send.restype = ctypes.c_int
    return library


def read_output_volume(library=None):
    """Read CoreAudio for diagnostics only; a failed probe must not block key events."""
    try:
        lib = library if library is not None else load_coreaudio_library()
        r = NativeVolumeResult()
        if lib.vb_probe(ctypes.byref(r)) != 0:
            return None
        return round(r.before * 100)
    except (OSError, AttributeError, ValueError):
        return None


class NativeMediaDispatcher:
    """One ordered sender keeps the 80ms key-down holds from overlapping.

    HTTP requests return quickly. Every outcome is logged separately from
    QUEUED; 'posted' alone is not evidence that the volume changed.
    """
    def __init__(self, native=None, probe=None, max_pending=24):
        self.native = native if native is not None else load_media_key_library()
        self.probe = probe
        self.pending = queue.Queue(maxsize=max_pending)
        self.worker = threading.Thread(target=self._run, name='VorssaintMediaKey', daemon=True)
        self.worker.start()

    def submit(self, action, definition):
        user_script(definition)
        if definition['type'] != 'volume':
            raise ValueError('Native media key requires a volume mapping')
        step = definition['step']
        # The *sign* chooses the media key. One detent sends one OS volume-key
        # pair (approximately 6.25% on the tested Mac); not the literal step %.
        key = 'SOUND_UP' if step > 0 else 'SOUND_DOWN'
        try:
            self.pending.put_nowait((action, 1 if step > 0 else -1, key))
        except queue.Full:
            print(f'MEDIA_KEY {action}: ERROR queue full; request REJECTED; no event posted', flush=True)
            raise RuntimeError('Native media-key queue full; event not sent')
        print(f'MEDIA_KEY {action}: QUEUED NX_KEYTYPE_{key}; configured_step={step:+d}; '
              f'queue_depth={self.pending.qsize()}; effect=PENDING', flush=True)
        return {'effect':'PENDING', 'backend':'macOS_media_key', 'queued':True}

    def _run(self):
        while True:
            action, sign, key = self.pending.get()
            try:
                before = read_output_volume(self.probe)
                permission = self.native.vb_media_preflight()
                started = time.monotonic_ns()
                result = self.native.vb_media_send(sign, 80)
                elapsed = (time.monotonic_ns() - started) / 1_000_000
                if result:
                    raise RuntimeError(f'Media-key injection failed with native status={result}')
                after = read_output_volume(self.probe)
                # The HID event may be handled asynchronously after posting.
                # Probe briefly before deciding that delivery was ineffective.
                if before is not None and after == before:
                    time.sleep(0.035)
                    after = read_output_volume(self.probe)
                effect = ('UNVERIFIED' if before is None or after is None else
                          'CHANGED' if before != after else 'UNCHANGED_OR_AT_LIMIT')
                access = {1:'GRANTED', 0:'NOT_GRANTED', -1:'UNKNOWN'}.get(permission, 'UNKNOWN')
                print(f'{datetime.now(timezone.utc).isoformat(timespec="milliseconds")} '
                      f'MEDIA_KEY {action}: POSTED NX_KEYTYPE_{key}; '
                      f'key_hold_ms=80; elapsed_ms={elapsed:.1f}; '
                      f'event_permission={access}; volume_before={before}; volume_after={after}; '
                      f'observed_effect={effect}; native_hud=REQUESTED; backend=macOS_NSEvent', flush=True)
            except Exception as exc:
                print(f'MEDIA_KEY {action}: ERROR {exc}; native_hud=NOT_CONFIRMED', flush=True)
            finally:
                self.pending.task_done()


@functools.lru_cache(maxsize=1)
def get_media_dispatcher():
    return NativeMediaDispatcher()


def make_server(token, port=PORT, send=None, rotation_path=None, settings_path=None):
    if rotation_path is None:
        rotation_path = Path(__file__).with_name('rotation.json')
    if settings_path is None:
        settings_path = Path(rotation_path).with_name('studio-settings.json')
    if send is None:
        def send(action, definition):
            if action in CUSTOM_ACTIONS and definition is not None and definition.get('type') == 'volume':
                return get_media_dispatcher().submit(action, definition)
            return run_script(script_for(action, rotation_path, definition))

    class Handler(BaseHTTPRequestHandler):
        def _respond(self, status, payload):
            raw = json.dumps(payload).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_OPTIONS(self):
            self._respond(204, {'ok': True})

        def do_GET(self):
            if self.path == '/health':
                self._respond(200, {'ok': True, 'service': 'vorssaint-dial-bridge', 'version': '0.9.8'})
            else:
                self._respond(404, {'ok': False, 'error': 'Unknown path'})

        def do_POST(self):
            if self.path not in ('/action', '/settings', '/settings/read', '/resolve', '/sdk-log'):
                self._respond(404, {'ok': False, 'error': 'Unknown path'})
                return
            try:
                size = int(self.headers.get('Content-Length', '0'))
                if not 1 <= size <= 8192:
                    self._respond(413, {'ok': False, 'error': 'Invalid payload length'})
                    return
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict) or payload.get('token') != token:
                    self._respond(403, {'ok': False, 'error': 'Invalid bridge token'})
                    return
                if self.path == '/sdk-log':
                    action = payload.get('action')
                    key = payload.get('key')
                    stage = payload.get('stage')
                    scope = validate_scope(payload.get('scope'))
                    source = payload.get('source')
                    if action not in CUSTOM_ACTIONS or key not in ('VolumeUp', 'VolumeDown') or stage not in ('requested', 'dispatched', 'exception'):
                        raise ValueError('Invalid SDK volume audit event')
                    if source not in ('Ulanzi Studio settings', 'plugin settings', 'rotation.json'):
                        raise ValueError('Invalid SDK volume mapping source')
                    verb = {'requested':'REQUESTED', 'dispatched':'DISPATCHED_TO_SDK', 'exception':'SDK_CALL_FAILED'}[stage]
                    print(f'{datetime.now(timezone.utc).isoformat(timespec="seconds")} SDK_VOLUME {action}: {verb} $UD.hotkey({key}); source={source}; scope={scope}; host_effect=UNVERIFIED', flush=True)
                    self._respond(200, {'ok': True, 'logged': True})
                    return
                if self.path == '/resolve':
                    action = payload.get('action')
                    if action not in CUSTOM_ACTIONS:
                        raise ValueError('Unsupported rotation action')
                    scope = validate_scope(payload.get('scope'))
                    supplied = payload.get('definition')
                    if supplied is not None:
                        user_script(supplied)
                    configured = load_saved_settings(settings_path).get(scope, {})
                    if action in configured:
                        definition = configured[action]
                        source = 'Ulanzi Studio settings'
                    elif supplied is not None:
                        definition = supplied
                        source = 'plugin settings'
                    else:
                        fallback = json.loads(Path(rotation_path).read_text(encoding='utf-8'))
                        if not isinstance(fallback, dict) or action not in fallback:
                            raise ValueError('Missing fallback rotation mapping')
                        definition = fallback[action]
                        source = 'rotation.json'
                    user_script(definition)  # strict allowlist validation
                    self._respond(200, {'ok': True, 'action': action, 'definition': definition, 'source': source})
                    return
                if self.path in ('/settings', '/settings/read'):
                    scope = validate_scope(payload.get('scope'))
                    saved = load_saved_settings(settings_path)
                    if self.path == '/settings/read':
                        self._respond(200, {'ok': True, 'rotation': saved.get(scope)})
                        return
                    rotation = validated_rotation(payload.get('rotation'))
                    saved[scope] = rotation
                    write_saved_settings(settings_path, saved)
                    print(f'SETTINGS saved for {scope}: ' + ', '.join(
                        f'{k}={describe_definition(v)}' for k, v in rotation.items()), flush=True)
                    self._respond(200, {'ok': True, 'saved': True, 'rotation': rotation})
                    return

                action = payload.get('action')
                if not isinstance(action, str) or action not in ALLOWED_ACTIONS:
                    self._respond(400, {'ok': False, 'error': 'Unsupported action'})
                    return
                definition = payload.get('definition')
                if 'definition' in payload and (action not in CUSTOM_ACTIONS or not isinstance(definition, dict)):
                    self._respond(400, {'ok': False, 'error': 'Overrides allowed only for rotation actions'})
                    return
                if definition is not None:
                    user_script(definition)
                scope = payload.get('scope')
                if scope is not None:
                    validate_scope(scope)
                source = 'fixed'
                if action in CUSTOM_ACTIONS:
                    configured = load_saved_settings(settings_path).get(scope, {}) if scope else {}
                    if action in configured:
                        definition = configured[action]
                        source = 'Ulanzi Studio settings'
                    elif definition is not None:
                        source = 'plugin settings'
                    else:
                        source = 'rotation.json'
                    if definition is not None:
                        user_script(definition)
                    # Log the *actual action type*, including no-op and legacy fallback.
                    if definition is None:
                        fallback = json.loads(Path(rotation_path).read_text(encoding='utf-8'))
                        if action not in fallback:
                            raise ValueError('Missing fallback mapping for ' + action)
                        log_definition = fallback[action]
                    else:
                        log_definition = definition
                    print(f'ACTION {action}: received; {describe_definition(log_definition)}; source={source}', flush=True)
                else:
                    print(f'ACTION {action}: received; fixed Vorssaint shortcut', flush=True)
                effective_definition = log_definition if action in CUSTOM_ACTIONS else None
                if action in CUSTOM_ACTIONS and effective_definition['type'] == 'volume':
                    print(f'MEDIA_KEY {action}: requested; source={source}; '
                          f'step={effective_definition["step"]:+d}; scope={scope}', flush=True)
                result = send(action, effective_definition)
                effect = result.get('effect') if isinstance(result, dict) else None
                verb = 'queued' if effect == 'PENDING' else 'sent'
                print(f'ACTION {action}: {verb}; source={source}; '
                      f'effect={effect or "NOT_APPLICABLE"}', flush=True)
                self._respond(200, {'ok': True, 'action': action, 'source': source,
                                    'effect': effect, 'volume': result.get('after') if isinstance(result, dict) and result.get('backend') == 'CoreAudio' else None})
            except (subprocess.TimeoutExpired, RuntimeError, OSError, ValueError) as error:
                print(f'ERROR: {error}', flush=True)
                self._respond(503, {'ok': False, 'error': str(error)[:400]})
            except (TypeError, json.JSONDecodeError) as error:
                self._respond(400, {'ok': False, 'error': str(error)[:400]})

        def log_message(self, format_string, *args):
            pass

    return ThreadingHTTPServer(('127.0.0.1', port), Handler)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True, help='Path to existing bridge config.json')
    parser.add_argument('--test-open', action='store_true')
    args = parser.parse_args()
    cfg_path = Path(args.config)
    cfg = json.loads(cfg_path.read_text(encoding='utf-8'))
    token = cfg.get('token', '')
    if not isinstance(token, str) or len(token) < 24:
        raise SystemExit('Invalid installation config.')
    if args.test_open:
        run_script(fixed_script('open'))
        print('Opening shortcut sent. Check whether Vorssaint opened.')
        return
    port = int(cfg.get('port', PORT))
    server = make_server(token, port, rotation_path=cfg_path.with_name('rotation.json'))
    print(f'Vorssaint Dial Bridge v0.9.8 listening at http://127.0.0.1:{port}', flush=True)
    try:
        server.serve_forever(poll_interval=0.1)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()