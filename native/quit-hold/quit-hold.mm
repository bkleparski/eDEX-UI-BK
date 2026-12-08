#import <AppKit/AppKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <node_api.h>

static NSPanel *panel;
static NSTimer *timer;
static unsigned short heldKey;
static id monitor;
static const NSTimeInterval duration = 1.5;

static void trace(const char *state) {
    if (getenv("EBARTNET_TRACE_QUIT_HOLD")) NSLog(@"Cmd+Q %s", state);
}

static void cancelHold(void) {
    if (panel) trace("hide");
    [timer invalidate];
    timer = nil;
    [panel.parentWindow removeChildWindow:panel];
    [panel orderOut:nil];
    panel = nil;
}

static void startHold(NSWindow *owner, NSEvent *event) {
    if (!owner || panel || event.isARepeat) return;
    NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
    heldKey = event.keyCode;
    trace("show");
    // AppKit may omit a key-up during a Command shortcut. If macOS exposes
    // the pressed key here, also sample it while the overlay is visible.
    const bool sampleKey = CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, heldKey);
    NSRect frame = NSMakeRect(NSMidX(owner.frame) - 150, NSMinY(owner.frame) + 52, 300, 58);
    panel = [[NSPanel alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless
                                        backing:NSBackingStoreBuffered defer:NO];
    panel.opaque = NO;
    panel.backgroundColor = NSColor.clearColor;
    panel.hasShadow = YES;
    panel.ignoresMouseEvents = YES;
    NSVisualEffectView *view = [[NSVisualEffectView alloc] initWithFrame:panel.contentView.bounds];
    view.material = NSVisualEffectMaterialHUDWindow;
    view.state = NSVisualEffectStateActive;
    view.wantsLayer = YES;
    view.layer.cornerRadius = 9;
    view.layer.masksToBounds = YES;
    panel.contentView = view;
    NSTextField *label = [NSTextField labelWithString:@"CMD+Q ZAMYKANIE"];
    label.frame = NSMakeRect(14, 28, 272, 19);
    label.alignment = NSTextAlignmentCenter;
    [view addSubview:label];
    NSProgressIndicator *bar = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(14, 12, 272, 12)];
    bar.indeterminate = NO;
    bar.maxValue = duration;
    [view addSubview:bar];
    [owner addChildWindow:panel ordered:NSWindowAbove];
    [panel orderFront:nil];
    timer = [NSTimer timerWithTimeInterval:1.0/60 repeats:YES block:^(NSTimer *tick) {
        if (!NSApp.active || !owner.isKeyWindow ||
            (sampleKey && !CGEventSourceKeyState(kCGEventSourceStateCombinedSessionState, heldKey))) { cancelHold(); return; }
        NSTimeInterval elapsed = NSProcessInfo.processInfo.systemUptime - start;
        bar.doubleValue = MIN(elapsed, duration);
        if (elapsed >= duration) {
            cancelHold();
            trace("completed");
            [NSApp terminate:nil];
        }
    }];
    [NSRunLoop.mainRunLoop addTimer:timer forMode:NSRunLoopCommonModes];
}

static napi_value install(napi_env env, napi_callback_info info) {
    if (!monitor) {
        monitor = [NSEvent addLocalMonitorForEventsMatchingMask:
            NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged
            handler:^NSEvent *(NSEvent *event) {
                if (getenv("EBARTNET_TRACE_QUIT_HOLD") && (event.keyCode == heldKey || event.keyCode == 12 || event.keyCode == 55))
                    NSLog(@"Cmd+Q event %ld key %d flags %lu", (long)event.type, event.keyCode, (unsigned long)event.modifierFlags);
                NSEventModifierFlags mods = event.modifierFlags &
                    (NSEventModifierFlagCommand | NSEventModifierFlagOption |
                     NSEventModifierFlagControl | NSEventModifierFlagShift);
                if (panel && (mods != NSEventModifierFlagCommand ||
                    (event.type == NSEventTypeKeyUp && event.keyCode == heldKey))) cancelHold();
                if (event.type == NSEventTypeKeyDown && mods == NSEventModifierFlagCommand &&
                    [event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"q"]) {
                    startHold(NSApp.keyWindow, event);
                    return nil;
                }
                return event;
            }];
    }
    return nullptr;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "install", NAPI_AUTO_LENGTH, install, nullptr, &fn);
    return fn;
}
