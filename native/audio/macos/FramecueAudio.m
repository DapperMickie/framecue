#if defined(FRAMECUE_CROSS)
#import "CrossHeaders.h"
#else
#import <AppKit/AppKit.h>
#import <CoreMedia/CoreMedia.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#endif

#include "PCM.h"
#include <errno.h>
#include <limits.h>
#include <signal.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

// These assertions run against both the cross declarations and the macOS SDK.
_Static_assert(sizeof(pid_t) == 4 && sizeof(CMItemCount) == 8, "Unexpected Darwin integer ABI");
_Static_assert(SCStreamOutputTypeAudio == 1, "Unexpected SCStream audio output type");
_Static_assert(sizeof(AudioStreamBasicDescription) == 40 &&
               offsetof(AudioStreamBasicDescription, mBitsPerChannel) == 32, "Unexpected PCM format");
_Static_assert(sizeof(AudioBuffer) == 16 && offsetof(AudioBufferList, mBuffers) == 8,
               "Unexpected AudioBufferList layout");
_Static_assert(kAudioFormatLinearPCM == 0x6c70636d && kAudioFormatFlagIsFloat == 1 &&
               kAudioFormatFlagIsBigEndian == 2 && kAudioFormatFlagIsSignedInteger == 4 &&
               kAudioFormatFlagIsNonInterleaved == 32, "Unexpected Core Audio format flags");

static void sendBytes(int descriptor, const void *bytes, size_t count) {
    const uint8_t *cursor = bytes;
    while (count) {
        ssize_t written = write(descriptor, cursor, count);
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) _exit(1);
        cursor += written;
        count -= (size_t)written;
    }
}

static _Noreturn void fail(const char *message) {
    sendBytes(STDERR_FILENO, message, strlen(message));
    sendBytes(STDERR_FILENO, "\n", 1);
    _exit(1);
}

static bool selectable(NSRunningApplication *app) {
    return app && !app.terminated && app.processIdentifier > 0 &&
           app.activationPolicy == NSApplicationActivationPolicyRegular &&
           app.bundleIdentifier.length && app.localizedName.length;
}

static void listApplications(void) {
    // Enumerating applications must not request screen access, open any audio
    // stream, or collect window titles.
    NSArray<NSRunningApplication *> *apps = NSWorkspace.sharedWorkspace.runningApplications;
    NSMutableArray *rows = [NSMutableArray new];
    for (NSUInteger i = 0; i < apps.count; ++i) {
        NSRunningApplication *app = apps[i];
        if (!selectable(app)) continue;
        char pid[16];
        snprintf(pid, sizeof pid, "%d", app.processIdentifier);
        [rows addObject:@{@"id": [NSString stringWithUTF8String:pid],
                          @"name": app.localizedName, @"key": app.bundleIdentifier}];
    }
    NSData *encoded = [NSJSONSerialization dataWithJSONObject:rows options:0 error:NULL];
    if (!encoded) fail("Cannot list local applications.");
    sendBytes(STDOUT_FILENO, encoded.bytes, encoded.length);
    sendBytes(STDOUT_FILENO, "\n", 1);
}

static void writeSamples(CMSampleBufferRef sample) {
    CMItemCount total = CMSampleBufferGetNumSamples(sample);
    if (!total) return;
    if (total < 0 || total > INT32_MAX) fail("Invalid audio sample count.");
    CMFormatDescriptionRef description = CMSampleBufferGetFormatDescription(sample);
    const AudioStreamBasicDescription *format =
        description ? CMAudioFormatDescriptionGetStreamBasicDescription(description) : NULL;
    if (!format || format->mFormatID != kAudioFormatLinearPCM ||
        format->mSampleRate != kFramecueRate || format->mChannelsPerFrame != 2 ||
        (format->mFormatFlags & kAudioFormatFlagIsBigEndian))
        fail("The application did not provide stereo 48 kHz PCM.");

    bool planar = (format->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
    bool floating = (format->mFormatFlags & kAudioFormatFlagIsFloat) != 0;
    unsigned width = floating ? 4 : 2;
    if ((!floating && !(format->mFormatFlags & kAudioFormatFlagIsSignedInteger)) ||
        format->mBitsPerChannel != width * 8 ||
        format->mBytesPerFrame != width * (planar ? 1 : 2))
        fail("Unsupported application audio format.");

    // A fixed-size work area bounds callback memory even for large input buffers.
    struct { uint32_t mNumberBuffers; AudioBuffer mBuffers[2]; } list;
    _Alignas(16) uint8_t data[2][kFramecueFrames * 2 * sizeof(float)];
    int16_t pcm[kFramecueFrames * 2];
    for (int32_t offset = 0; offset < total;) {
        int32_t count = (int32_t)total - offset;
        if (count > kFramecueFrames) count = kFramecueFrames;
        list.mNumberBuffers = planar ? 2 : 1;
        uint32_t size = (uint32_t)count * format->mBytesPerFrame;
        for (unsigned i = 0; i < list.mNumberBuffers; ++i) {
            list.mBuffers[i] = (AudioBuffer){planar ? 1u : 2u, size, data[i]};
        }
        if (CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, offset, count,
                                                         (AudioBufferList *)&list) != 0)
            fail("Could not read application audio.");
        interleavePCM(pcm, data[0], data[1], count, floating, planar);
        sendBytes(STDOUT_FILENO, pcm, (size_t)count * 2 * sizeof(int16_t));
        offset += count;
    }
}

@interface AudioOutput : NSObject <SCStreamOutput, SCStreamDelegate>
@end

static atomic_bool ready;
static atomic_bool stopping;
static SCStream *capture;
static AudioOutput *sink;
static dispatch_source_t appExit;

@implementation AudioOutput
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    if (type == SCStreamOutputTypeAudio && atomic_load(&ready) && !atomic_load(&stopping))
        writeSamples(sample);
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    if (!atomic_load(&stopping)) fail("Application audio capture stopped.");
}
@end

static void watchParent(void) {
    // Keep blocking pipe reads off both the capture and the main queue.
    dispatch_queue_t queue = dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0);
    dispatch_async(queue, ^{
        char data[64];
        ssize_t n;
        do { n = read(STDIN_FILENO, data, sizeof data); } while (n > 0 || (n < 0 && errno == EINTR));
        atomic_store(&stopping, true);
        // A permission prompt or a blocked output pipe must not keep an orphan alive.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), queue, ^{ _exit(0); });
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!capture || !atomic_load(&ready)) _exit(0);
            [capture stopCaptureWithCompletionHandler:^(NSError *error) { _exit(0); }];
        });
    });
}

static void beginCapture(SCShareableContent *content, pid_t pid, NSString *bundle) {
    SCDisplay *display = content.displays.firstObject;
    if (!display) fail("No display is available to ScreenCaptureKit.");
    SCRunningApplication *selected = nil;
    NSArray<SCRunningApplication *> *apps = content.applications;
    for (NSUInteger i = 0; i < apps.count; ++i) {
        SCRunningApplication *app = apps[i];
        if (app.processID == pid && [app.bundleIdentifier isEqualToString:bundle]) {
            selected = app;
            break;
        }
    }
    if (!selected) fail("The requested application is no longer available.");

    // Always use one positive app filter. An empty exclusion list would capture
    // other apps too. The display is required by SCK, but we install no video sink.
    SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display
                                               includingApplications:@[selected]
                                                    exceptingWindows:[NSArray new]];
    if (!filter) fail("Could not isolate the requested application.");
    SCStreamConfiguration *configuration = [SCStreamConfiguration new];
    configuration.width = 32;
    configuration.height = 32;
    configuration.capturesAudio = YES;
    configuration.excludesCurrentProcessAudio = YES;
    configuration.sampleRate = kFramecueRate;
    configuration.channelCount = 2;

    sink = [AudioOutput new];
    capture = [[SCStream alloc] initWithFilter:filter configuration:configuration delegate:sink];
    dispatch_queue_t output = dispatch_queue_create("studio.framecue.application-audio", DISPATCH_QUEUE_SERIAL);
    if (![capture addStreamOutput:sink type:SCStreamOutputTypeAudio sampleHandlerQueue:output error:NULL])
        fail("Could not configure application audio.");
    [capture startCaptureWithCompletionHandler:^(NSError *error) {
        if (atomic_load(&stopping)) _exit(0);
        if (error) fail("Allow screen and system audio recording for Framecue in System Settings.");
        sendBytes(STDERR_FILENO, "READY\n", 6);
        atomic_store(&ready, true);
    }];
}

static void captureApplication(const char *input, const char *check) {
    if (!input[0] || strspn(input, "0123456789") != strlen(input)) fail("Invalid application ID.");
    long number = strtol(input, NULL, 10);
    if (number <= 0 || number > INT32_MAX) fail("Invalid application ID.");
    pid_t pid = (pid_t)number;
    NSRunningApplication *app = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
    if (!selectable(app)) fail("Select a running application.");
    NSString *bundle = app.bundleIdentifier;
    if (!bundle.length || (check && ![bundle isEqualToString:[NSString stringWithUTF8String:check]]))
        fail("The selected application has changed. Select it again.");

    watchParent();
    appExit = dispatch_source_create(DISPATCH_SOURCE_TYPE_PROC, (uintptr_t)pid,
                                     DISPATCH_PROC_EXIT, dispatch_get_main_queue());
    if (!appExit) fail("Could not watch the selected application.");
    dispatch_source_set_event_handler(appExit, ^{
        if (!atomic_load(&stopping)) fail("The selected application exited.");
    });
    dispatch_resume(appExit);
    [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *content,
                                                                 NSError *error) {
        if (error || !content)
            fail("Allow screen and system audio recording for Framecue in System Settings.");
        dispatch_async(dispatch_get_main_queue(), ^{
            @autoreleasepool { beginCapture(content, pid, bundle); }
        });
    }];
}

int main(int argc, const char *argv[]) {
    signal(SIGPIPE, SIG_IGN);
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "list") == 0) {
            listApplications();
            return 0;
        }
        if ((argc != 3 && argc != 4) || strcmp(argv[1], "capture") != 0)
            fail("Usage: framecue-audio list | capture <pid> [bundle-id]");
        captureApplication(argv[2], argc == 4 ? argv[3] : NULL);
    }
    dispatch_main();
}
