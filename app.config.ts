import type { ConfigContext, ExpoConfig } from "expo/config";
import { withMainActivity, withXcodeProject } from "expo/config-plugins";

export default (context: ConfigContext): ExpoConfig =>
  withBackAfterPresses(withArm64Only(app(context)));

const app = ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "SpaceTerm",
  slug: "SpaceTerm",
  version: "0.0.0",
  platforms: ["ios", "android"],
  orientation: "portrait",
  icon: "./assets/brand/ios/appearances/Default.png",
  // `spaceterm` opens the Invitation Links that Invite Device and `spaceterm pair` make.
  scheme: ["spacetermmobile", "spaceterm"],
  userInterfaceStyle: "automatic",
  ios: {
    bundleIdentifier: "com.peblon.spaceterm.mobile",
    icon: "./assets/brand/apple/SpaceTerm.icon",
    infoPlist: {
      NSLocalNetworkUsageDescription: "SpaceTerm connects to your Machines on the local network.",
      // Lets scrolling and the terminal's animations run at up to 120 Hz on ProMotion iPhones.
      CADisableMinimumFrameDurationOnPhone: true,
    },
  },
  android: {
    package: "com.peblon.spaceterm.mobile",
    adaptiveIcon: {
      foregroundImage: "./assets/brand/android/adaptive/foreground.png",
      backgroundImage: "./assets/brand/android/adaptive/background.png",
      monochromeImage: "./assets/brand/android/adaptive/monochrome.png",
    },
    predictiveBackGestureEnabled: false,
    // Android 17 grants local network access to apps that target SDK 36 and don't declare
    // ACCESS_LOCAL_NETWORK. Declaring it makes it a runtime permission the person can deny.
    // Declare it once the target SDK is 37, where Android 17 requires it.
  },
  plugins: [
    "expo-router",
    // Every string is English, so the layout stays left to right in a right-to-left language,
    // as iOS keeps it for an app without that language. Turn it back on with a translation.
    ["expo-localization", { supportsRTL: false }],
    [
      "expo-camera",
      {
        cameraPermission: "SpaceTerm uses the camera to scan the pairing QR code.",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-font",
      {
        // The font SpaceTerm Desktop draws its terminal in, for the terminal and its snapshots.
        // Android keeps the system's monospaced font.
        ios: {
          fonts: ["Regular", "Bold", "Italic", "BoldItalic"].map(
            (face) => `./assets/fonts/jetbrains-mono/JetBrainsMonoNerdFont-${face}.ttf`,
          ),
        },
      },
    ],
    [
      "expo-build-properties",
      {
        ios: { deploymentTarget: "26.0" },
        // SpaceTerm supports arm64 only, on both platforms: libspaceterm ships no other ABI.
        android: { buildArchs: ["arm64-v8a"] },
      },
    ],
    [
      "expo-splash-screen",
      {
        image: "./assets/brand/splash/light.png",
        imageWidth: 200,
        backgroundColor: "#FBFCFF",
        dark: {
          image: "./assets/brand/splash/dark.png",
          backgroundColor: "#06070F",
        },
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
});

/** Builds the iOS app for arm64 only. Xcode otherwise adds x86_64 to Release simulator builds. */
const withArm64Only = (config: ExpoConfig) =>
  withXcodeProject(config, (config) => {
    config.modResults.updateBuildProperty("ARCHS", "arm64");
    return config;
  });

const HELD_BACK = `
  private var answersBack = false

  /**
   * JS hears of Back when it is pressed, and of a press on a view with the frame after it: Back
   * that follows a press by less than a frame was heard first. Back waits here for the next
   * frame, after that frame tells the presses from before it.
   */
  override fun onBackPressed() {
    if (answersBack) return super.onBackPressed()
    android.view.Choreographer.getInstance().postFrameCallback {
      if (isDestroyed) return@postFrameCallback
      // Back that React Native passes on comes round to this method again.
      answersBack = true
      try {
        super.onBackPressed()
      } finally {
        answersBack = false
      }
    }
  }
`;

/**
 * Tells JS of Android's Back in the order it came among presses: see the method this adds to the
 * activity. The Workspaces button and Back within a frame of each other otherwise opened the
 * sheet over Home, which Back had gone to first.
 */
const withBackAfterPresses = (config: ExpoConfig) =>
  withMainActivity(config, (config) => {
    const source = config.modResults.contents;
    if (source.includes("answersBack")) return config;
    const opening = /^class MainActivity\b.*\{$/m.exec(source);
    if (config.modResults.language !== "kt" || !opening || source.includes("fun onBackPressed")) {
      throw new Error("MainActivity is not the one withBackAfterPresses adds onBackPressed to");
    }
    const at = opening.index + opening[0].length;
    config.modResults.contents =
      source.slice(0, at) + "\n" + HELD_BACK.trimEnd() + "\n" + source.slice(at);
    return config;
  });
