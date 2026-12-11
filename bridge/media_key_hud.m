#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <unistd.h>

// Derived from the isolated media-key probe which was tested successfully
// on the user's Mac. This sends a standard macOS system-defined media-key
// pair, not a raw HID report. There is deliberately no CoreAudio fallback:
// the caller must know whether the media-key path actually worked.
static int media_event(int code, int down) {
    int mark = down ? 0xA : 0xB;
    NSEvent *ev = [NSEvent otherEventWithType:NSEventTypeSystemDefined
                                    location:NSZeroPoint
                               modifierFlags:(NSEventModifierFlags)(mark << 8)
                                   timestamp:0
                                windowNumber:0
                                     context:nil
                                     subtype:8
                                       data1:(code << 16) | (mark << 8)
                                       data2:-1];
    if (!ev || !ev.CGEvent) return 0;
    CGEventPost(kCGHIDEventTap, ev.CGEvent);
    return 1;
}

// 1=permission already granted, 0=not granted, -1=unavailable.
int vb_media_preflight(void) {
    if (@available(macOS 10.15, *)) {
        return CGPreflightPostEventAccess() ? 1 : 0;
    }
    return -1;
}

// sign 1=up, -1=down. Returns 0 for *posted* events (delivery is unacknowledged).
// The 80ms hold matches the independently successful standalone test.
int vb_media_send(int sign, int hold_ms) {
    if ((sign != 1 && sign != -1) || hold_ms < 50 || hold_ms > 200)
        return 64;
    @autoreleasepool {
        int code = sign > 0 ? 0 : 1; // NX_KEYTYPE_SOUND_UP / SOUND_DOWN
        if (!media_event(code, 1)) return 11;
        usleep((useconds_t)hold_ms * 1000);
        if (!media_event(code, 0)) return 12;
        return 0;
    }
}
