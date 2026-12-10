import Libspaceterm
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/** The words of the key row's Attach button and its menu. */
public struct AttachText {
  public var attach = ""
  public var chooseFiles = ""
  public var photoLibrary = ""

  public init(attach: String = "", chooseFiles: String = "", photoLibrary: String = "") {
    self.attach = attach
    self.chooseFiles = chooseFiles
    self.photoLibrary = photoLibrary
  }
}

/** Where the person picks files to attach from. */
enum AttachmentSource {
  case files
  case photos
}

/**
 * Picks files to attach with the system's pickers: the Files browser or the photo library, several
 * at a time. Photos come as they are stored, not converted, in the order picked, each a private
 * copy until its upload lets it go. Files are read where they are, in the order the Files browser
 * gives, which says nothing of the order they were picked in: its copies of files that share a
 * name would share a place. `closed` hears as the picker closes. `pick` hears that the person
 * picked something as the picker returns it, then gets the files once they are ready, which for
 * photos still downloading from iCloud is later, with whether any could not be read; it hears
 * nothing when the person cancelled.
 */
@MainActor
final class AttachmentPicker: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
  private let closed: () -> Void
  private let pick: AttachmentPick

  init(closed: @escaping () -> Void, pick: AttachmentPick) {
    self.closed = closed
    self.pick = pick
  }

  /** The picker for `source`, to present. It holds this picker until it finishes. */
  func controller(for source: AttachmentSource) -> UIViewController {
    let controller: UIViewController
    switch source {
    case .files:
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: false)
      picker.allowsMultipleSelection = true
      picker.delegate = self
      controller = picker
    case .photos:
      var configuration = PHPickerConfiguration(photoLibrary: .shared())
      configuration.selectionLimit = 0
      configuration.selection = .ordered
      configuration.preferredAssetRepresentationMode = .current
      let picker = PHPickerViewController(configuration: configuration)
      picker.delegate = self
      controller = picker
    }
    objc_setAssociatedObject(controller, &Self.holder, self, .OBJC_ASSOCIATION_RETAIN)
    return controller
  }

  private static var holder = 0

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    closed()
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    closed()
    guard !urls.isEmpty else { return }
    let pick = self.pick
    // Cancel reaches it from here, however long the files take.
    pick.selected()
    let reads = Reads(pick, count: urls.count)
    // A file in iCloud Drive downloads before it opens, which waits off the main thread.
    DispatchQueue.global(qos: .userInitiated).async {
      for (place, url) in urls.enumerated() {
        let coordinator = NSFileCoordinator()
        guard reads.add({ coordinator.cancel() }) else { break }
        // One that cannot be read fails the whole pick, so the rest are not waited for.
        guard let file = FileAttachment.open(url, coordinator: coordinator) else { break }
        reads.put(file, at: place)
      }
      DispatchQueue.main.async { reads.deliver() }
    }
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    let closed = self.closed
    picker.dismiss(animated: true) { closed() }
    let pick = self.pick
    guard !results.isEmpty else { return }
    // Cancel reaches it from here, however long the photos take.
    pick.selected()
    let reads = Reads(pick, count: results.count)
    let group = DispatchGroup()
    for (place, result) in results.enumerated() {
      // A failure ends the pick, so nothing more is loaded for it.
      guard !reads.cancelled else { break }
      let provider = result.itemProvider
      guard let type = Self.storedType(of: provider) else {
        reads.fail()
        break
      }
      group.enter()
      // The file goes once this returns, so it is copied first.
      let load = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
        defer { group.leave() }
        guard !reads.cancelled else { return }
        // One that cannot be read fails the whole pick, so the rest are not waited for.
        guard let url else { return reads.fail() }
        let ext = url.pathExtension.isEmpty
          ? UTType(type)?.preferredFilenameExtension ?? "" : url.pathExtension
        let stem = provider.suggestedName ?? url.deletingPathExtension().lastPathComponent
        let name = ext.isEmpty ? stem : "\(stem).\(ext)"
        guard let file = FileAttachment.copy(url, name: name) else { return reads.fail() }
        reads.put(file, at: place)
      }
      guard reads.add({ load.cancel() }) else { break }
    }
    group.notify(queue: .main) { reads.deliver() }
  }

  /**
   * The type a photo or video is stored as: its first that is an image or a movie, as a Live
   * Photo's still before its bundle.
   */
  private static func storedType(of provider: NSItemProvider) -> String? {
    let types = provider.registeredTypeIdentifiers
    return types.first { identifier in
      guard let type = UTType(identifier) else { return false }
      return type.conforms(to: .image) || type.conforms(to: .audiovisualContent)
    } ?? types.first
  }
}

/**
 * The reads of one pick's `count` files, kept in the order picked as they finish in any order.
 * Once Cancel ends the pick, which it is asked a few times a second, or a file cannot be read,
 * they stop, and what was read goes to `attach` at once, which lets it go, without waiting for a
 * read the provider holds up. What is read after that is let go as it comes. `attach` hears once.
 */
private final class Reads: @unchecked Sendable {
  private let pick: AttachmentPick
  private let lock = NSLock()
  private var stops: [() -> Void] = []
  private var stopped = false
  private var items: [Attachment?]
  private var delivered = false

  @MainActor
  init(_ pick: AttachmentPick, count: Int) {
    self.pick = pick
    items = Array(repeating: nil, count: count)
    watch()
  }

  /** Whether the reads were stopped. */
  var cancelled: Bool { lock.withLock { stopped } }

  /** A file could not be read, which fails the whole pick: the other reads stop. */
  func fail() {
    stopAll()
    DispatchQueue.main.async { self.deliver() }
  }

  private func stopAll() {
    let stops = lock.withLock {
      stopped = true
      defer { self.stops = [] }
      return self.stops
    }
    stops.forEach { $0() }
  }

  /** Adds how to stop a read. Returns false, having stopped it, once the reads were stopped. */
  func add(_ stop: @escaping () -> Void) -> Bool {
    let added = lock.withLock {
      if !stopped { stops.append(stop) }
      return !stopped
    }
    if !added { stop() }
    return added
  }

  /** The file read for `place`, let go at once if `attach` heard already. */
  func put(_ item: Attachment, at place: Int) {
    let late = lock.withLock {
      if !delivered { items[place] = item }
      return delivered
    }
    if late { item.file.release() }
  }

  /** Hands `attach` what was read, once: Cancel stops nothing more. */
  @MainActor
  func deliver() {
    let read: [Attachment?]? = lock.withLock {
      guard !delivered else { return nil }
      delivered = true
      stops = []
      return items
    }
    guard let read else { return }
    let files = read.compactMap { $0 }
    pick.attach(files: files, unreadable: files.count < read.count)
  }

  @MainActor
  private func watch() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [self] in
      guard !lock.withLock({ delivered }) else { return }
      guard pick.cancelled() else { return watch() }
      stopAll()
      deliver()
    }
  }
}

/** A picked file this app holds a copy of, read where the upload asks. */
final class FileAttachment: AttachmentFile, @unchecked Sendable {
  private let handle: FileHandle
  /** The folder that holds the copy, removed once the upload releases it. */
  private let folder: URL?
  /** The picked file this app may read only while it asks, until the upload releases it. */
  private let scoped: URL?
  /** Held while a read uses `handle`. */
  private let lock = NSLock()
  /** Guards `released` alone, so a release never waits on a read the provider holds up. */
  private let flag = NSLock()
  private var released = false

  private var isReleased: Bool { flag.withLock { released } }

  private init(handle: FileHandle, folder: URL?, scoped: URL?) {
    self.handle = handle
    self.folder = folder
    self.scoped = scoped
  }

  deinit {
    release()
  }

  func read(offset: UInt64, length: UInt32) throws -> Data {
    try lock.withLock {
      guard !isReleased else { throw AttachmentError.Unreadable }
      do {
        try handle.seek(toOffset: offset)
        return try handle.read(upToCount: Int(length)) ?? Data()
      } catch {
        throw AttachmentError.Unreadable
      }
    }
  }

  func size() throws -> UInt64 {
    try lock.withLock {
      guard !isReleased else { throw AttachmentError.Unreadable }
      do {
        return try handle.seekToEnd()
      } catch {
        throw AttachmentError.Unreadable
      }
    }
  }

  /**
   * The upload is done with the file: its copy goes at once, and it closes once a read under
   * way returns, without holding up the caller.
   */
  func release() {
    let first = flag.withLock {
      defer { released = true }
      return !released
    }
    guard first else { return }
    if let folder { try? FileManager.default.removeItem(at: folder) }
    // Captures what it closes rather than self, as this also runs from deinit.
    let (lock, handle, scoped) = (self.lock, self.handle, self.scoped)
    DispatchQueue.global(qos: .utility).async {
      lock.withLock { try? handle.close() }
      scoped?.stopAccessingSecurityScopedResource()
    }
  }

  /**
   * Reads the file the Files browser gave at `url` where it is, once it is there to read.
   * Cancelling `coordinator` stops the wait.
   */
  static func open(_ url: URL, coordinator: NSFileCoordinator) -> Attachment? {
    let scoped = url.startAccessingSecurityScopedResource()
    // A package, as a rich text document with pictures, is a folder the Files browser shows as
    // one file: it goes as the zip archive the system makes of it, as a share sheet sends it.
    let package = (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
    var attachment: Attachment?
    var error: NSError?
    coordinator.coordinate(
      readingItemAt: url, options: package ? .forUploading : [], error: &error
    ) { readable in
      attachment =
        package
        ? copy(readable, name: url.lastPathComponent + ".zip")
        : make(url: readable, name: url.lastPathComponent, owned: false, scoped: scoped ? url : nil)
    }
    if package || attachment == nil, scoped { url.stopAccessingSecurityScopedResource() }
    return attachment
  }

  /**
   * The folder this process copies into. The copies an earlier process left, as one that was
   * force-quit mid-upload, go once this is first read.
   */
  private static let copies: URL = {
    let parent = FileManager.default.temporaryDirectory
      .appendingPathComponent("Attachments", isDirectory: true)
    let own = UUID().uuidString
    DispatchQueue.global(qos: .utility).async {
      let left = (try? FileManager.default.contentsOfDirectory(
        at: parent, includingPropertiesForKeys: nil)) ?? []
      for folder in left where folder.lastPathComponent != own {
        try? FileManager.default.removeItem(at: folder)
      }
    }
    return parent.appendingPathComponent(own, isDirectory: true)
  }()

  /** Clears the copies an earlier process left. */
  static func sweep() {
    _ = copies
  }

  /**
   * Copies `url` into a private folder of its own, to go as `name`. The copy has a short name of
   * its own, as `name` may be as long as the file system allows, and a package's archive longer.
   */
  static func copy(_ url: URL, name: String) -> Attachment? {
    let folder = copies.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let copy = folder.appendingPathComponent("copy")
    do {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      try FileManager.default.copyItem(at: url, to: copy)
    } catch {
      try? FileManager.default.removeItem(at: folder)
      return nil
    }
    return make(url: copy, name: name, owned: true, folder: folder)
  }

  /**
   * Reads `url`. An `owned` copy is removed, with its own `folder` if any, once released, and
   * access to a `scoped` file ends then.
   */
  static func make(
    url: URL, name: String, owned: Bool, folder: URL? = nil, scoped: URL? = nil
  ) -> Attachment? {
    let remove = owned ? (folder ?? url) : nil
    guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      let handle = try? FileHandle(forReadingFrom: url)
    else {
      if let remove { try? FileManager.default.removeItem(at: remove) }
      return nil
    }
    let file = FileAttachment(handle: handle, folder: remove, scoped: scoped)
    return Attachment(name: name, size: UInt64(size), file: file)
  }
}
