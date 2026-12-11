/* Vorssaint low-latency Core Audio volume control, v0.9.7.
 * Built as a dynamic library and called in-process from the Python bridge.
 * No media-key injection, subprocess, AppleScript or fixed sleep on the normal path.
 */
#include <CoreAudio/CoreAudio.h>
#include <AudioToolbox/AudioToolbox.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <unistd.h>

typedef struct {
    uint32_t device;
    int32_t method; /* 1 = master, 2 = virtual-master, 3 = channel */
    float before;
    float after;
    int32_t effect; /* 1 = changed, 0 = at limit, -1 = unchanged, -2 = opposite */
    int32_t error;  /* last OSStatus or negative internal error */
} VBResult;

static float clamp_volume(float v) {
    if (v < 0.0f) return 0.0f;
    if (v > 1.0f) return 1.0f;
    return v;
}

static AudioDeviceID output_device(void) {
    AudioDeviceID device = kAudioObjectUnknown;
    UInt32 size = sizeof(device);
    AudioObjectPropertyAddress a = {
        kAudioHardwarePropertyDefaultOutputDevice,
        kAudioObjectPropertyScopeGlobal,
        kAudioObjectPropertyElementMain
    };
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL,
                                   &size, &device) != noErr) return kAudioObjectUnknown;
    return device;
}

static bool readable(AudioDeviceID device, AudioObjectPropertyAddress *a, float *out) {
    UInt32 size = sizeof(*out);
    return AudioObjectHasProperty(device, a) &&
           AudioObjectGetPropertyData(device, a, 0, NULL, &size, out) == noErr &&
           isfinite(*out) && *out >= 0.0f && *out <= 1.0f;
}

static bool writable(AudioDeviceID device, AudioObjectPropertyAddress *a) {
    Boolean yes = false;
    return AudioObjectHasProperty(device, a) &&
           AudioObjectIsPropertySettable(device, a, &yes) == noErr && yes;
}

static int attempt(AudioDeviceID dev, AudioObjectPropertyAddress a,
                   int method, int step, int probe, VBResult *r) {
    float before = 0.0f;
    if (!writable(dev, &a) || !readable(dev, &a, &before)) return -1;
    r->device = (uint32_t)dev;
    r->method = method;
    r->before = before;
    r->after = before;
    if (probe) { r->effect = 0; return 0; }

    const float target = clamp_volume(before + ((float)step / 100.0f));
    if (fabsf(target - before) < 0.00001f) {r->effect = 0; return 0;}
    OSStatus status = AudioObjectSetPropertyData(dev, &a, 0, NULL, sizeof(target), &target);
    if (status != noErr) {r->error = (int32_t)status; return -2;}

    float after = 0.0f;
    if (!readable(dev, &a, &after)) {r->error = -3; return -2;}
    /* Only retry an asynchronous readback; the ordinary path never sleeps. */
    if (fabsf(after - before) <= 0.00001f) {
        usleep(2000);
        if (!readable(dev, &a, &after)) {r->error = -4; return -2;}
        if (fabsf(after - before) <= 0.00001f) {
            usleep(4000);
            if (!readable(dev, &a, &after)) {r->error = -5; return -2;}
        }
    }
    r->after = after;
    if (fabsf(after - before) <= 0.00001f) {r->effect = -1; return -2;}
    if ((after > before) != (step > 0)) {r->effect = -2; return -2;}
    r->effect = 1;
    return 0;
}

static int operate(int step, int probe, VBResult *out) {
    if (!out) return 64;
    memset(out, 0, sizeof(*out));
    if (!probe && (step < -20 || step > 20 || step == 0)) {out->error = -64; return 64;}
    AudioDeviceID dev = output_device();
    if (dev == kAudioObjectUnknown) {out->error = -2; return 2;}
    out->device = (uint32_t)dev;
    AudioObjectPropertyAddress master = {
        kAudioDevicePropertyVolumeScalar,
        kAudioDevicePropertyScopeOutput,
        kAudioObjectPropertyElementMain
    };
    int rc = attempt(dev, master, 1, step, probe, out);
    if (rc == 0) return 0;
    /* If a write occurred but readback failed, do not write a second property. */
    if (rc != -1) return 3;
    AudioObjectPropertyAddress virtual_master = {
        kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
        kAudioDevicePropertyScopeOutput,
        kAudioObjectPropertyElementMain
    };
    rc = attempt(dev, virtual_master, 2, step, probe, out);
    if (rc == 0) return 0;
    if (rc != -1) return 3;
    int changed = 0;
    for (AudioObjectPropertyElement ch=1; ch<=2; ++ch) {
        AudioObjectPropertyAddress channel = {
            kAudioDevicePropertyVolumeScalar, kAudioDevicePropertyScopeOutput, ch
        };
        if (attempt(dev, channel, 3, step, probe, out) == 0) ++changed;
    }
    if (changed) return 0;
    if (out->error == 0) out->error = -5;
    return 3;
}

/* Exported C ABI, deliberately not a device driver or HID emulator. */
int vb_probe(VBResult *out) {return operate(0, 1, out);}
int vb_change(int step, VBResult *out) {return operate(step, 0, out);}
