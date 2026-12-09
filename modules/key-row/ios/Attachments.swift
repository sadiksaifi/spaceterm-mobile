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
    let reads = Reads(pick)
    // A file in iCloud Drive downloads before it opens, which waits off the main thread.
    DispatchQueue.global(qos: .userInitiated).async {
      var files: [Attachment] = []
      for url in urls {
        let coordinator = NSFileCoordinator()
        guard reads.add({ coordinator.cancel() }) else { break }
        if let file = FileAttachment.open(url, coordinator: coordinator) { files.append(file) }
      }
      DispatchQueue.main.async {
        reads.finish()
        pick.attach(files: files, unreadable: files.count < urls.count)
      }
    }
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    let closed = self.closed
    picker.dismiss(animated: true) { closed() }
    let pick = self.pick
    guard !results.isEmpty else { return }
    // Cancel reaches it from here, however long the photos take.
    pick.selected()
    let picked = Picked(count: results.count)
    let reads = Reads(pick)
    let group = DispatchGroup()
    for (place, result) in results.enumerated() {
      let provider = result.itemProvider
      guard let type = Self.storedType(of: provider) else { continue }
      group.enter()
      // The file goes once this returns, so it is copied first.
      let load = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
        defer { group.leave() }
        guard let url, !reads.cancelled else { return }
        let ext = url.pathExtension.isEmpty
          ? UTType(type)?.preferredFilenameExtension ?? "" : url.pathExtension
        let stem = provider.suggestedName ?? url.deletingPathExtension().lastPathComponent
        let name = ext.isEmpty ? stem : "\(stem).\(ext)"
        picked.put(FileAttachment.copy(url, name: name), at: place)
      }
      _ = reads.add { load.cancel() }
    }
    group.notify(queue: .main) {
      reads.finish()
      pick.attach(files: picked.all, unreadable: picked.missing)
    }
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
 * The reads of a pick's files, which stop once Cancel ends the pick: it is asked a few times a
 * second until they finish. What was read by then goes to `attach`, which lets it go.
 */
private final class Reads: @unchecked Sendable {
  private let pick: AttachmentPick
  private let lock = NSLock()
  private var stops: [() -> Void] = []
  private var stopped = false
  private var finished = false

  @MainActor
  init(_ pick: AttachmentPick) {
    self.pick = pick
    watch()
  }

  /** Whether Cancel stopped the reads. */
  var cancelled: Bool { lock.withLock { stopped } }

  /** Adds how to stop a read. Returns false, having stopped it, once the reads were stopped. */
  func add(_ stop: @escaping () -> Void) -> Bool {
    let added = lock.withLock {
      if !stopped { stops.append(stop) }
      return !stopped
    }
    if !added { stop() }
    return added
  }

  /** Every read finished: Cancel stops nothing more. */
  func finish() {
    lock.withLock {
      finished = true
      stops = []
    }
  }

  @MainActor
  private func watch() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [self] in
      guard !lock.withLock({ finished }) else { return }
      guard pick.cancelled() else { return watch() }
      let stops = lock.withLock {
        stopped = true
        return self.stops
      }
      stops.forEach { $0() }
    }
  }
}

/** The photos and videos loaded so far, in the order picked, as their loads finish in any order. */
private final class Picked: @unchecked Sendable {
  private let lock = NSLock()
  private var items: [Attachment?]

  init(count: Int) {
    items = Array(repeating: nil, count: count)
  }

  func put(_ item: Attachment?, at place: Int) {
    lock.withLock { items[place] = item }
  }

  var all: [Attachment] { lock.withLock { items.compactMap { $0 } } }

  /** Whether any could not be loaded. */
  var missing: Bool { lock.withLock { items.contains { $0 == nil } } }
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
    var attachment: Attachment?
    var error: NSError?
    coordinator.coordinate(readingItemAt: url, options: [], error: &error) { readable in
      attachment = make(
        url: readable, name: url.lastPathComponent, owned: false, scoped: scoped ? url : nil)
    }
    if attachment == nil, scoped { url.stopAccessingSecurityScopedResource() }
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

  /** Copies `url` into a private folder of its own, under `name`. */
  static func copy(_ url: URL, name: String) -> Attachment? {
    let folder = copies.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let copy = folder.appendingPathComponent(name.replacingOccurrences(of: "/", with: "_"))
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
