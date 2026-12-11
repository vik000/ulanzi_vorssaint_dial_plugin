import contextlib
import ctypes
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.request
from unittest.mock import patch

P = Path(__file__).resolve().parents[1] / 'bridge/helper.py'
spec = importlib.util.spec_from_file_location('v098_helper', P)
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)
TOKEN = 't' * 40
SCOPE = 'com.ulanzi.ulanzistudio.vorssaintdial.encoder___0_2___slot-123'


class FakeAudio:
    def __init__(self, vol=0.25, permission=1, rc=0, delay=0):
        self.volume = vol
        self.permission = permission
        self.rc = rc
        self.delay = delay
        self.events = []

    def vb_media_preflight(self):
        return self.permission

    def vb_media_send(self, sign, hold_ms):
        self.events.append((sign, hold_ms))
        if self.delay: time.sleep(self.delay)
        if self.rc: return self.rc
        self.volume = max(0.0, min(1.0, self.volume + sign * .0625))
        return 0

    def vb_probe(self, pointer):
        r = ctypes.cast(pointer, ctypes.POINTER(h.NativeVolumeResult)).contents
        r.before = self.volume
        return 0


class NativeMediaTests(unittest.TestCase):
    def test_one_turn_posts_one_80ms_pair_and_reports_change(self):
        fake = FakeAudio(vol=.50)
        out = io.StringIO()
        with contextlib.redirect_stdout(out), patch.object(h.subprocess, 'run', side_effect=AssertionError('no subprocess')):
            bridge = h.NativeMediaDispatcher(native=fake, probe=fake)
            res = bridge.submit('idle_clockwise', {'type':'volume','step':4})
            self.assertEqual(res['effect'],'PENDING')
            bridge.pending.join()
        self.assertEqual(fake.events,[(1,80)])
        self.assertIn('volume_before=50; volume_after=56',out.getvalue())
        self.assertIn('observed_effect=CHANGED',out.getvalue())
        self.assertIn('NX_KEYTYPE_SOUND_UP',out.getvalue())

    def test_reverse_turn_order_preserved(self):
        fake = FakeAudio(vol=.50)
        with contextlib.redirect_stdout(io.StringIO()):
            bridge = h.NativeMediaDispatcher(native=fake, probe=fake)
            for step in (4,4,-4,-4,4):
                bridge.submit('idle_clockwise' if step>0 else 'idle_anticlockwise',{'type':'volume','step':step})
            bridge.pending.join()
        self.assertEqual(fake.events,[(1,80),(1,80),(-1,80),(-1,80),(1,80)])

    def test_no_volume_device_probe_does_not_block_events(self):
        fake = FakeAudio()
        class BadProbe:
            def vb_probe(self,pointer): return 123
        out=io.StringIO()
        with contextlib.redirect_stdout(out):
            bridge=h.NativeMediaDispatcher(native=fake,probe=BadProbe())
            bridge.submit('hold_anticlockwise',{'type':'volume','step':-10})
            bridge.pending.join()
        self.assertEqual(fake.events,[(-1,80)])
        self.assertIn('observed_effect=UNVERIFIED',out.getvalue())

    def test_permission_not_granted_is_explicit_but_event_attempted(self):
        fake=FakeAudio(permission=0)
        out=io.StringIO()
        with contextlib.redirect_stdout(out):
            bridge=h.NativeMediaDispatcher(native=fake,probe=fake)
            bridge.submit('idle_clockwise',{'type':'volume','step':4})
            bridge.pending.join()
        self.assertEqual(fake.events,[(1,80)])
        self.assertIn('event_permission=NOT_GRANTED',out.getvalue())

    def test_native_call_failure_logged_not_falsely_marked_changed(self):
        fake=FakeAudio(rc=11)
        out=io.StringIO()
        with contextlib.redirect_stdout(out):
            bridge=h.NativeMediaDispatcher(native=fake,probe=fake)
            bridge.submit('idle_clockwise',{'type':'volume','step':10})
            bridge.pending.join()
        self.assertIn('ERROR Media-key injection failed',out.getvalue())
        self.assertNotIn('observed_effect=CHANGED',out.getvalue())

    def test_injected_volume_request_http_uses_studio_settings(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            (root/'rotation.json').write_text(json.dumps({'idle_clockwise':{'type':'volume','step':10}}))
            (root/'studio-settings.json').write_text(json.dumps({SCOPE:{'idle_clockwise':{'type':'volume','step':4}}}))
            sent=[]
            def send(action,definition):
                sent.append((action,definition))
                return {'effect':'PENDING','backend':'macOS_media_key'}
            srv=h.make_server(TOKEN,port=0,send=send,rotation_path=root/'rotation.json',settings_path=root/'studio-settings.json')
            t=threading.Thread(target=srv.serve_forever,daemon=True)
            t.start()
            try:
                req=urllib.request.Request(f'http://127.0.0.1:{srv.server_address[1]}/action',
                    data=json.dumps({'token':TOKEN,'action':'idle_clockwise','scope':SCOPE}).encode(),
                    headers={'Content-Type':'application/json'})
                with contextlib.redirect_stdout(io.StringIO()) as out:
                    res=json.load(urllib.request.urlopen(req,timeout=3))
                self.assertEqual(sent,[('idle_clockwise',{'type':'volume','step':4})])
                self.assertEqual(res['source'],'Ulanzi Studio settings')
                self.assertEqual(res['effect'],'PENDING')
                self.assertIn('ACTION idle_clockwise: queued',out.getvalue())
            finally:
                srv.shutdown(); srv.server_close(); t.join(timeout=2)

    def test_fixed_vorssaint_keystrokes_unchanged(self):
        self.assertIn('control down, option down, command down',h.fixed_script('open'))
        self.assertIn('key code 124',h.fixed_script('clockwise'))
        self.assertIsNone(h.user_script({'type':'volume','step':4}))
        with self.assertRaises(ValueError): h.user_script({'type':'volume','step':100})

    def test_probe_error_never_blocks_media_keys(self):
        fake = FakeAudio()
        class ExceptionProbe:
            def vb_probe(self, pointer): raise OSError('test probe missing')
        with contextlib.redirect_stdout(io.StringIO()):
            bridge=h.NativeMediaDispatcher(native=fake,probe=ExceptionProbe())
            bridge.submit('idle_anticlockwise',{'type':'volume','step':-4})
            bridge.pending.join()
        self.assertEqual(fake.events,[(-1,80)])

if __name__=='__main__': unittest.main()
