# iPhone Duo layout

Build with Xcode that includes the iOS 27.1 SDK or later. The app's deployment target is iOS 15.0. The hinge observer is available at runtime on iOS 27.1 and later.

## Adaptive layout

- Hinge-capable phone scenes reflow shared views based on posture, safe area and text size. Ordinary iPhones retain their portrait orientation policy.
- Shared editors use adaptive columns when space permits and stack in narrower viewports. Short windows keep the focused field and keyboard interactions accessible.
- iPad supports all orientations and resizable windows. Application backgrounds fill the display while interactive controls respect safe areas.

The app declares the phone-qualified `UIRequiresFullScreen` and sets the phone-qualified `UIRequiresFullScreenIgnoredStartingWithVersion` to iOS 27.1. This changes legacy full-screen compatibility behavior on supported iPhones. For background, see [Apple's full-screen compatibility guidance](https://developer.apple.com/documentation/technotes/tn3192-migrating-your-app-from-the-deprecated-uirequiresfullscreen-key).

## Testing layout changes

Run the `LobsterAITests` scheme and exercise open, folded, landscape and keyboard transitions in an iPhone Duo simulator. Check ordinary iPhone and iPad layouts as well, including large text sizes.
