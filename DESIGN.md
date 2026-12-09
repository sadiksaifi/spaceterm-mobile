# Design

The direction behind every screen. What a screen shows and how it behaves lives in the mockups: https://claude.ai/artifact/DxZcSmC5WMuXB6vzbpCNMm

## Principles

- **System first.** iOS follows [Apple's HIG](https://developer.apple.com/design/human-interface-guidelines/) for iOS 26 and later. Android follows [Material 3 Expressive](https://m3.material.io/). Each platform looks and behaves as if its maker (Apple or Google) built it. A deviation is taste, and [Taste](#taste) lists each one with its reason.
- **The desktop owns the features and the terms.** A feature on the phone is a feature of SpaceTerm Desktop, and its [CONTEXT.md](https://github.com/sadiksaifi/SpaceTerm/blob/main/CONTEXT.md) defines the terms. Its layouts, states and sentences are not a reference: each platform shows a feature its own way.
- **Same features and words on both platforms.** Every feature and state on one exists on the other, in the same words. Our text names no platform or device type: "this device", not "this iPhone". Capitalization and the system's own text follow the platform.
- **Minimal.** The phone keeps what a person does away from the desk. A desktop feature stays off the phone until the owner asks for it.
- **Frequent first.** What a person does most takes the fewest taps and sits under the thumb. Tabs are used more than Panes. Adding a Machine is rare.
- **Real data only.** A screen shows what the Machine or another real source reports. It has no status or count that a source does not supply.
- **Ask before a loss.** An action that ends a running command or a Terminal Session asks first. Closing an idle Tab or Pane does not ask.
- **A row swipes from its trailing side only.**

## Colors and icons

- Colors are system colors: semantic colors on iOS, Material color roles on Android. Light, dark and contrast settings follow the system.
- Icons are system icons: SF Symbols on iOS, Material Symbols on Android.
- A color or icon of our own is an exception, listed here with its reason. So far: the colors inside a terminal, which belong to the Terminal Theme.
- Destructive actions look the way the system marks them. Nothing else takes that look.

## Taste

- **The pill bar.** The floating bar at the bottom of a Workspace is ours. It keeps switching Tabs under the thumb. It and the header stay while the content between them changes, so only the title changes with it.
- **A Pane screen's terminal runs edge to edge.** Its lines run on under the header, the pill bar and the key row, which float over them; nothing cuts them off. The grid and the prompt stay in the room between the bars: the grid starts as far below the header's controls as it ends above the pill bar or the key row, the same on every page and with the keyboard up or down, and the text keeps a margin from the screen's sides. A line's colored cell at either edge fills the margin beside it out to the side, so a full-screen program's rows run edge to edge while lines on the default background keep their margins. Rows stretch by the fraction of a row whole rows would leave, so the grid fills that room exactly. Under the header they fade out, and the fade ends where the grid starts, so the first line is always whole. Not the system's soft scroll edge effect, whose fade reaches past the header over the first line, and not the glass surface the canvas has: a surface and its edge would take room the terminal needs. The mockups that end the terminal at the bars are out of date. Android's header is Material's solid top app bar, so there the lines stop at the bar instead of running under it, and they fade into the bar across the gap above the grid.
- **Terminal Find on Android takes the top app bar,** as find in page does in Chrome: the bar becomes the query with its match count, previous and next. On iOS it sits over the keyboard, under the thumb.
- **Motion says where the content went.** The next Tab comes in from the side its pill is on, and the next Workspace from where its row sits in the sheet. A split brings the new Pane in from the side it split to. Zoom Out always goes back to the canvas as it does from a Pane screen opened from its tile, however the Pane screen came in, so it reads as the same command everywhere.
- **One gesture leaves a Pane screen: the swipe back from the left edge.** On iOS a swipe right that starts at the left edge of the screen zooms out as Zoom Out at the top left does, however the Pane screen came in. The screen follows the finger, and goes back into place when the swipe is let go short. No other gesture leaves it: no drag down, no pinch, and no swipe that starts further in, because the terminal inside the screen takes those. A tap on the Pane's Tab pill zooms out too. Android's system Back zooms out as Zoom Out does.
- **A link in a terminal shows a muted underline and opens with a tap.** A phone has no pointer to hover a link and show it, as Desktop does, so web links stay marked: a thin line in their text's color at reduced strength, so it reads as neither the program's own underline nor a color of ours, which would break the Terminal Theme. A tap opens one on this device, the whole link shown pressed while the finger is on it, even in a program that tracks the mouse, as Command-click does on Desktop. A touch and hold selects its text as anywhere else.
- **The stick.** Neither system has one. It replaces four arrow keys with one control and frees the row for other keys.
- **A lit modifier takes a quiet tint of its symbol's color,** stronger than a pressed key's, so it reads as on without drawing the eye from the terminal.
- **New Tab is the plus at the right end of the pill bar,** under the thumb, as the command a Workspace takes most. Workspaces, which holds New Workspace, sits at the other end, so the two plus commands never sit together. A drag of the held highlight to the right end of the row reaches New Tab too: while the highlight is held, a plus lies there as a pill, and letting go on it makes a Tab, which takes the plus's place. Split Right and Split Down are in the header's More menu and on a tile's touch and hold.
- **A Tab of several Panes is a canvas,** laid out as SpaceTerm Desktop splits it, so a person finds a Pane where they left it at the desk. A tile never shrinks below what keeps its snapshot readable; the canvas scrolls instead. It runs under the right edge, so a cut tile says there is more.
- **The Workspace list stays flat.** Most people have no Groups, and Home and the Workspaces sheet look the same for them as without the feature. A Group is one more row in the same list, at its first member's place: the system's disclosure row on iOS, a segment with an expand icon on Android, with its members set in under it. Collapsing one is remembered on this device. Search lists the matches on their own.
