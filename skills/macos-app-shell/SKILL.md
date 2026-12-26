---
name: macos-app-shell
description: |
  Give a native macOS app the standard parts every proper Mac app has, following Apple's current guidelines: menu bar, About window, Settings window, app icon, window and toolbar behavior, Liquid Glass, Info.plist metadata, and, where they fit, widgets, Control Center controls, a menu bar extra and a Dock menu. Leaves the app's features and its own design alone.
  Use when: building a new SwiftUI or AppKit Mac app, or when a Mac app works but feels unfinished, for example the About window is empty, menus are missing or the icon is a placeholder.
  Not for: iOS, iPadOS, watchOS, tvOS or visionOS, or web-based shells such as Electron and Tauri.
  Keywords: macOS app, native Mac app, HIG, menu bar, About window, Settings, app icon, Liquid Glass, WidgetKit, Control Center, macOSアプリ, メニューバー, このアプリについて, 設定画面, アイコン, ウィジェット, コントロールセンター.
metadata:
  argument-hint: "[path to the app project]"
---

# macOS App Shell

Put a standard Mac app shell around an app. The shell is everything a user expects from any Mac app, whatever the app does. Do not change what the app does, its data, or the design of its content area.

- [references/menus.md](references/menus.md): order of every standard menu, shortcuts, Japanese titles. Read it before you touch menus.
- [references/code.md](references/code.md): SwiftUI and AppKit code for each part, with the macOS version each API needs. Read it before you write code.

## 1. Check that this guide is current

This guide was checked in December 2026 against Xcode 27.3, the macOS 27.3 SDK and Apple's Human Interface Guidelines (HIG). Apple changes the rules every year, so compare before you rely on it:

- Run `xcodebuild -version` and `xcrun --sdk macosx --show-sdk-version`.
- HIG and developer documentation pages are readable as Markdown: add `.md` to the URL, for example `https://developer.apple.com/design/human-interface-guidelines/the-menu-bar.md`. Most HIG pages end with a change log.
- If the SDK is newer than 27.3, or a change log has an entry after December 2026, follow the page and tell the user what differs. The pages that matter most: `designing-for-macos`, `the-menu-bar`, `menus`, `app-icons`, `settings`, `windows`, `toolbars`, `materials`, `widgets`, `controls`.
- To see whether an API exists on macOS, search the SDK itself: `grep -B6 'struct MenuBarExtra' "$(xcrun --sdk macosx --show-sdk-path)"/System/Library/Frameworks/SwiftUI.framework/Modules/SwiftUI.swiftmodule/arm64e-apple-macos.swiftinterface`.

## 2. Inspect the app

Find out: SwiftUI or AppKit life cycle, deployment target, whether it handles documents, whether it has a sidebar, toolbar, text editing or more than one window, its languages, and how it is distributed. Then build it, run it, and go through the table in step 3 to list what is missing.

An app started with `swift run` has no bundle, so it has no icon, About details or widgets. Package it as an `.app` first, preferably with an Xcode project.

## 3. Add what every app needs

| Part | It is right when |
|---|---|
| **App menu** | About, Settings…, Services, Hide, Hide Others, Show All, Quit, in that order. About is alone in its group. The app name is short: `CFBundleName` holds up to 15 characters. |
| **About window** | Shows the icon, name, version with build number, and copyright. Use the system's standard window; it reads all of this from the app bundle. |
| **Settings window** | Opens with Command-Comma from the app menu, not from a toolbar button. Panes switch in a toolbar, the title is the current pane's name, minimize and zoom are dimmed, and it reopens on the last pane. Skip the window and its menu item if there is nothing to set. Do not invent settings, and do not repeat system-wide ones such as appearance. |
| **Menu bar** | File, Edit, Format, View, the app's own menus, Window, Help, in that order. Drop File and Format if they do not apply. Keep View and Window even in a one-window app. |
| **Commands** | Every command in the app, including each toolbar button, is also in the menu bar. Unavailable items are dimmed, not hidden. Standard shortcuts keep their standard meaning. |
| **Help menu** | "*App* Help" opens real help: a Help Book or a web page. SwiftUI adds this item by default, and without help content it only says that help isn't available. |
| **App icon** | One layered Icon Composer file (`.icon`), with default, dark, clear and tinted appearances checked. See below. |
| **Windows** | Standard title bar and controls. Resizable down to a sensible minimum, full screen works, and size, position and state come back after a relaunch. The title names the content, not the app. |
| **Reopening** | Clicking the Dock icon with no window open brings a window back. Closing the last window does not quit the app, except for a small single-window utility. |
| **Toolbar and sidebar** | Use the system ones (`NavigationSplitView`, `.toolbar`, or `NSToolbar` and `NSSplitViewController`). At most about three groups of toolbar items, one prominent action at the trailing edge, and a menu command to show or hide each bar. |
| **Appearance** | Correct in light and dark. Semantic colors only outside the content area. An `AccentColor` asset for the brand color, which gives way to the accent color the user picked in System Settings. |
| **Accessibility** | Every icon-only button has a label and a tooltip. Everything can be reached with the keyboard. |
| **Metadata** | See the list below. |

### Liquid Glass

Standard bars, sidebars, sheets, menus and controls get Liquid Glass by themselves when the app is built with the current SDK. Most of the work is removing things:

- Remove custom backgrounds, blurs and borders from toolbars, sidebars, sheets and popovers.
- Never put glass in the content layer, such as list rows, cards and page backgrounds. Glass is only for controls and navigation that float above content.
- For a custom floating control, use the glass button styles first and `glassEffect` only if they do not fit. Group nearby glass views in one container.
- `UIDesignRequiresCompatibility` is not a way out. The system ignores it in apps built for macOS 27 or later.

### Menu item icons

macOS 26 showed icons on most menu items. **macOS 27 hides them by default** and adds its own for common items such as Settings, Share and Print. Leave the default alone. Force an icon only where it stands for an object, such as a folder or device, and then for the whole group or none of it.

### App icon

- Design at 1024 × 1024 px as separate flat layers with a full-bleed square background. Do not draw the rounded corners, shadows, highlights or blur: the system adds them.
- Keep the main shape centered and simple. No photos, screenshots, Apple hardware, or words.
- Add `AppIcon.icon` to the target and set `ASSETCATALOG_COMPILER_APPICON_NAME` to `AppIcon`. Xcode makes the images for older macOS versions from it. It replaces an existing `AppIcon` asset catalog, so ask before replacing a finished icon.
- Artwork is the user's decision. If there is none, make a simple placeholder and say clearly that it is one.

### Metadata

Set these in build settings or `Info.plist`:

- `CFBundleName` (the About window uses it), `CFBundleDisplayName` (Finder uses it), `CFBundleShortVersionString` (such as `1.2.0`), and `CFBundleVersion`, which must increase with every Mac build
- `NSHumanReadableCopyright`, such as `Copyright © 2026 Example Inc. All rights reserved.`
- `LSApplicationCategoryType`
- `CFBundleDocumentTypes` if the app opens files, and a usage description for every protected resource it uses
- App Sandbox: required for the Mac App Store, and Xcode's default for new apps. Turning it on in an existing app can break file and network access, so ask first and test the features afterwards.
- Hardened Runtime and notarization for distribution outside the App Store
- Every language the app supports, inside the built app. The system shows its standard menu items only in languages it finds there. Adding `ja` to the project's languages is not enough: with nothing translated, no `ja.lproj` is built and every menu stays English. Add a `Localizable.xcstrings` with Japanese text, which also translates your own SwiftUI menus, or at least list `en` and `ja` in `CFBundleLocalizations`. Text passed to AppKit or through a variable, such as Dock menu items and computed window titles, is translated only if written as `String(localized: "…")`.

## 4. Offer what fits this app

Do not add these by default. Suggest the ones with a clear use in this app, give the use in one sentence, and build those the user agrees to.

| Part | Fits when | Rules |
|---|---|---|
| **Widget** (desktop and Notification Center) | The app has information worth a glance | Sizes on the Mac: small, medium, large, extra large. Must be readable in full color and in the faded desktop style. Clicking opens the matching place in the app. |
| **Control** (Control Center) | There is an action or on/off state worth using without opening the app | A button or toggle with a symbol that is clear without its title. Needs macOS 26 or later. |
| **Menu bar extra** | The app is useful while another app is in front | Open a menu, not a popover, unless the function is too complex for one. Let the user turn it off. Never make it the only way to reach a function, unless the app lives only in the menu bar. |
| **Dock menu** | There are one or two actions useful from outside the app | Repeat commands that also exist in the menu bar. |
| **App Shortcuts** | Actions make sense in Spotlight, Siri or Shortcuts | Share the App Intents with controls and widgets. |
| **Share, Services, Quick Look, AppleScript** | The app's content is used by other apps | One at a time, on request. |

Do not build a Live Activity for a Mac-only app. The Mac menu bar only mirrors those of a paired iPhone.

## 5. Check the running app

Build, launch and look. A successful build does not show that a menu or window is right.

1. Read every menu against [references/menus.md](references/menus.md), and again in each other language: `open -n App.app --args -AppleLanguages '(ja)'`. Open the menus themselves. Read through the accessibility API, the Show/Hide Sidebar and Show/Hide Toolbar titles can be out of date. Try Command-Comma, Command-W, Command-M, Command-H, Command-Q and full screen.
2. Open the About window and each Settings pane.
3. Close the last window and click the Dock icon. Quit and relaunch, and check that the window comes back.
4. Look at the app in light and dark, at its smallest window size, in full screen, with Reduce Transparency and Increase Contrast on, and with an accent color other than Multicolor. These are the user's own system settings: ask before you change them, and put them back.
5. Run the app's existing tests and use its main feature, to confirm that the features still work.

When unsure what is normal, open an Apple app that does the same job and compare: TextEdit or Preview for documents, Notes or Reminders for a library with a sidebar, Calculator for a small utility.

## 6. Report

In the user's language, list what was added, what was left out and why, and what only the user can supply: icon artwork, copyright holder, help page, App Store category, signing team. Say which checks in step 5 you did not run.
