# Standard Mac menus

Source: HIG "The menu bar", "Menus" and "Keyboards", compared with TextEdit, Preview, Notes and Xcode 27.3 on macOS 27.3. `|` marks a separator. Items in *italics* are conditional.

SwiftUI and the system add most of these. Check what is already there before you add anything, or items will appear twice. Items the system also adds, so do not add them or report them as errors: Quit and Keep Windows, Close All, AutoFill, Minimize All, Zoom All, Arrange in Front, Remove Window from Set.

## Order

**App menu:** About *App* | Settings… (⌘,), *other app-wide items* | Services | Hide *App* (⌘H), Hide Others (⌥⌘H), Show All | Quit *App* (⌘Q)

*Check for Updates…* goes right after About in apps distributed outside the App Store. This is a common convention, not a HIG rule.

**File:** New *Item* (⌘N), Open… (⌘O), Open Recent | Close (⌘W), Save (⌘S), Duplicate (⇧⌘S), Rename…, Move To…, Export As…, Revert To | Share | Page Setup… (⇧⌘P), Print… (⌘P)

Name what is created: "New Note", not "New". An app without files keeps only the items that make sense, or drops the menu. If you drop it, keep Close reachable with ⌘W.

**Edit:** Undo (⌘Z), Redo (⇧⌘Z) | Cut (⌘X), Copy (⌘C), Paste (⌘V), Paste and Match Style (⌥⇧⌘V), Delete, Select All (⌘A) | Find (⌘F, ⌘G, ⇧⌘G), Spelling and Grammar, Substitutions, Transformations, Speech | Start Dictation…, Emoji & Symbols

The last two are added by the system. Without this menu, copy and paste shortcuts do not work in text fields.

**Format** *(only for styled text)*: Font, Text

**View:** *Show/Hide Tab Bar*, *Show All Tabs* (⇧⌘ and the backslash key) | *Show/Hide Toolbar* (⌥⌘T), *Customize Toolbar…* | *Show/Hide Sidebar* (⌃⌘S) | *Zoom In, Zoom Out, Actual Size* | Enter/Exit Full Screen

Titles change with the state: "Hide Sidebar" while it is visible. The HIG lists ⌃⌘F for full screen, but the menu may show 🌐F; keep what the system sets. SwiftUI puts no separator between the sidebar item and full screen, which is fine.

**App-specific menus:** between View and Window, from general to specific. Mail has Mailbox, then Message.

**Window:** Minimize (⌘M), Zoom | *tab items* | *the app's panels* | Bring All to Front | open windows

macOS adds Fill, Center, Move & Resize and Full Screen Tile itself.

**Help:** *App* Help (⌘?) | *a few links, such as release notes or feedback*

## Wording

- Title-style capitalization, no articles, a verb for actions.
- End with `…` (one character, not three dots) when the command needs more input before it can finish. About has no `…`; Settings does.
- One-word titles for the top-level menus.
- One level of submenus. Dim unavailable items, and keep a menu or submenu openable even if everything in it is dimmed.
- An Option-key variant (Minimize becomes Minimize All) may only be an extra. The same result must be reachable without it.

## Shortcuts for your own commands

- Only for commands people use often. Command first, then Shift; Option sparingly; avoid Control, which the system uses.
- Never reuse a standard shortcut for something else, and do not take ⌘Space, ⌘Tab, ⌘\`, ⇧⌘3, ⇧⌘4 or ⇧⌘Q.
- ⌥⌘F jumps to the search field, ⌘I or ⌥⌘I shows information or an inspector, ⌘. cancels.

## Japanese titles used by Apple's apps

| English | Japanese |
|---|---|
| About *App* | *App*について |
| Settings… | 設定… |
| Show All | すべてを表示 |
| Quit *App* | *App*を終了 |
| Window | ウインドウ (not ウィンドウ) |
| Minimize | しまう |
| Bring All to Front | すべてを手前に移動 |
| Enter Full Screen | フルスクリーンにする |
| Help / *App* Help | ヘルプ / *App*ヘルプ |

The system translates its own items. Use this table for menus you write yourself and for checking the result. Older text says 環境設定; the current word is 設定.
