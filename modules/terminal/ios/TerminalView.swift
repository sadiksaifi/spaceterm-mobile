import ExpoModulesCore
import KeyRow
import Libspaceterm
import UIKit
import UniformTypeIdentifiers

/**
 * A Pane's live terminal. It claims the Pane while it is on screen, draws each screen the Machine
 * pushes, and sends what is typed, all natively. It fills the screen, and its lines run on under
 * the bars that float over it; the grid fills the room between them, `inset`, or between the header
 * and the keyboard while it is up, so the Terminal Session takes that size while this device is
 * its Pane's Active Client. A full-screen program fits what shows, as on any other client. The
 * lines slide with the keyboard as it comes and goes. A vertical swipe scrolls through history as
 * any iOS scroll view does, or goes to the program that asked for the wheel. A program that tracks
 * the mouse takes taps and other drags too, while a touch and hold still selects text. A tap on a
 * web link opens it on this device, whatever the program tracks.
 */
final class TerminalView: ExpoView {
  var machineId = ""
  var workspaceId = ""
  var paneId = ""
  var style: TerminalStyle? {
    didSet {
      guard let style, style != oldValue else { return }
      terminal?.setStyle(style: style)
      canvas.foreground = style.foreground << 8 | 0xff
    }
  }
  var fontSize: CGFloat = 13 {
    didSet {
      guard fontSize != oldValue else { return }
      canvas.metrics = CellMetrics(size: fontSize)
      setNeedsLayout()
    }
  }
  /** The space between the grid and the bars or the keyboard. */
  var gap: CGFloat = 0 {
    didSet { if gap != oldValue { setNeedsLayout() } }
  }
  /** The room the bars leave, with `gap` around the grid: where the grid lies. */
  var inset = UIEdgeInsets.zero {
    didSet {
      guard inset != oldValue else { return }
      setNeedsLayout()
    }
  }
  /**
   * Whether a program has the whole screen, on the alternate screen. Its grid then runs from the
   * header to `fullScreenGap` above the bar or the keyboard, with no `gap` above or below it:
   * the program draws its own edges.
   */
  private var fullScreen = false {
    didSet { if fullScreen != oldValue { setNeedsLayout() } }
  }
  /**
   * How far above the bar or the keyboard a program with the whole screen ends, the same over
   * both: the part of a row that is left over goes above the grid instead.
   */
  private static let fullScreenGap: CGFloat = 9
  /** What the header covers, which the upload of attached files shows just below. */
  var header: CGFloat = 0 {
    didSet {
      canvas.header = header
      if header != oldValue { uploadTop?.constant = header + Self.uploadGap }
    }
  }
  var uploadText = UploadText() {
    didSet {
      upload.text = uploadText
      input.attachText = AttachText(
        attach: uploadText.attach, chooseFiles: uploadText.chooseFiles,
        photoLibrary: uploadText.photoLibrary)
    }
  }
  var pasteText: PasteText?
  var pasteTooLargeText: PasteTooLargeText?
  var copyFailedText: CopyFailedText?
  var clipboardReadText: ClipboardReadText?
  /** What programs may do with the pasteboard, as the person set it. */
  var clipboard = ClipboardAccess(writes: true, reads: false) {
    didSet { if clipboard != oldValue { terminal?.setClipboard(access: clipboard) } }
  }
  /**
   * Whether a tap raises the keyboard. While false, the keyboard goes down, Find's too, and comes
   * back to what had it once true again, as after a dropped connection comes back.
   */
  var active = true {
    didSet {
      guard active != oldValue else { return }
      if !active {
        if let held = heldKeyboard() { keyboardHeld = held }
        input.active = false
        _ = findBar.field.resignFirstResponder()
      } else {
        input.active = true
        restoreKeyboard()
      }
    }
  }
  /** Where the Pane's Terminal Session is, each time that changes: see `stateEvent`. */
  let onState = EventDispatcher()
  /** Something typed went nowhere, as the terminal was not live or the Machine refused it. */
  let onUnsent = EventDispatcher()
  /** Whether the pasteboard has text to paste, from the first time the view shows, each time
   * that changes. */
  let onPasteboard = EventDispatcher()
  /** A tap on a web link, with its address. */
  let onOpenLink = EventDispatcher()
  /** Whether the Pane's upload shows, each time that changes, so a cover over the view can offer
   * its Cancel. */
  let onUpload = EventDispatcher()
  /** What `onUpload` last told. */
  private var toldUpload = false
  /** What VoiceOver says of the line the cursor is on. */
  var cursorLabel = ""

  let input = KeyInputView()
  private let canvas = TerminalCanvas()
  private let scroll = TerminalScroll()
  private let swipe = TerminalSwipe()
  private let selection = TextSelection()
  private let linkTap = LinkTap()
  /** The link a finger is on, shown pressed over the lines, in the text's coordinates. */
  private let pressedLink = CAShapeLayer()
  /** Whether the last touch came down on a link, so its tap opens the link and nothing else. */
  private var touchedLink = false
  /** Where the keyboard's top is, moving with it as it slides. */
  private let keyboardEdge = UIView()
  /** Moves the lines along with the keyboard as it slides, from where its top `slideEdge` was. */
  private var keyboardSlide: CADisplayLink?
  private var slideEdge: CGFloat = 0
  /**
   * The last touch stopped a glide, or came with a Selection or the edit menu, so it raises no
   * keyboard, as a tap on a gliding list opens nothing and a tap away from selected text only
   * clears it.
   */
  private var tapTaken = false
  private var terminal: PaneTerminal?
  /** The Pane `terminal` shows, as machine, Workspace and Pane. */
  private var opened: [String] = []
  private lazy var events = TerminalEvents(view: self)
  private weak var pasteAlert: UIAlertController?
  /** The paste request `pasteAlert` asks about. */
  private var pasteAsked: UInt64?
  /** Tells a copy could not read all of its lines. */
  private weak var copyAlert: UIAlertController?
  /** The state `onState` last told. */
  private var told: TerminalState?
  /** What `onPasteboard` last told. */
  private var toldPasteboard: Bool?
  private let findBar = TerminalFindBar()
  /** The upload of attached files, under the header. */
  private let upload = UploadPill()
  private var uploadTop: NSLayoutConstraint?
  /** The space between the header and the upload. */
  private static let uploadGap: CGFloat = 8
  /** The share of the terminal's width the upload grows to at most. */
  private static let uploadMaxShare: CGFloat = 0.9
  private let bellFeedback = UIImpactFeedbackGenerator(style: .light)
  /** Keeps Find's bar above the bar under the lines while the keyboard is down. */
  private var findAboveBar: NSLayoutConstraint?
  /** The Find steps whose match the view has shown. */
  private var findSteps: UInt64 = 0
  /** The space between Find's bar and the keyboard or the bar under it. */
  private static let findGap: CGFloat = 8
  /** How far a pressed link's highlight reaches past its cells, and how round its corners are. */
  private static let pressedOutset: CGFloat = 1
  private static let pressedCorner: CGFloat = 3
  /** Whether the app is in front, where the terminal's text and cursor may blink. */
  private var appActive = UIApplication.shared.applicationState == .active
  /**
   * What had the keyboard as `active` went false, or as the view left the screen, to have it
   * again once the view takes it on screen. A state of the Machine's that covers the Pane takes
   * the view off the screen for a moment as it comes and goes.
   */
  private var keyboardHeld: KeyboardHolder?
  /** What let the keyboard go in this turn of the main loop. */
  private var keyboardLeft: KeyboardHolder?
  /** VoiceOver's element for each line it reads, kept while the line shows, so its focus stays. */
  private var lineElements: [UInt64: TerminalLineElement] = [:]
  /** New output that waits to be read aloud with whatever more comes soon after. */
  private var announcing: String?
  /** Counts the times waiting output was dropped, so a wait that began before reads nothing. */
  private var announcingDropped: UInt64 = 0
  /** How long new output waits for more, and the most of it read at once: the latest. */
  private static let announceAfter: TimeInterval = 0.5
  private static let announceLimit = 1000

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    canvas.translatesAutoresizingMaskIntoConstraints = false
    canvas.onGrid = { [weak self] in self?.connect() }
    canvas.pixels = { [weak self] image in self?.terminal?.image(image: image) }
    addSubview(canvas)
    NSLayoutConstraint.activate([
      canvas.topAnchor.constraint(equalTo: topAnchor),
      canvas.leadingAnchor.constraint(equalTo: leadingAnchor),
      canvas.trailingAnchor.constraint(equalTo: trailingAnchor),
      canvas.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    // Follows the keyboard and its key row, so the view lays out again as they move.
    keyboardLayoutGuide.usesBottomSafeArea = false
    keyboardEdge.translatesAutoresizingMaskIntoConstraints = false
    keyboardEdge.isUserInteractionEnabled = false
    addSubview(keyboardEdge)
    NSLayoutConstraint.activate([
      keyboardEdge.topAnchor.constraint(equalTo: keyboardLayoutGuide.topAnchor),
      keyboardEdge.leadingAnchor.constraint(equalTo: leadingAnchor),
      keyboardEdge.widthAnchor.constraint(equalToConstant: 0),
      keyboardEdge.heightAnchor.constraint(equalToConstant: 0),
    ])
    // Over the lines, with their frame, for the scroll indicator.
    let scroller = scroll.view
    scroller.translatesAutoresizingMaskIntoConstraints = false
    addSubview(scroller)
    NSLayoutConstraint.activate([
      scroller.topAnchor.constraint(equalTo: canvas.topAnchor),
      scroller.bottomAnchor.constraint(equalTo: canvas.bottomAnchor),
      scroller.leadingAnchor.constraint(equalTo: canvas.leadingAnchor),
      scroller.trailingAnchor.constraint(equalTo: canvas.trailingAnchor),
    ])
    scroll.rowHeight = canvas.rowHeight
    scroll.onTop = { [weak self] top in
      self?.canvas.scroll(to: top)
      self?.selection.follow()
    }
    scroll.onLine = { [weak self] line, serial in self?.terminal?.scroll(line: line, serial: serial) }
    scroll.attach(to: self)
    // In the scroll view's content, so a Selection moves with the lines.
    scroller.addSubview(selection.text)
    scroll.onContent = { [weak self] base in self?.placeText(base: base) }
    scroll.onRest = { [weak self] in self?.selection.rest() }
    // Moving the lines takes down the keyboard Find's query has, as in a find on a page.
    scroll.onDrag = { [weak self] in
      _ = self?.findBar.field.resignFirstResponder()
      self?.selection.moving()
    }
    selection.select = { [weak self] line, column, clicks in
      self?.terminal?.select(line: line, column: column, clicks: clicks)
    }
    selection.keep = { [weak self] selected in self?.terminal?.keep(selection: selected) }
    selection.onChange = { [weak self] in self?.terminal?.selectionChanged() }
    selection.onAutoscroll = { [weak self] points in self?.scroll.nudge(by: points) }
    // Below the bars that float over the lines, where a drag scrolls near the edges.
    selection.visible = { [weak self] in
      guard let self else { return .zero }
      let shown = scroll.inset
      return scroll.view.frame.inset(
        by: UIEdgeInsets(top: shown.top, left: 0, bottom: shown.bottom, right: 0))
    }
    selection.typing = { [weak self] in self?.input.isFirstResponder ?? false }
    selection.tapsLink = { [weak self] in self?.touchedLink ?? false }
    selection.attach(to: self)
    // A drag that starts on a Selection's handle moves it, not the lines.
    scroller.panGestureRecognizer.require(toFail: selection.handlePan)
    swipe.waits(for: selection.handlePan)
    input.frame = bounds
    input.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    input.onTyped = { [weak self] typed in
      guard let self, let terminal else { return }
      selection.clear()
      // Bound to the claim of the screen shown: one that replaced it may not show yet.
      switch terminal.send(claim: canvas.screen?.claim, typed: typed) {
      case .sent: break
      case .unsent:
        // The state it left, as when the connection refused it, comes first.
        refresh()
        onUnsent([:])
      case .tooLarge(let limit): tellTooLarge(limit: limit)
      }
      canvas.restartBlink()
    }
    // The pick binds to the Pane and Session as the picker opens, not as the files arrive.
    input.onPick = { [weak self] in
      guard let self else { return nil }
      return terminal?.pick(claim: canvas.screen?.claim)
    }
    input.onFocus = { [weak self] focused in
      guard let self else { return }
      if !focused { keyboardLeaves(.terminal) }
      syncBlink()
    }
    input.onComposing = { [weak self] composing in self?.canvas.composing = composing }
    input.cursorRect = { [weak self] in self?.cursorRect() ?? .zero }
    input.takesTap = { [weak self] in !(self?.tapTaken ?? false) }
    addSubview(input)
    // Over the lines and the view that takes their taps, above the keyboard as the key row is,
    // and above the bar under the lines while the keyboard is down.
    findBar.translatesAutoresizingMaskIntoConstraints = false
    findBar.isHidden = true
    addSubview(findBar)
    let aboveBar = findBar.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor)
    let low = findBar.bottomAnchor.constraint(equalTo: bottomAnchor)
    low.priority = .defaultLow
    NSLayoutConstraint.activate([
      findBar.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.findGap),
      findBar.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Self.findGap),
      findBar.heightAnchor.constraint(equalToConstant: TerminalFindBar.height),
      findBar.bottomAnchor.constraint(
        lessThanOrEqualTo: keyboardLayoutGuide.topAnchor, constant: -Self.findGap),
      aboveBar, low,
    ])
    findAboveBar = aboveBar
    findBar.onQuery = { [weak self] query in self?.terminal?.find(query: query) }
    findBar.onStep = { [weak self] step in self?.terminal?.findStep(step: step) }
    findBar.onClose = { [weak self] in self?.closeFind() }
    // Over the lines and the bars, as the header's controls are.
    upload.translatesAutoresizingMaskIntoConstraints = false
    addSubview(upload)
    let top = upload.topAnchor.constraint(equalTo: topAnchor, constant: header + Self.uploadGap)
    NSLayoutConstraint.activate([
      top,
      upload.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, multiplier: Self.uploadMaxShare),
      upload.centerXAnchor.constraint(equalTo: centerXAnchor),
      upload.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 16),
      upload.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -16),
    ])
    uploadTop = top
    upload.onCancel = { [weak self] in self?.terminal?.cancelUpload() }
    upload.onDismiss = { [weak self] in self?.terminal?.dismissUpload() }
    upload.onRetry = { [weak self] in self?.terminal?.retryUpload() }
    swipe.rowHeight = { [weak self] in self?.canvas.rowHeight ?? 1 }
    swipe.onRows = { [weak self] rows, phase, point in
      guard let self, let claim = touchClaim else { return }
      let cell = canvas.cell(at: convert(point, to: canvas))
      terminal?.swipe(claim: claim, rows: rows, phase: phase, column: cell.column, row: cell.row)
    }
    swipe.onTap = { [weak self] point in
      guard let self, !tapTaken else { return }
      pointer(.press, at: point)
      pointer(.release, at: point)
    }
    swipe.onDrag = { [weak self] phase, point in self?.pointer(phase, at: point) }
    swipe.onTouch = { [weak self] point in
      guard let self else { return }
      let over = hitTest(point, with: nil)
      // A touch on the upload is the upload's alone: it neither taps the terminal nor takes it
      // from the client that has it.
      if over?.isDescendant(of: upload) == true {
        tapTaken = true
        touchClaim = nil
        touchedLink = false
        return
      }
      // The scroll view catches a glide itself as the touch lands.
      tapTaken = scroll.gliding || swipe.caught || selection.takesTap
      touchClaim = shownClaim
      terminal?.touched()
      // A tap on a link opens it, instead of raising the keyboard or clicking for the program.
      // Find's bar floats over the lines and takes its own taps.
      touchedLink = false
      let onBar = over?.isDescendant(of: findBar) ?? false
      if !tapTaken, !onBar, let link = link(at: point) {
        tapTaken = true
        touchedLink = true
        linkTap.press(link)
      }
    }
    swipe.attach(to: self)
    linkTap.onPressed = { [weak self] link in self?.showPressed(link) }
    linkTap.onOpen = { [weak self] link in self?.onOpenLink(["url": link.address]) }
    addGestureRecognizer(linkTap)
    pressedLink.fillColor = UIColor.systemGray.withAlphaComponent(0.4).cgColor
    selection.text.layer.insertSublayer(pressedLink, at: 0)
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(findKeyboardLeft), name: UITextField.textDidEndEditingNotification,
      object: findBar.field)
    center.addObserver(
      self, selector: #selector(syncFocus), name: UITextField.textDidBeginEditingNotification,
      object: findBar.field)
    center.addObserver(
      self, selector: #selector(appHidden), name: UIApplication.didEnterBackgroundNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(appShown), name: UIApplication.willEnterForegroundNotification,
      object: nil)
    // This app's own copies tell at once; another app's, once this app is active again.
    center.addObserver(
      self, selector: #selector(tellPasteboard), name: UIPasteboard.changedNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(tellPasteboard), name: UIApplication.didBecomeActiveNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(appActivated), name: UIApplication.didBecomeActiveNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(appDeactivated), name: UIApplication.willResignActiveNotification,
      object: nil)
    center.addObserver(
      self, selector: #selector(syncBlink),
      name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
    center.addObserver(
      self, selector: #selector(syncReading),
      name: UIAccessibility.voiceOverStatusDidChangeNotification, object: nil)
  }

  /** The Machine sends the terminal's text only while VoiceOver runs, which reads it. */
  @objc private func syncReading() {
    let reading = UIAccessibility.isVoiceOverRunning
    terminal?.setReading(reading: reading)
    if !reading {
      lineElements = [:]
      dropAnnouncement()
    }
  }

  @objc private func appActivated() {
    appActive = true
    syncBlink()
    restoreKeyboard()
  }

  /** What has the keyboard now, while the Pane has a shell to type into. */
  private func heldKeyboard() -> KeyboardHolder? {
    switch told {
    case .live, .connecting: break
    default: return nil
    }
    if findBar.field.isFirstResponder { return .find }
    if input.isFirstResponder { return .terminal }
    // The view's leaving the screen takes the keyboard away just before the view hears of it.
    return keyboardLeft
  }

  private func keyboardLeaves(_ holder: KeyboardHolder) {
    keyboardLeft = holder
    DispatchQueue.main.async { [weak self] in self?.keyboardLeft = nil }
  }

  @objc private func findKeyboardLeft() {
    keyboardLeaves(.find)
    syncFocus()
  }

  /**
   * Programs lose the clipboard, and hear focus leave, while Find's query takes the typing, or a
   * sheet or alert presented over the terminal does, as on Desktop. The system dims what such a
   * presentation covers, the terminal included. The paste alert covers it too, while the Machine
   * holds the Pane's focus for the paste, which follows this once the paste goes.
   */
  @objc private func syncFocus() {
    terminal?.setFocused(
      focused: !findBar.field.isFirstResponder && tintAdjustmentMode != .dimmed)
  }

  override func tintColorDidChange() {
    super.tintColorDidChange()
    syncFocus()
  }

  /**
   * Gives the keyboard back to what had it as `active` went false, once the view takes it again
   * on screen with the app in front.
   */
  private func restoreKeyboard() {
    guard let held = keyboardHeld, active, window != nil, appActive else { return }
    keyboardHeld = nil
    // Find closes as the view leaves the screen, and its keyboard then goes to the terminal.
    if held == .find, !findBar.isHidden {
      _ = findBar.field.becomeFirstResponder()
    } else {
      input.showKeyboard()
    }
  }

  @objc private func appDeactivated() {
    appActive = false
    syncBlink()
  }

  /**
   * Blinks what the program asks to while the person can see it: with the app in front, and
   * unless Reduce Motion is on. The cursor blinks only while the terminal takes typing.
   */
  @objc private func syncBlink() {
    canvas.blinks = window != nil && appActive && !UIAccessibility.isReduceMotionEnabled
    canvas.cursorBlinks = input.isFirstResponder
  }

  /** The cursor's cell, in the view's coordinates, or the grid's top-left without a cursor. */
  private func cursorRect() -> CGRect {
    let rect = canvas.cursorRect() ?? CGRect(
      x: canvas.inset.left, y: canvas.inset.top, width: canvas.metrics.width,
      height: canvas.rowHeight)
    return canvas.convert(rect, to: self)
  }

  /**
   * The claim of the screen shown while it is live, which a gesture on it names. A screen left
   * from before, as while the terminal reconnects, may not be what the Session shows next, so a
   * gesture on it goes nowhere, and the terminal sends none named for a claim that went.
   */
  private var shownClaim: UInt64? { told == .live ? canvas.screen?.claim : nil }

  /**
   * The claim shown as the last touch came down, which its gestures name to their end, rows that
   * coast on after it included: a claim that replaced it meanwhile shows none of what the finger
   * was on.
   */
  private var touchClaim: UInt64?

  /** The web link on the cell under `point`, in the view's coordinates, if any. */
  private func link(at point: CGPoint) -> TerminalLink? {
    let text = selection.text
    let at = convert(point, to: text)
    guard at.x >= text.x(of: 0), at.x < text.x(of: text.columns),
      at.y >= text.y(of: text.lines.lowerBound), at.y < text.y(of: text.lines.upperBound + 1)
    else { return nil }
    let cell = text.cell(at: at)
    return terminal?.linkAt(line: cell.line, column: UInt16(cell.column))
  }

  /** Shows `link` pressed over the cells it covers, row by row, or with `nil` no link. */
  private func showPressed(_ link: TerminalLink?) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    defer { CATransaction.commit() }
    guard let link, link.startLine <= link.endLine else {
      pressedLink.path = nil
      return
    }
    let text = selection.text
    let path = CGMutablePath()
    for line in link.startLine...link.endLine {
      let from = line == link.startLine ? Int(link.startColumn) : 0
      let to = line == link.endLine ? Int(link.endColumn) + 1 : text.columns
      let rect = CGRect(
        x: text.x(of: from), y: text.y(of: line), width: text.x(of: to) - text.x(of: from),
        height: text.cell.height)
      path.addRoundedRect(
        in: rect.insetBy(dx: -Self.pressedOutset, dy: 0), cornerWidth: Self.pressedCorner,
        cornerHeight: Self.pressedCorner)
    }
    pressedLink.path = path
  }

  /** Sends the program a touch at `point`, in the view's coordinates, as its mouse. */
  private func pointer(_ phase: PointerPhase, at point: CGPoint) {
    guard let claim = touchClaim else { return }
    let cell = canvas.cell(at: convert(point, to: canvas))
    terminal?.pointer(claim: claim, phase: phase, column: cell.column, row: cell.row)
  }

  /** Tells whether the pasteboard has text, without reading it, when that changed. */
  @objc private func tellPasteboard() {
    let text = UIPasteboard.general.hasStrings
    guard window != nil, text != toldPasteboard else { return }
    toldPasteboard = text
    onPasteboard(["text": text])
  }

  /**
   * The app in the background shows nothing, so the terminal takes no screens, and what a failed
   * copy told goes, as the person may have moved on by their return.
   */
  @objc private func appHidden() {
    terminal?.setVisible(visible: false)
    copyAlert?.dismiss(animated: false)
  }

  /** Back from the background, the terminal shows again, and the Session takes its size. */
  @objc private func appShown() {
    terminal?.setVisible(visible: true)
  }

  override func layoutSubviews() {
    let line = scroll.top
    let edge = keyboardEdge.layer.presentation()?.frame.minY ?? keyboardEdge.frame.minY
    super.layoutSubviews()
    upload.widest = bounds.width * Self.uploadMaxShare
    // The grid fits above the keyboard, as it does above the bar.
    let keyboard = max(0, bounds.maxY - keyboardLayoutGuide.layoutFrame.minY)
    let bar = inset.bottom - self.gap
    let gap = fullScreen ? Self.fullScreenGap : self.gap
    var shown = inset
    if fullScreen {
      shown.top = header
      shown.bottom = bar + gap
    }
    shown.bottom = max(shown.bottom, keyboard > 0 ? keyboard + gap : 0)
    // Find's bar takes the room above the bar or the keyboard, and the grid ends above it.
    findAboveBar?.constant = -(bar + Self.findGap)
    if !findBar.isHidden {
      shown.bottom = max(bar, keyboard) + Self.findGap + TerminalFindBar.height + gap
    }
    if fullScreen {
      // Its last row ends the same way above the bar and the keyboard: the part of a row that is
      // left over goes above the grid, under the header, on the screen's pixels.
      let scale = window?.screen.scale ?? traitCollection.displayScale
      let room = bounds.height - shown.top - shown.bottom
      let rows = (room / canvas.rowHeight).rounded(.down)
      let over = room - rows * canvas.rowHeight
      if rows > 0, over > 0 { shown.top += (over * scale).rounded(.down) / scale }
    }
    let moved = shown.bottom != scroll.inset.bottom
    let match = canvas.screen?.find?.currentLines
    let matchShown = match.map { scroll.shows(first: $0.first, last: $0.last) } ?? false
    // The lines go with the keyboard frame by frame, rather than as the scroll view's bounds.
    UIView.performWithoutAnimation {
      if canvas.inset != shown { canvas.inset = shown }
      scroll.rowHeight = canvas.rowHeight
      scroll.inset = shown
      scroll.layout()
      // The current match stays in view as the room for the lines changes.
      if let match, matchShown { scroll.reveal(first: match.first, last: match.last) }
    }
    // A keyboard that slides in or out takes the lines with it, as it does a text view's.
    if moved, keyboardEdge.layer.animationKeys()?.isEmpty == false {
      slideEdge = edge
      scroll.slide(from: line)
      if keyboardSlide == nil {
        let link = CADisplayLink(target: self, selector: #selector(keyboardSlid))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        keyboardSlide = link
      }
    }
  }

  @objc private func keyboardSlid() {
    let layer = keyboardEdge.layer
    let end = keyboardEdge.frame.minY
    let now = layer.presentation()?.frame.minY ?? end
    let span = end - slideEdge
    let done = layer.animationKeys()?.isEmpty ?? true
    scroll.slide(done || span == 0 ? 1 : Double((now - slideEdge) / span))
    selection.follow()
    if done { stopKeyboardSlide() }
  }

  private func stopKeyboardSlide() {
    keyboardSlide?.invalidate()
    keyboardSlide = nil
  }

  // What has the keyboard as the view leaves the screen has it again once the view is back.
  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil, active, let held = heldKeyboard() { keyboardHeld = held }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      close()
    } else {
      connect()
      tellPasteboard()
      restoreKeyboard()
    }
    syncBlink()
  }

  /**
   * Opens the terminal once the view is on screen with its Pane, theme and room for a grid, or
   * opens it again for another Pane. An open one takes the grid's new size.
   */
  func connect() {
    guard window != nil, !paneId.isEmpty, let style, let size = canvas.grid else { return }
    let pane = [machineId, workspaceId, paneId]
    if let terminal, opened == pane {
      terminal.resize(size: size)
      return
    }
    close()
    // A Machine this device has not paired, as in a build that fakes its Machines, opens none.
    // The Machine sends screens as often as this display shows them, 120 a second on ProMotion.
    let frames = window?.screen.maximumFramesPerSecond ?? 60
    terminal = try? sharedMachines.openTerminal(
      machineId: machineId, workspaceId: workspaceId, paneId: paneId, size: size, style: style,
      maxFramesPerSecond: UInt32(max(0, frames)), listener: events)
    opened = pane
    terminal?.setClipboard(access: clipboard)
    syncFocus()
    syncReading()
    if UIApplication.shared.applicationState == .background { appHidden() }
    refresh()
  }

  /**
   * The lines that show, each one element VoiceOver reads in order, the cursor's line saying so,
   * then raising the keyboard, and Find's bar while it is open. Lines come from the text the
   * Machine sends while VoiceOver runs; until then only the keyboard's element is there.
   */
  override var accessibilityElements: [Any]? {
    get {
      var elements: [Any] = lineAccessibilityElements()
      elements.append(input)
      if !findBar.isHidden { elements.append(findBar) }
      if upload.shown { elements.append(upload) }
      return elements
    }
    set {}
  }

  // A three-finger swipe pages through the lines as a drag does.
  override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
    guard let shown = canvas.shownLines else { return false }
    let page = CGFloat(shown.count - 1) * canvas.rowHeight
    switch direction {
    case .up: scroll.nudge(by: -page)
    case .down: scroll.nudge(by: page)
    default: return false
    }
    UIAccessibility.post(notification: .pageScrolled, argument: nil)
    return true
  }

  /** Starts a fresh shell in a Pane whose Terminal Session ended, or tries its directory again. */
  func start() {
    terminal?.start()
  }

  /** Claims the Pane again now while the terminal is connecting. */
  func retry() {
    terminal?.retry()
  }

  /** Cancels the Pane's upload, as the pill's Cancel does. */
  func cancelUpload() {
    terminal?.cancelUpload()
  }

  /**
   * Opens Terminal Find with its query in hand and the keyboard up for it, or takes the keyboard
   * back to an open one's query, all of it selected, as Desktop does.
   */
  func openFind() {
    guard terminal != nil, window != nil else { return }
    if findBar.isHidden {
      findBar.reset()
      findBar.isHidden = false
      terminal?.find(query: "")
      setNeedsLayout()
    }
    selection.clear()
    _ = findBar.field.becomeFirstResponder()
    findBar.field.selectAll(nil)
  }

  /** Ends Terminal Find. The keyboard its query had goes back to the terminal. */
  private func closeFind(keyboard: Bool = true) {
    guard !findBar.isHidden else { return }
    let typing = findBar.field.isFirstResponder
    terminal?.find(query: nil)
    _ = findBar.field.resignFirstResponder()
    findBar.isHidden = true
    findBar.reset()
    setNeedsLayout()
    if typing, keyboard { input.showKeyboard() }
  }

  private func close() {
    closeFind(keyboard: false)
    findSteps = 0
    stopKeyboardSlide()
    swipe.stop()
    terminal?.release()
    terminal = nil
    // The Pane's uploads go on, and the next terminal on it shows them.
    show(upload: nil)
    opened = []
    told = nil
    touchClaim = nil
    lineElements = [:]
    dropAnnouncement()
    canvas.show(nil)
    scroll.reset()
    selection.show(nil)
    // Its paste went with its channel, and a copy that failed was of its Pane.
    pasteAlert?.dismiss(animated: false)
    copyAlert?.dismiss(animated: false)
  }

  /** Shows what the upload of attached files does now. */
  fileprivate func uploadChanged() {
    show(upload: terminal?.upload())
  }

  private func show(upload status: UploadStatus?) {
    upload.show(status)
    let uploading = status != nil
    if uploading != toldUpload {
      toldUpload = uploading
      onUpload(["uploading": uploading])
    }
  }

  /** Draws the terminal's latest screen. */
  fileprivate func refresh() {
    let screen = terminal?.screen()
    // Output waiting to be read aloud from a claim that went is not read over its next, even
    // where no screen of the reconnect between them showed.
    if let claim = screen?.claim, claim != canvas.screen?.claim { dropAnnouncement() }
    // A Session that ended has no screen, and its next shell starts on the grid a shell gets.
    // One that reconnects keeps its last screen meanwhile, and its layout with it.
    fullScreen = screen?.alternateScreen ?? false
    canvas.show(screen)
    selection.show(screen)
    scroll.show(screen)
    swipe.takesSwipes = screen?.place.swipes == .program
    swipe.takesPointer = screen?.mouseTracking == true
    selection.programTaps = swipe.takesPointer
    findBar.show(screen?.find)
    input.isSecureTextEntry = terminal?.hiddenInput() ?? false
    // A step shows the match it selected.
    if let find = screen?.find, find.steps != findSteps {
      findSteps = find.steps
      if let lines = find.currentLines { scroll.reveal(first: lines.first, last: lines.last) }
    }
    if let state = terminal?.state(), state != told {
      told = state
      onState(stateEvent(state))
      // Output from a claim that went is not read over what covers the Pane, nor over its next.
      if state != .live { dropAnnouncement() }
      // A Pane with no shell has no lines to find in, nor a keyboard to give back.
      switch state {
      case .live, .connecting: break
      default:
        closeFind(keyboard: false)
        keyboardHeld = nil
      }
    }
  }

  /** Lays the Selection's text over the lines, from the content's top line `base`. */
  private func placeText(base: UInt64) {
    let text = selection.text
    text.base = base
    text.cell = CGSize(width: canvas.metrics.width, height: canvas.rowHeight)
    text.inset = canvas.inset
    text.frame = CGRect(origin: .zero, size: scroll.view.contentSize)
    text.refresh()
  }

  // Copy copies the Selection, from the edit menu or Command-C. Paste from the edit menu sends
  // the clipboard as Command-V does, so a paste that could run commands still asks first.
  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(copy(_:)) { return selection.copied != nil }
    if action == #selector(paste(_:)) { return UIPasteboard.general.hasStrings }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    input.paste(sender)
  }

  override func copy(_ sender: Any?) {
    guard let copied = selection.copied else { return }
    terminal?.copy(selection: copied)
  }

  /** Puts what the terminal copied on the pasteboard, as text and as HTML. */
  fileprivate func pasteboard(text: String, html: String?) {
    var item: [String: Any] = [UTType.plainText.identifier: text]
    if let html { item[UTType.html.identifier] = html }
    UIPasteboard.general.setItems([item])
  }

  /**
   * Puts a program's copy on the pasteboard while the terminal may still, and tells the Machine
   * it was written.
   */
  fileprivate func writePasteboard(for id: UInt64) {
    guard let terminal, let text = terminal.clipboardWriteText(id: id) else { return }
    UIPasteboard.general.setItems([[UTType.plainText.identifier: text]])
    _ = terminal.clipboardWritten(id: id, written: true)
  }

  /**
   * Answers a program's read of the pasteboard: empty when it has no text, and nothing where the
   * person keeps it from this app. An answer the system asked the person for that came too late
   * refuses the reads after it, and the person learns why.
   */
  fileprivate func readPasteboard(for id: UInt64) {
    // The system may ask the person first, which it should not for a read that went.
    guard terminal?.clipboardReadable(id: id) == true else { return }
    let reads = PasteboardReads.shared
    reads.read { [weak self, weak terminal] text, asked in
      let answered = terminal?.clipboardText(id: id, text: text) ?? false
      if asked, !answered, reads.refuse() { self?.tellReadsRefused() }
    }
  }

  /** Tells the person programs read the pasteboard only once this app may without asking. */
  private func tellReadsRefused() {
    guard let text = clipboardReadText, window != nil,
      let presenter = appContext?.utilities?.currentViewController()
    else { return }
    let alert = UIAlertController(title: text.title, message: text.message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: text.ok, style: .cancel))
    let settings = UIAlertAction(title: text.settings, style: .default) { _ in
      guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
      UIApplication.shared.open(url)
    }
    alert.addAction(settings)
    alert.preferredAction = settings
    presenter.present(alert, animated: true)
  }

  /**
   * Tells the person a copy copied nothing, as some of its lines could not be read, while the
   * terminal shows in front.
   */
  fileprivate func tellCopyFailed() {
    guard let text = copyFailedText, window != nil,
      UIApplication.shared.applicationState != .background,
      let presenter = appContext?.utilities?.currentViewController()
    else { return }
    let alert = UIAlertController(title: text.title, message: text.message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: text.ok, style: .cancel))
    copyAlert = alert
    presenter.present(alert, animated: true)
  }

  /** Tells the person a paste held more than `limit` bytes, so nothing was sent. */
  private func tellTooLarge(limit: UInt32) {
    guard let text = pasteTooLargeText, window != nil,
      let presenter = appContext?.utilities?.currentViewController()
    else { return }
    let size = ByteCountFormatter.string(fromByteCount: Int64(limit), countStyle: .memory)
    let alert = UIAlertController(
      title: text.title, message: text.message.replacingOccurrences(of: "{limit}", with: size),
      preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: text.ok, style: .cancel))
    presenter.present(alert, animated: true)
  }

  /** The Machine refused what was sent, as typing that went nowhere is told. */
  fileprivate func refused() {
    // The state it left comes first.
    refresh()
    onUnsent([:])
  }

  /** A program's bell, felt as a light tap while the app is in front. */
  fileprivate func ring() {
    guard window != nil, UIApplication.shared.applicationState == .active else { return }
    bellFeedback.impactOccurred()
  }

  /**
   * Asks before the paste the Machine holds goes to the terminal, which then drops or sends it.
   * An alert for a paste that no longer waits goes away: its answer would be for no paste.
   */
  fileprivate func askToPaste() {
    let request = terminal?.pasteRequest()
    if let pasteAlert, pasteAsked != request?.id {
      pasteAlert.dismiss(animated: true)
      self.pasteAlert = nil
    }
    guard let terminal, let request, pasteAlert == nil else { return }
    guard let text = pasteText, window != nil,
      let presenter = appContext?.utilities?.currentViewController()
    else {
      return terminal.resolvePaste(id: request.id, confirm: false)
    }
    let alert = UIAlertController(
      title: text.title, message: request.risky ? text.risky : text.lines, preferredStyle: .alert)
    // The terminal the paste was for, which the view may have let go of since. It answers only
    // the request this alert shows.
    let answer = { [weak terminal] (confirm: Bool) in
      terminal?.resolvePaste(id: request.id, confirm: confirm)
    }
    alert.addAction(UIAlertAction(title: text.cancel, style: .cancel) { _ in answer(false) })
    let paste = UIAlertAction(title: text.confirm, style: .default) { _ in answer(true) }
    alert.addAction(paste)
    alert.preferredAction = paste
    presenter.present(alert, animated: true)
    pasteAlert = alert
    pasteAsked = request.id
  }
}

// MARK: VoiceOver

extension TerminalView {
  private func lineAccessibilityElements() -> [TerminalLineElement] {
    guard let shown = canvas.shownLines,
      let text = terminal?.text(first: shown.lowerBound, last: shown.upperBound)
    else {
      lineElements = [:]
      return []
    }
    let grid = bounds.inset(by: canvas.inset)
    var kept: [UInt64: TerminalLineElement] = [:]
    let elements = text.lines.compactMap { line -> TerminalLineElement? in
      let cursor = line.line == text.cursor
      guard !line.text.isEmpty || cursor else { return nil }
      let element = lineElements[line.line] ?? TerminalLineElement(accessibilityContainer: self)
      element.accessibilityLabel = line.text
      element.accessibilityValue = cursor ? cursorLabel : nil
      element.accessibilityFrameInContainerSpace =
        canvas.convert(canvas.lineRect(line.line), to: self).intersection(grid)
      element.showKeyboard = input.accessibilityLabel ?? ""
      element.onShowKeyboard = { [weak self] in self?.input.showKeyboard() }
      kept[line.line] = element
      return element
    }
    lineElements = kept
    return elements
  }

  /**
   * Reads aloud, without interrupting, output a program wrote, with what more comes within a
   * moment, so a burst of output is read once, from its latest lines.
   */
  fileprivate func textChanged(announcing text: String?) {
    guard let text, UIAccessibility.isVoiceOverRunning, window != nil, terminal?.state() == .live
    else { return }
    if let waiting = announcing {
      announcing = waiting + "\n" + text
      return
    }
    announcing = text
    let dropped = announcingDropped
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.announceAfter) { [weak self] in
      guard let self, dropped == announcingDropped, terminal?.state() == .live,
        let text = announcing
      else { return }
      announcing = nil
      let speech = NSAttributedString(
        string: String(text.suffix(Self.announceLimit)),
        attributes: [
          .accessibilitySpeechQueueAnnouncement: true,
          .accessibilitySpeechAnnouncementPriority: UIAccessibilityPriority.low,
        ])
      UIAccessibility.post(notification: .announcement, argument: speech)
    }
  }

  /** Forgets the output waiting to be read aloud, and the wait for it. */
  private func dropAnnouncement() {
    announcing = nil
    announcingDropped &+= 1
  }
}

/** One line of the terminal, as VoiceOver reads it. Activating it raises the keyboard. */
private final class TerminalLineElement: UIAccessibilityElement {
  /** What the action that raises the keyboard is called. */
  var showKeyboard = ""
  var onShowKeyboard: (() -> Void)?

  override init(accessibilityContainer container: Any) {
    super.init(accessibilityContainer: container)
    accessibilityTraits = .staticText
  }

  override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
    get {
      [
        UIAccessibilityCustomAction(name: showKeyboard) { [weak self] _ in
          self?.onShowKeyboard?()
          return true
        }
      ]
    }
    set {}
  }

  override func accessibilityActivate() -> Bool {
    onShowKeyboard?()
    return true
  }
}

/** What had the keyboard: the terminal, or Find's query. */
private enum KeyboardHolder {
  case terminal
  case find
}

/** `state` as JavaScript reads it. */
private func stateEvent(_ state: TerminalState) -> [String: Any] {
  switch state {
  case .connecting: return ["state": "connecting"]
  case .live: return ["state": "live"]
  case .ended(let cause):
    // Absent where the Machine gave no cause.
    switch cause {
    case .exited(let code): return ["state": "ended", "cause": ["kind": "exited", "code": code]]
    case .signaled: return ["state": "ended", "cause": ["kind": "signaled"]]
    case .endAllSessions: return ["state": "ended", "cause": ["kind": "end-all-sessions"]]
    case nil: return ["state": "ended"]
    }
  case .directoryUnavailable: return ["state": "directory-unavailable"]
  case .starting: return ["state": "starting"]
  case .closed: return ["state": "closed"]
  }
}

/**
 * Hears from the terminal's thread and draws on the main thread, once for any number of changes
 * that come before it gets there.
 */
private final class TerminalEvents: TerminalListener, @unchecked Sendable {
  private weak var view: TerminalView?
  private let lock = NSLock()
  private var pending = false

  init(view: TerminalView) {
    self.view = view
  }

  func screenChanged() { schedule() }

  func stateChanged() { schedule() }

  func pasteRequested() {
    DispatchQueue.main.async { [weak self] in self?.view?.askToPaste() }
  }

  func copied(text: String, html: String?) {
    DispatchQueue.main.async { [weak self] in self?.view?.pasteboard(text: text, html: html) }
  }

  func copyFailed() {
    DispatchQueue.main.async { [weak self] in self?.view?.tellCopyFailed() }
  }

  func clipboardWrite(id: UInt64) {
    DispatchQueue.main.async { [weak self] in self?.view?.writePasteboard(for: id) }
  }

  func clipboardRead(id: UInt64) {
    DispatchQueue.main.async { [weak self] in self?.view?.readPasteboard(for: id) }
  }

  func bell() {
    DispatchQueue.main.async { [weak self] in self?.view?.ring() }
  }

  func textChanged(announcement: String?) {
    DispatchQueue.main.async { [weak self] in self?.view?.textChanged(announcing: announcement) }
  }

  func unsent() {
    DispatchQueue.main.async { [weak self] in self?.view?.refused() }
  }

  func uploadChanged() {
    DispatchQueue.main.async { [weak self] in self?.view?.uploadChanged() }
  }

  private func schedule() {
    let first = lock.withLock {
      defer { pending = true }
      return !pending
    }
    guard first else { return }
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.lock.withLock { self.pending = false }
      self.view?.refresh()
    }
  }
}
