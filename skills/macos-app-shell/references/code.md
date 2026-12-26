# Code for the shell

API names and versions were checked against the macOS 27.3 SDK. The SwiftUI and widget samples were built into a small test app with Xcode 27.3, and the AppKit names were type-checked. Replace `Example` with the app's name, and the lowercase `example` in URLs. Guard anything newer than the app's deployment target with `if #available`.

## SwiftUI

### App

```swift
import SwiftUI

@main
struct ExampleApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var library = Library.shared

    var body: some Scene {
        WindowGroup {
            ContentView(library: library)
                .frame(minWidth: 480, minHeight: 320)
        }
        .defaultSize(width: 900, height: 600)
        .commands {
            SidebarCommands()          // only with a sidebar
            ToolbarCommands()          // only with a toolbar
            // InspectorCommands()     // only with .inspector
            // TextFormattingCommands() // only with styled text
            ItemCommands()
            CommandGroup(replacing: .help) {
                Link("Example Help", destination: URL(string: "https://example.com/help")!)
                    .keyboardShortcut("?", modifiers: .command)
            }
        }

        Settings { SettingsView() }
    }
}
```

`WindowGroup` already supplies the App, File, Edit, View and Window menus, New Window and full screen. `Settings` supplies the menu item and ⌘,. For a single-window app use `Window("Title", id: "main")` instead; the app then quits when that window closes.

Use `CommandGroup(replacing: .newItem)` for "New Note", `CommandGroup(after: .sidebar)` for more View items, and an empty `CommandGroup(replacing:)` to remove a group that does not apply.

`Library` in these samples stands for the app's own model. Menus, the Dock menu and the menu bar extra live outside the window, so they need a model they can reach:

```swift
@MainActor @Observable
final class Library {
    static let shared = Library()
    var items: [Item] = []
    func add() { items.append(Item(name: "New Item")) }
}
```

### Commands that act on the front window

Publish the window's model, and the item dims by itself when no window offers it. Publish an observable object, not a closure: a closure in `@Entry` compiles with a warning and can cause needless updates.

```swift
extension FocusedValues {
    @Entry var library: Library?
}

struct ItemCommands: Commands {
    @FocusedValue(\.library) private var library

    var body: some Commands {
        CommandMenu("Item") {
            Button("Add Item") { library?.add() }
                .keyboardShortcut("i", modifiers: [.command, .shift])
                .disabled(library == nil)
        }
    }
}

// In the window's content:
// .focusedSceneValue(\.library, library)
```

### Sidebar and toolbar

```swift
NavigationSplitView {
    List(library.items, selection: $selection) { Text($0.name) }
        .navigationSplitViewColumnWidth(min: 180, ideal: 220)
} detail: {
    DetailView(item: selected)
}
.navigationTitle(selected?.name ?? String(localized: "All Items"))   // the content, not the app
.toolbar(id: "main") {
    ToolbarItem(id: "add", placement: .primaryAction) {
        Button("Add Item", systemImage: "plus") { library.add() }
            .help("Add an item to the list")
    }
}
```

The `id` values make the toolbar customizable. Without them, Customize Toolbar… stays dimmed. `ToolbarSpacer(.fixed)` separates groups (macOS 26). `.visibilityPriority(_:)` keeps an item out of the overflow menu (macOS 26.1).

### Settings

```swift
struct SettingsView: View {
    var body: some View {
        TabView {
            Tab("General", systemImage: "gearshape") { GeneralSettings() }
            Tab("Advanced", systemImage: "gearshape.2") { AdvancedSettings() }
        }
        .scenePadding()
        .frame(width: 460)
    }
}

struct GeneralSettings: View {
    @AppStorage("showCount") private var showCount = true

    var body: some View {
        Form { Toggle("Show item count", isOn: $showCount) }
            .formStyle(.grouped)
            .fixedSize(horizontal: false, vertical: true)   // without this a short pane is mostly empty
    }
}
```

`Tab` needs macOS 15; use `.tabItem` before that. To open Settings from inside the app, use `SettingsLink` or the `openSettings` action (macOS 14).

### Menu icons

```swift
Button { open(folder) } label: { Label(folder.name, systemImage: "folder") }
    .labelStyle(.titleAndIcon)   // macOS 27 hides the icon without this
```

### Menu bar extra (macOS 13)

```swift
@AppStorage("showMenuBarExtra") private var showMenuBarExtra = true

MenuBarExtra("Example", systemImage: "checklist", isInserted: $showMenuBarExtra) {
    Button("Add Item") { library.add() }
    Divider()
    Button("Quit Example") { NSApp.terminate(nil) }
}
```

Bind a Settings toggle to the same key. An app that lives only in the menu bar also sets `LSUIElement` to `YES`, which removes its Dock icon and its menus.

### Glass on a custom floating control (macOS 26)

```swift
GlassEffectContainer {
    HStack {
        Button("Zoom Out", systemImage: "minus") { }
        Button("Zoom In", systemImage: "plus") { }
    }
    .buttonStyle(.glass)
    .labelStyle(.iconOnly)
}
```

## About window

The standard window reads the bundle: icon, `CFBundleName`, `CFBundleShortVersionString (CFBundleVersion)` and `NSHumanReadableCopyright`. No code is needed. For credits or licenses, add `Credits.rtf` (or `.rtfd`, `.html`) to the app's resources and the window shows it.

Write your own About window only if it needs more than that. Use `CommandGroup(replacing: .appInfo)` with a `Window` scene, and keep the icon, name, version and copyright on it.

## App delegate (both life cycles)

```swift
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    // Only for a small single-window utility:
    // func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // Optional Dock menu. The system adds the window list, Hide and Quit.
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(withTitle: String(localized: "New Item"), action: #selector(newItem(_:)), keyEquivalent: "").target = self
        return menu
    }

    @objc private func newItem(_ sender: Any?) { Library.shared.add() }
}
```

## AppKit

Keep the main menu that Xcode's template puts in `Main.storyboard` and delete only what does not apply. If the menu is built in code, these actions make the system do the work. Leave the target `nil` unless noted.

| Item | Action | Note |
|---|---|---|
| About | `orderFrontStandardAboutPanel:` | |
| Hide / Hide Others / Show All | `hide:` / `hideOtherApplications:` / `unhideAllApplications:` | |
| Quit | `terminate:` | |
| Close / Minimize / Zoom | `performClose:` / `performMiniaturize:` / `performZoom:` | |
| Bring All to Front | `arrangeInFront:` | |
| Full screen / Sidebar / Toolbar | `toggleFullScreen:` / `toggleSidebar:` / `toggleToolbarShown:` | titles switch by themselves |
| Undo, Cut, Copy, Paste, Select All | `undo:`, `cut:`, `copy:`, `paste:`, `selectAll:` | standard actions also get the system's icons. Write undo and redo as `Selector(("undo:"))` and `Selector(("redo:"))`; `#selector` does not find them |
| Help | `showHelp:` | needs a Help Book |
| Settings | your own method | open one shared window controller |

Assign the submenus so the system can fill them: `NSApp.servicesMenu`, `NSApp.windowsMenu`, `NSApp.helpMenu`.

- Settings window: `NSTabViewController` with `tabStyle = .toolbar`, in a window whose `styleMask` has no `.miniaturizable` or `.resizable`. Save the selected tab.
- Main window: set `setFrameAutosaveName(_:)`, `minSize` and `isRestorable`.
- Reopening: return `true` from `applicationShouldHandleReopen(_:hasVisibleWindows:)` and show the main window when there is none.
- Menu icons: `item.preferredImageVisibility = .visible` (macOS 27).
- Glass: `NSButton.bezelStyle = .glass`, or `NSGlassEffectView` inside `NSGlassEffectContainerView` (macOS 26).

## Icon Composer file

`AppIcon.icon` is a folder with `icon.json` and an `Assets` folder of SVG or PNG layers. Normally the user makes it in Icon Composer (Xcode > Open Developer Tool). This is Xcode's own starting file, which gives a valid, plain icon:

```json
{
  "fill" : { "automatic-gradient" : "extended-srgb:0.00000,0.53333,1.00000,1.00000" },
  "groups" : [ ],
  "supported-platforms" : { "squares" : [ "macOS" ] }
}
```

To put a placeholder symbol on it, save a 1024 × 1024 SVG with only filled shapes as `Assets/symbol.svg` and use this for `groups`:

```json
[ { "layers" : [ { "image-name" : "symbol.svg", "name" : "symbol" } ] } ]
```

The JSON format is not documented. Open the file in Icon Composer afterwards to confirm that it loads.

## Widget and control

Add a Widget Extension target (File > New > Target; tick Include Control). Share data with the app through an App Group. One bundle holds both:

```swift
import AppIntents
import SwiftUI
import WidgetKit

@main
struct ExampleWidgets: WidgetBundle {
    var body: some Widget {
        CountWidget()
        if #available(macOS 26.0, *) { TimerControl() }
    }
}

struct CountWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "CountWidget", provider: Provider()) { entry in
            Text("\(entry.count) items")
                .containerBackground(.background, for: .widget)
                .widgetURL(URL(string: "example://items"))
        }
        .configurationDisplayName("Item Count")
        .description("Shows how many items you have.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct Entry: TimelineEntry { let date: Date; let count: Int }

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: .now, count: 3) }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(placeholder(in: context))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry(date: .now, count: 3)], policy: .never))
    }
}

@available(macOS 26.0, *)
struct TimerControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "TimerControl") {
            ControlWidgetButton(action: StartTimerIntent()) {
                Label("Start Timer", systemImage: "timer")
            }
        }
        .displayName("Start Timer")
        .description("Starts the timer without opening the app.")
    }
}

struct StartTimerIntent: AppIntent {
    static let title: LocalizedStringResource = "Start Timer"
    func perform() async throws -> some IntentResult { .result() }
}
```

Register the URL scheme (`CFBundleURLTypes`) and handle it with `.onOpenURL`. When the app's data changes, call `WidgetCenter.shared.reloadAllTimelines()` and `ControlCenter.shared.reloadAllControls()` (macOS 26).
