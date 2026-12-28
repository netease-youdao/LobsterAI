#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <signal.h>
#import <unistd.h>

// Private CoreGraphics virtual display classes resolved at runtime via
// NSClassFromString so linking succeeds against the public macOS SDK.
@interface LobsterVirtualDisplayMode : NSObject
- (instancetype)initWithWidth:(unsigned int)width
                       height:(unsigned int)height
                  refreshRate:(double)refreshRate;
@end

@interface LobsterVirtualDisplayDescriptor : NSObject
@property (strong, nonatomic) dispatch_queue_t queue;
@property (copy, nonatomic) NSString *name;
@property (nonatomic) unsigned int maxPixelsWide;
@property (nonatomic) unsigned int maxPixelsHigh;
@property (nonatomic) CGSize sizeInMillimeters;
@property (nonatomic) unsigned int serialNum;
@property (nonatomic) unsigned int vendorID;
@property (nonatomic) unsigned int productID;
@property (nonatomic) CGPoint redPrimary;
@property (nonatomic) CGPoint greenPrimary;
@property (nonatomic) CGPoint bluePrimary;
@property (nonatomic) CGPoint whitePoint;
@end

@interface LobsterVirtualDisplaySettings : NSObject
@property (copy, nonatomic) NSArray *modes;
@property (nonatomic) unsigned int hiDPI;
@end

@interface LobsterVirtualDisplay : NSObject
- (instancetype)initWithDescriptor:(id)descriptor;
- (BOOL)applySettings:(id)settings;
@property (readonly, nonatomic) CGDirectDisplayID displayID;
@end

static const double kMinWidth = 1440.0;
static const double kMinHeight = 900.0;
static const unsigned int kVirtualWidth = 1600;
static const unsigned int kVirtualHeight = 1000;

static void writeReady(NSString *readyPath, NSString *status) {
  fprintf(stdout, "[ci-display] %s\n", status.UTF8String);
  fflush(stdout);
  if (readyPath.length > 0) {
    NSString *tmp = [readyPath stringByAppendingString:@".tmp"];
    [status writeToFile:tmp atomically:NO encoding:NSUTF8StringEncoding error:nil];
    rename(tmp.UTF8String, readyPath.UTF8String);
  }
}

static BOOL mainDisplayLargeEnough(CGRect *outBounds) {
  CGRect bounds = CGDisplayBounds(CGMainDisplayID());
  if (outBounds) *outBounds = bounds;
  return bounds.size.width >= kMinWidth && bounds.size.height >= kMinHeight;
}

static BOOL waitForLargeMainDisplay(CGRect *outBounds) {
  for (int i = 0; i < 30; i++) {
    if (mainDisplayLargeEnough(outBounds)) return YES;
    usleep(100000);
  }
  return mainDisplayLargeEnough(outBounds);
}

static BOOL tryNativeDisplayMode(void) {
  CGDirectDisplayID mainID = CGMainDisplayID();
  NSDictionary *opts = @{ (__bridge NSString *)kCGDisplayShowDuplicateLowResolutionModes: @YES };
  CFArrayRef modes = CGDisplayCopyAllDisplayModes(mainID, (__bridge CFDictionaryRef)opts);
  if (!modes) return NO;

  CGDisplayModeRef best = NULL;
  double bestArea = 0;
  CFIndex count = CFArrayGetCount(modes);
  for (CFIndex i = 0; i < count; i++) {
    CGDisplayModeRef mode = (CGDisplayModeRef)CFArrayGetValueAtIndex(modes, i);
    if (!CGDisplayModeIsUsableForDesktopGUI(mode)) continue;
    size_t w = CGDisplayModeGetWidth(mode);
    size_t h = CGDisplayModeGetHeight(mode);
    if (w < (size_t)kMinWidth || h < (size_t)kMinHeight) continue;
    double area = (double)w * (double)h;
    if (!best || area < bestArea) {
      best = mode;
      bestArea = area;
    }
  }

  BOOL ok = NO;
  if (best) {
    fprintf(stdout, "[ci-display] Switching main display mode to %zux%zu\n",
            CGDisplayModeGetWidth(best), CGDisplayModeGetHeight(best));
    fflush(stdout);
    CGDisplayConfigRef cfg = NULL;
    if (CGBeginDisplayConfiguration(&cfg) == kCGErrorSuccess) {
      if (CGConfigureDisplayWithDisplayMode(cfg, mainID, best, NULL) == kCGErrorSuccess &&
          CGCompleteDisplayConfiguration(cfg, kCGConfigurePermanently) == kCGErrorSuccess) {
        ok = waitForLargeMainDisplay(NULL);
      } else {
        CGCancelDisplayConfiguration(cfg);
      }
    }
  }
  CFRelease(modes);
  return ok;
}

static void handleStopSignal(int signo) {
  (void)signo;
  CFRunLoopStop(CFRunLoopGetMain());
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSString *readyPath = nil;
    for (int i = 1; i + 1 < argc; i++) {
      if (strcmp(argv[i], "--ready-file") == 0) {
        readyPath = [NSString stringWithUTF8String:argv[i + 1]];
      }
    }

    CGRect bounds = CGRectZero;
    if (mainDisplayLargeEnough(&bounds)) {
      writeReady(readyPath, [NSString stringWithFormat:@"ready existing %.0fx%.0f",
                                                       bounds.size.width, bounds.size.height]);
      return 0;
    }

    fprintf(stdout, "[ci-display] Current main display is %.0fx%.0f (< %.0fx%.0f)\n",
            bounds.size.width, bounds.size.height, kMinWidth, kMinHeight);
    fflush(stdout);

    if (tryNativeDisplayMode() && mainDisplayLargeEnough(&bounds)) {
      writeReady(readyPath, [NSString stringWithFormat:@"ready native %.0fx%.0f",
                                                       bounds.size.width, bounds.size.height]);
      return 0;
    }

    Class descClass = NSClassFromString(@"CGVirtualDisplayDescriptor");
    Class modeClass = NSClassFromString(@"CGVirtualDisplayMode");
    Class settingsClass = NSClassFromString(@"CGVirtualDisplaySettings");
    Class displayClass = NSClassFromString(@"CGVirtualDisplay");
    if (!descClass || !modeClass || !settingsClass || !displayClass) {
      fprintf(stderr, "[ci-display] CGVirtualDisplay classes unavailable\n");
      writeReady(readyPath, [NSString stringWithFormat:@"fallback %.0fx%.0f",
                                                       bounds.size.width, bounds.size.height]);
      return 0;
    }

    LobsterVirtualDisplayDescriptor *desc = [[descClass alloc] init];
    desc.name = @"LobsterAI CI Display";
    desc.maxPixelsWide = kVirtualWidth;
    desc.maxPixelsHigh = kVirtualHeight;
    desc.sizeInMillimeters = CGSizeMake(423.0, 265.0);
    desc.vendorID = 0x1234;
    desc.productID = 0x5678;
    desc.serialNum = 1;
    desc.redPrimary = CGPointMake(0.64, 0.33);
    desc.greenPrimary = CGPointMake(0.30, 0.60);
    desc.bluePrimary = CGPointMake(0.15, 0.06);
    desc.whitePoint = CGPointMake(0.3127, 0.3290);
    desc.queue = dispatch_get_main_queue();

    LobsterVirtualDisplay *display = [[displayClass alloc] initWithDescriptor:desc];
    LobsterVirtualDisplayMode *mode = [[modeClass alloc] initWithWidth:kVirtualWidth
                                                                height:kVirtualHeight
                                                           refreshRate:60.0];
    LobsterVirtualDisplaySettings *settings = [[settingsClass alloc] init];
    settings.hiDPI = 0;
    settings.modes = @[ mode ];

    if (!display || ![display applySettings:settings]) {
      fprintf(stderr, "[ci-display] Failed to create or configure CGVirtualDisplay\n");
      writeReady(readyPath, [NSString stringWithFormat:@"fallback %.0fx%.0f",
                                                       bounds.size.width, bounds.size.height]);
      return 0;
    }

    CGDirectDisplayID virtualID = display.displayID;
    CGDirectDisplayID active[16];
    uint32_t activeCount = 0;
    for (int i = 0; i < 30; i++) {
      if (CGGetActiveDisplayList(16, active, &activeCount) == kCGErrorSuccess) {
        BOOL found = NO;
        for (uint32_t j = 0; j < activeCount; j++) {
          if (active[j] == virtualID) { found = YES; break; }
        }
        if (found) break;
      }
      usleep(100000);
    }

    CGDisplayConfigRef cfg = NULL;
    if (CGBeginDisplayConfiguration(&cfg) == kCGErrorSuccess) {
      CGConfigureDisplayOrigin(cfg, virtualID, 0, 0);
      int32_t offsetX = (int32_t)kVirtualWidth;
      for (uint32_t j = 0; j < activeCount; j++) {
        if (active[j] == virtualID) continue;
        CGConfigureDisplayOrigin(cfg, active[j], offsetX, 0);
        offsetX += (int32_t)CGDisplayBounds(active[j]).size.width;
      }
      if (CGCompleteDisplayConfiguration(cfg, kCGConfigureForSession) != kCGErrorSuccess) {
        CGCancelDisplayConfiguration(cfg);
      }
    }

    if (!waitForLargeMainDisplay(&bounds)) {
      fprintf(stderr, "[ci-display] Virtual display not available as the main display\n");
      return 1;
    }
    writeReady(readyPath, [NSString stringWithFormat:@"ready virtual %u %.0fx%.0f",
                                                     virtualID, bounds.size.width, bounds.size.height]);

    signal(SIGTERM, handleStopSignal);
    signal(SIGINT, handleStopSignal);
    CFRunLoopRun();
    fprintf(stdout, "[ci-display] Releasing virtual display %u\n", display.displayID);
    return 0;
  }
}
