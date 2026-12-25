# Shortcuts your browser or OS may take

Check which modifier chords a browser or OS also uses, and what to do instead.

Part of [Keyboard shortcuts](keyboard-shortcuts.md).

## Chords and your browser

<span class="vb-version" title="Added in 1.3">1.3+</span>

Visiban claims a chord only while its page has focus. An extension or OS shortcut can take a chord before Visiban sees it.

Each chord below was checked against the shortcut lists the browser and OS vendors publish, on 2026-12-20, or on 2026-12-21 for the card, grid, undo and text editor rows. The Firefox support article was read on 2026-12-25. The chords were not tried by hand in each browser, so a vendor list that is silent about a chord does not prove nothing else uses it.

**How this was checked.** Sources: [Chrome](https://support.google.com/chrome/answer/157179) (one list for Windows and Linux), [Edge](https://support.microsoft.com/en-us/microsoft-edge/keyboard-shortcuts-in-microsoft-edge-50d3edab-30d9-c7e4-21ce-37fe2713cfad), [Safari](https://support.apple.com/guide/safari/keyboard-and-other-shortcuts-cpsh003/mac), [macOS](https://support.apple.com/en-us/102650), [Windows](https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec), [Firefox](https://support.mozilla.org/en-US/kb/keyboard-shortcuts-perform-firefox-tasks-quickly) and its [DevTools list](https://source.firefox.dev/docs/devtools-user/keyboard_shortcuts/), [GNOME](https://help.gnome.org/users/gnome-help/stable/keyboard-shortcuts-set.html.en) and the KDE Plasma [shortcut](https://docs.kde.org/stable_kf6/en/plasma-desktop/plasma-desktop/shortcuts.html) and [fundamentals](https://docs.kde.org/trunk_kf6/en/khelpcenter/fundamentals/kbd.html) pages. The Firefox support article refuses automated fetches, so it was read in a browser on 2026-12-25. The Firefox data below comes from its Windows, Linux and macOS lists, and from the DevTools list. Whether a chord still fires while focus is in a text field, and what password managers and other extensions bind, are not covered by vendor lists and were not checked.

The status words:

- **bound** means the vendor lists the chord for that platform.
- **not listed** means the vendor's list does not mention it.
- **not verified** means no readable vendor source settles it (one Windows setting, named in its row).

A **known limit** is a chord that a browser or OS may act on before Visiban sees it, so the right-hand column is the way to reach that action instead. Linux desktops (GNOME, KDE Plasma) list **no** default shortcut for any chord below, except where a row says otherwise.

| Chord | Also used by (per platform) | If it does not reach Visiban |
|---|---|---|
| <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd> | **Bound** by Chrome (Windows, Linux), Edge (Windows) and Firefox | Click the page first |
| <kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd> | **Bound** by Chrome and Safari on macOS | Use **Board settings** in the **Board actions ⋮** menu |
| <kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd> | No page conflict listed | Use the **Activity** button |
| <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> | **Bound** by Edge on Windows | Use the **View** menu |
| <kbd>⌘⇧E</kbd> / <kbd>Ctrl+Shift+E</kbd> | **Bound** by Edge (Windows, macOS) and Firefox | Use **Export board** in the **Board actions ⋮** menu |
| <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> | **Not listed** for page content; Firefox lists it for a focused link | Use the form's button, or click the result |
| <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>, <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (lane reorder handle) | **Known limit** (Safari page scroll) | Press <kbd>Space</kbd> to pick the lane up and use the arrow keys, or drag the handle |
| <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>, <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (card sheet: Previous / Next card) | Same result as the row above | Use the **Previous card** and **Next card** buttons in the sheet header |
| <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd>, <kbd>Alt+Shift+↑</kbd> / <kbd>Alt+Shift+↓</kbd> (lane reorder handle) | **Not listed** by Chrome, Edge, Safari, Firefox, GNOME or KDE | Press <kbd>Space</kbd> to pick the lane up and use the arrow keys |
| <kbd>⌥L</kbd> / <kbd>Alt+L</kbd> (add link), <kbd>⌥U</kbd> / <kbd>Alt+U</kbd> (upload), <kbd>⌥P</kbd> / <kbd>Alt+P</kbd> (pin), in the card sheet | No page conflict listed | Use **Add link**, **Upload** or **Pin** under **Links and files** |
| <kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd> (Children view and Matrix view grids); <kbd>⌘Home</kbd> / <kbd>⌘End</kbd> also works in Matrix view only | No page conflict listed | Use the arrow keys, <kbd>Home</kbd> and <kbd>End</kbd> |
| <kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd> (undo a move while its toast shows; undo in the text editors) | Undo, the same purpose. On macOS, Firefox **binds** <kbd>Control+Z</kbd> to vertical tabs | Use <kbd>⌘Z</kbd> on a Mac, or **Undo** in the toast. The editors have no undo button |
| <kbd>⌘⇧Z</kbd> / <kbd>Ctrl+Shift+Z</kbd>, <kbd>⌘Y</kbd> / <kbd>Ctrl+Y</kbd> (redo in the text editors) | Redo in Firefox, the same purpose (<kbd>⌘Y</kbd> not listed on macOS). Some **bound** to other actions (Chrome, Edge, Firefox DevTools) | Use the other redo chord |
| <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> (bold), <kbd>⌘I</kbd> / <kbd>Ctrl+I</kbd> (italic) | **Bound** by Firefox (Bookmarks sidebar, Page Info) | Use **B** or **I** in the description toolbar; in a comment, type Markdown |
| <kbd>⌘E</kbd> / <kbd>Ctrl+E</kbd> (inline code) | **Bound** by Chrome, Edge and Firefox (Windows) | Use the **Inline code** button in the description toolbar; in a comment, type backticks |
| <kbd>⌘⇧S</kbd> / <kbd>Ctrl+Shift+S</kbd> (strikethrough) | **Bound** by Firefox (screenshot); macOS lists it as Save As or Duplicate | Type <kbd>~~</kbd> around the text |
| <kbd>⌘⇧B</kbd> / <kbd>Ctrl+Shift+B</kbd> (blockquote) | **Bound** by Chrome, Edge and Firefox | Use the **Blockquote** button in the description toolbar; in a comment, start the line with <kbd>&gt;</kbd> |
| <kbd>⌘⌥C</kbd> / <kbd>Ctrl+Alt+C</kbd> (code block) | **Bound** by Firefox on macOS | Type three backticks and press <kbd>Space</kbd> |
| <kbd>⌘⌥0</kbd> / <kbd>Ctrl+Alt+0</kbd> (paragraph), <kbd>⌘⌥1–6</kbd> / <kbd>Ctrl+Alt+1–6</kbd> (heading levels 1–6) | **Not listed** by any list checked | Use the **Heading** button (level 2, press again for a paragraph) in the description toolbar, or type <kbd>#</kbd> characters and a space |
| <kbd>⌘⇧7</kbd> / <kbd>Ctrl+Shift+7</kbd> (numbered list), <kbd>⌘⇧8</kbd> / <kbd>Ctrl+Shift+8</kbd> (bullet list) | No page conflict listed | Use **Numbered list** or **Bullet list** in the description toolbar; in a comment, start the line with <kbd>1.</kbd> or <kbd>-</kbd> |

**Yes, but:**

- **<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>:**
    - Windows: **bound** by Chrome (search from anywhere on the page, also <kbd>Ctrl+E</kbd>), Edge (search in the address bar). Linux: **bound** by Chrome.
    - macOS: **not listed** by Chrome, Edge or Safari. GNOME and KDE: **not listed**.
    - Firefox: **bound** on Windows, Linux and macOS (focus the address bar for a web search, or the search bar).
- **<kbd>⌘,</kbd> / <kbd>Ctrl+,</kbd>:**
    - macOS: **bound** by Chrome and Safari (open Settings), the usual app-level convention. Edge on macOS: **not listed**. Firefox: **not listed**.
    - Windows and Linux: **not listed** by Chrome, Edge or Firefox. GNOME and KDE: **not listed**.
- **<kbd>⌘\\</kbd> / <kbd>Ctrl+\\</kbd>:**
    - **Not listed** by Chrome, Windows, macOS, GNOME or KDE. Edge uses it only inside a PDF, which is not a page conflict. Firefox: **not listed**.
    - Safari: **not listed** for <kbd>⌘\\</kbd>; Safari lists <kbd>⇧⌘\\</kbd> (tab overview), a different chord Visiban does not use.
- **<kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd>:**
    - Windows: **bound** by Edge (paste and search / paste and go). Chrome, Safari, macOS, Windows, GNOME and KDE: **not listed**.
    - Firefox: the DevTools list shows it only as a console action (clear output), which is not a page binding. The Firefox support article: **not listed**.
- **<kbd>⌘⇧E</kbd> / <kbd>Ctrl+Shift+E</kbd>:**
    - Edge: **bound** on Windows and macOS (search in the sidebar).
    - Firefox: **bound** on Windows and Linux (open the Network Monitor; the DevTools list says these shortcuts work in the main browser window).
    - Firefox on macOS: **bound** since Firefox 159 (open Add-ons; <kbd>⌘⇧A</kbd> before 159). The Network Monitor is <kbd>⌘⌥E</kbd> there.
    - Windows lists it only for File Explorer, which does not apply inside a page. Chrome, Safari, macOS, GNOME and KDE: **not listed**.
- **<kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd>:**
    - Chrome and Edge use <kbd>Ctrl+Enter</kbd> in the address bar only, and Safari uses <kbd>⌘Enter</kbd> in the Smart Search field only. **Not listed** for page content by Chrome, Edge, Safari, GNOME or KDE.
    - Firefox DevTools uses <kbd>Ctrl+Enter</kbd> (<kbd>⌘Enter</kbd> on macOS) only in its Page Inspector (stop editing HTML), which applies only while DevTools has focus.
    - Firefox: **bound** on all three platforms only on a focused link or bookmark (open in a new tab) and in the New Tab page search field.
    - Behavior in a text box was not tested.
- **<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> (lane reorder handle):**
    - Safari documents <kbd>⌥</kbd> with an arrow key as scrolling the page in larger steps, so on a Mac the page scrolls unless Visiban cancels it (the handle does).
    - Firefox DevTools uses <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> (<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> on macOS) only in its source editor (move lines up or down), which applies only while DevTools has focus.
    - Firefox's support article lists it on all three platforms only while the Search bar is focused, which does not apply inside a page.
    - Chrome and Edge: **not listed**. GNOME: **not listed**.
    - Windows lists <kbd>Alt+↑</kbd> only for File Explorer (up one level) and KDE only for its file manager (up one folder); neither applies inside a page.
    - macOS lists <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> (paragraph selection) but not plain <kbd>⌥↑</kbd> / <kbd>⌥↓</kbd>.
- **<kbd>⌥↑</kbd> / <kbd>⌥↓</kbd> (card sheet):** this includes the Safari page-scroll known limit. Visiban prevents the page scroll that <kbd>⌥</kbd> with an arrow key causes on macOS while the card sheet has focus and steps cards (not in a text field, menu or dialog).
- **<kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> (lane reorder handle):**
    - Firefox: **not listed**.
    - macOS lists <kbd>⌥⇧↑</kbd> / <kbd>⌥⇧↓</kbd> for paragraph selection in text, which does not apply on a focused handle.
    - Windows lists <kbd>Alt+Shift</kbd> with arrow keys only for moving Start tiles and taskbar icons, which does not apply inside a page.
    - Microsoft's list names <kbd>Ctrl+Shift</kbd> for switching keyboard layouts when more than one is installed, not <kbd>Alt+Shift</kbd>. Whether a Windows language setting can move that switch to <kbd>Alt+Shift</kbd>, which would take the chord, is **not verified**.
- **<kbd>⌥L</kbd>, <kbd>⌥U</kbd>, <kbd>⌥P</kbd> (card sheet):**
    - Windows lists <kbd>Alt+P</kbd> only for File Explorer (preview pane), which does not apply inside a page.
    - Chrome, Edge, Safari, macOS, GNOME, KDE and Firefox: **not listed**. Firefox lists only <kbd>Ctrl+Alt+P</kbd> (presentation mode in its PDF viewer), a different chord.
    - Visiban matches the physical key, so the character or accent that <kbd>Option</kbd> types on a Mac does not change the match (not tried in a browser).
- **<kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd>:**
    - Windows lists them for moving to the start or end of a document while editing text, which does not apply on a grid cell.
    - Chrome, Edge, Safari, macOS, GNOME, KDE and the Firefox DevTools list: **not listed**.
    - Firefox on Windows and Linux: **bound** (start or end of text while editing; moves the focus border while the tab bar has focus). Neither applies on a grid cell.
    - Firefox on macOS: <kbd>Ctrl+Home</kbd> / <kbd>Ctrl+End</kbd> are **not listed**; <kbd>⌘Home</kbd> / <kbd>⌘End</kbd> are listed only while the tab bar has focus.
    - On a Mac keyboard without these keys, macOS lists <kbd>Fn</kbd>+<kbd>←</kbd> as Home and <kbd>Fn</kbd>+<kbd>→</kbd> as End.
- **<kbd>⌘Z</kbd> / <kbd>Ctrl+Z</kbd>:**
    - macOS, Windows and KDE list it as Undo.
    - Firefox DevTools uses it in its source editor and Page Inspector, which applies only while DevTools has focus. Chrome, Edge, Safari and GNOME: **not listed**.
    - Firefox: **bound** as Undo on all three platforms.
    - Firefox on macOS also **binds** <kbd>Control+Z</kbd> (not <kbd>⌘</kbd>) to expand or collapse vertical tabs. The move toast accepts <kbd>Control+Z</kbd> too, so use <kbd>⌘Z</kbd> there.
- **<kbd>⌘⇧Z</kbd> / <kbd>⌘Y</kbd> (redo):**
    - Firefox: <kbd>Ctrl+Shift+Z</kbd> / <kbd>⌘⇧Z</kbd> is **bound** as Redo on all three platforms. <kbd>Ctrl+Y</kbd> is **bound** as Redo on Windows and Linux; <kbd>⌘Y</kbd> on macOS is **not listed**.
    - The Firefox DevTools list also opens the Debugger with <kbd>Ctrl+Shift+Z</kbd> on Windows and Linux, from the main browser window.
    - <kbd>⌘Y</kbd> on macOS is **bound** by Chrome and Edge (History).
    - macOS lists <kbd>⇧⌘Z</kbd> as Redo and <kbd>⌘Y</kbd> only for Quick Look in Finder. Windows lists <kbd>Ctrl+Y</kbd> as Redo, and KDE lists <kbd>Ctrl+Shift+Z</kbd> as Redo.
    - Firefox DevTools also uses both redo chords in its source editor and Page Inspector, which applies only while DevTools has focus.
    - Chrome and Edge (apart from <kbd>⌘Y</kbd>), Safari and GNOME: **not listed**.
- **<kbd>⌘B</kbd> / <kbd>⌘I</kbd>:**
    - macOS and Windows list them as bold and italic in text (in Finder, <kbd>⌘I</kbd> is Get Info).
    - Firefox DevTools uses <kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> only in its Debugger, which applies only while DevTools has focus. Chrome, Edge, Safari, GNOME and KDE: **not listed**.
    - Firefox: **bound** on all three platforms (<kbd>⌘B</kbd> / <kbd>Ctrl+B</kbd> Bookmarks sidebar, <kbd>⌘I</kbd> / <kbd>Ctrl+I</kbd> Page Info).
- **<kbd>⌘E</kbd> / <kbd>Ctrl+E</kbd>:**
    - Windows and Linux: **bound** by Chrome (search from anywhere on the page) and, on Windows, Edge (search in the address bar).
    - macOS: **bound** by Chrome while its Find Bar is open (search for the selected text); Edge and Safari: **not listed**.
    - macOS and Windows list it only in Finder and File Explorer. GNOME and KDE: **not listed**.
    - Firefox DevTools uses <kbd>Ctrl+E</kbd> only in its console, which applies only while DevTools has focus.
    - Firefox: **bound** on Windows (focus the address or search bar); **not listed** on Linux or macOS.
- **<kbd>⌘⇧S</kbd> / <kbd>Ctrl+Shift+S</kbd>:** macOS lists <kbd>⇧⌘S</kbd> in its text-editing shortcuts and says those vary by app. Chrome, Edge, Safari, Windows, GNOME and KDE: **not listed**. Firefox: **bound** on all three platforms (take a screenshot).
- **<kbd>⌘⇧B</kbd> / <kbd>Ctrl+Shift+B</kbd>:**
    - **Bound** by Chrome (show or hide the bookmarks bar) on Windows, Linux and macOS, and by Edge (favorites bar) on Windows and macOS.
    - Firefox DevTools uses it only in its Debugger, which applies only while DevTools has focus. Safari, macOS, Windows, GNOME and KDE: **not listed**.
    - Firefox: **bound** on all three platforms (show or hide the Bookmarks toolbar).
- **<kbd>⌘⌥C</kbd> / <kbd>Ctrl+Alt+C</kbd>:**
    - Firefox: **bound** on macOS (open the Inspector, from the main browser window); **not listed** on Windows or Linux.
    - macOS lists <kbd>⌥⌘C</kbd> as Copy Style in text. Chrome, Edge, Safari, Windows, GNOME and KDE: **not listed**.
- **<kbd>⌘⌥0</kbd> to <kbd>⌘⌥6</kbd>:** Chrome, Edge, Safari, macOS, Windows, GNOME, KDE and Firefox: **not listed**.
- **<kbd>⌘⇧7</kbd> / <kbd>⌘⇧8</kbd>:** Windows lists <kbd>Ctrl+Shift</kbd> with a number only for File Explorer (view style), which does not apply inside a page. Chrome, Edge, Safari, macOS, GNOME, KDE and Firefox: **not listed**.

Capture was not tested in a real browser. A vendor list says that a chord is bound, not whether the browser or OS acts on it before the page does, so every **bound** cell above is a possible **known limit**, with the right-hand column as the fallback.

The one known limit the vendor text itself describes is the Safari <kbd>⌥</kbd>-arrow page scroll, which the lane handle and the card sheet cancel. Firefox's lists bind several chords above to their own actions. The lists do not say whether Firefox or the page acts first, so those are possible known limits too.

The text editor rows cover the formatting, undo and redo chords of the description and comment editors. The editors' standard text-editing keys, such as select all, cursor movement and deletion, are not listed here. <kbd>⌘Enter</kbd> / <kbd>Ctrl+Enter</kbd> has its own row above.

<kbd>Shift+F10</kbd> is the usual context-menu key, which is what it does here on a focused card; Edge on Windows lists it for the same purpose, and Chrome does not list it.

The 1.3 shortcuts that use <kbd>Alt</kbd> (<kbd>Option</kbd>) are these:

- The lane reorder chords, which act only while focus is on a lane's reorder handle.
- <kbd>Alt+L</kbd> (add link), <kbd>Alt+U</kbd> (upload) and <kbd>Alt+P</kbd> (pin the focused link or file) in the card sheet, which act only while no text field has focus.
- Previous / Next card, which acts only inside the open card sheet and never from a text field, a menu or a dialog opened from the sheet.

<kbd>Alt+Home</kbd> / <kbd>Alt+End</kbd> are not used: <kbd>Alt+Home</kbd> opens the browser's home page in Chrome (Windows and Linux) and Edge (Windows).
