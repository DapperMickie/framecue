#pragma once

// Minimal declarations for the optional cross build. macOS builds use Apple's
// real SDK headers. The ABI checks in FramecueAudio.m are shared by both builds.
#import <objc/NSObject.h>
#import <dispatch/dispatch.h>
#include <stdint.h>

@class NSError, NSNumber, NSDictionary, NSData;
@interface NSString : NSObject
@property(readonly) NSUInteger length;
@property(readonly) const char *UTF8String;
+ (instancetype)stringWithUTF8String:(const char *)text;
- (BOOL)isEqualToString:(NSString *)other;
@end
@interface NSArray<__covariant T> : NSObject
@property(readonly) NSUInteger count;
@property(readonly) T firstObject;
- (T)objectAtIndexedSubscript:(NSUInteger)index;
+ (instancetype)arrayWithObjects:(const id [])objects count:(NSUInteger)count;
@end
@interface NSMutableArray<T> : NSArray<T>
- (void)addObject:(T)object;
@end
@interface NSDictionary : NSObject
+ (instancetype)dictionaryWithObjects:(const id [])values forKeys:(const id [])keys count:(NSUInteger)count;
@end
@interface NSData : NSObject
@property(readonly) NSUInteger length;
@property(readonly) const void *bytes;
@end
@interface NSJSONSerialization : NSObject
+ (NSData *)dataWithJSONObject:(id)object options:(NSUInteger)options error:(NSError **)error;
@end
enum { NSApplicationActivationPolicyRegular = 0 };
@interface NSRunningApplication : NSObject
@property(readonly) NSInteger activationPolicy;
@property(readonly) pid_t processIdentifier;
@property(readonly) NSString *bundleIdentifier;
@property(readonly) NSString *localizedName;
@property(readonly, getter=isTerminated) BOOL terminated;
+ (instancetype)runningApplicationWithProcessIdentifier:(pid_t)pid;
@end
@interface NSWorkspace : NSObject
@property(class, readonly) NSWorkspace *sharedWorkspace;
@property(readonly) NSArray<NSRunningApplication *> *runningApplications;
@end

typedef struct opaqueCMSampleBuffer *CMSampleBufferRef;
typedef const struct opaqueCMFormatDescription *CMFormatDescriptionRef;
typedef long CMItemCount;
typedef struct {
    double mSampleRate;
    uint32_t mFormatID, mFormatFlags, mBytesPerPacket, mFramesPerPacket;
    uint32_t mBytesPerFrame, mChannelsPerFrame, mBitsPerChannel, mReserved;
} AudioStreamBasicDescription;
typedef struct { uint32_t mNumberChannels, mDataByteSize; void *mData; } AudioBuffer;
typedef struct { uint32_t mNumberBuffers; AudioBuffer mBuffers[1]; } AudioBufferList;
enum {
    kAudioFormatLinearPCM = 0x6c70636d,
    kAudioFormatFlagIsFloat = 1,
    kAudioFormatFlagIsBigEndian = 2,
    kAudioFormatFlagIsSignedInteger = 4,
    kAudioFormatFlagIsNonInterleaved = 32
};
extern CMItemCount CMSampleBufferGetNumSamples(CMSampleBufferRef);
extern CMFormatDescriptionRef CMSampleBufferGetFormatDescription(CMSampleBufferRef);
extern const AudioStreamBasicDescription *CMAudioFormatDescriptionGetStreamBasicDescription(
    CMFormatDescriptionRef);
extern int32_t CMSampleBufferCopyPCMDataIntoAudioBufferList(
    CMSampleBufferRef, int32_t, int32_t, AudioBufferList *);

@class SCDisplay, SCStream;
typedef NSInteger SCStreamOutputType;
enum { SCStreamOutputTypeAudio = 1 };
@interface SCRunningApplication : NSObject
@property(readonly) pid_t processID;
@property(readonly) NSString *bundleIdentifier;
@end
@interface SCShareableContent : NSObject
@property(readonly) NSArray<SCRunningApplication *> *applications;
@property(readonly) NSArray<SCDisplay *> *displays;
+ (void)getShareableContentWithCompletionHandler:(void (^)(SCShareableContent *, NSError *))handler;
@end
@interface SCContentFilter : NSObject
- (instancetype)initWithDisplay:(SCDisplay *)display
          includingApplications:(NSArray<SCRunningApplication *> *)applications
               exceptingWindows:(NSArray *)exceptions;
@end
@interface SCStreamConfiguration : NSObject
@property NSInteger sampleRate;
@property NSInteger channelCount;
@property BOOL capturesAudio;
@property BOOL excludesCurrentProcessAudio;
@property size_t width;
@property size_t height;
@end
@protocol SCStreamOutput <NSObject>
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)buffer
        ofType:(SCStreamOutputType)type;
@end
@protocol SCStreamDelegate <NSObject>
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error;
@end
@interface SCStream : NSObject
- (instancetype)initWithFilter:(SCContentFilter *)filter
                 configuration:(SCStreamConfiguration *)configuration
                      delegate:(id<SCStreamDelegate>)delegate;
- (BOOL)addStreamOutput:(id<SCStreamOutput>)output type:(SCStreamOutputType)type
     sampleHandlerQueue:(dispatch_queue_t)queue error:(NSError **)error;
- (void)startCaptureWithCompletionHandler:(void (^)(NSError *))handler;
- (void)stopCaptureWithCompletionHandler:(void (^)(NSError *))handler;
@end
