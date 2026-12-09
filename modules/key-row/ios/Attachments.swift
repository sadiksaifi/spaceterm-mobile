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
 * at a time, in the order picked. Photos come as they are stored, not converted. Each picked file
 * is a private copy until its upload lets it go. `done` hears once the picker closes, with nothing
 * when the person cancelled.
 */
@MainActor
final class AttachmentPicker: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
  private let done: ([Attachment]) -> Void

  init(done: @escaping ([Attachment]) -> Void) {
    self.done = done
  }

  /** The picker for `source`, to present. It holds this picker until it finishes. */
  func controller(for source: AttachmentSource) -> UIViewController {
    let controller: UIViewController
    switch source {
    case .files:
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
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
    done([])
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    // Copies the picker made for this app alone, which go with their attachment.
    done(urls.compactMap { FileAttachment.make(url: $0, name: $0.lastPathComponent, owned: true) })
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    let done = self.done
    guard !results.isEmpty else { return done([]) }
    let picked = Picked(count: results.count)
    let group = DispatchGroup()
    for (place, result) in results.enumerated() {
      let provider = result.itemProvider
      guard let type = Self.storedType(of: provider) else { continue }
      group.enter()
      // The file goes once this returns, so it is copied first.
      provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
        defer { group.leave() }
        guard let url else { return }
        let ext = url.pathExtension.isEmpty
          ? UTType(type)?.preferredFilenameExtension ?? "" : url.pathExtension
        let stem = provider.suggestedName ?? url.deletingPathExtension().lastPathComponent
        let name = ext.isEmpty ? stem : "\(stem).\(ext)"
        picked.put(FileAttachment.copy(url, name: name), at: place)
      }
    }
    group.notify(queue: .main) { done(picked.all) }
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
}

/** A picked file this app holds a copy of, read where the upload asks. */
final class FileAttachment: AttachmentFile, @unchecked Sendable {
  private let handle: FileHandle
  /** The folder that holds the copy, removed once nothing reads it. */
  private let folder: URL?
  private let lock = NSLock()

  private init(handle: FileHandle, folder: URL?) {
    self.handle = handle
    self.folder = folder
  }

  deinit {
    try? handle.close()
    if let folder { try? FileManager.default.removeItem(at: folder) }
  }

  func read(offset: UInt64, length: UInt32) throws -> Data {
    try lock.withLock {
      do {
        try handle.seek(toOffset: offset)
        return try handle.read(upToCount: Int(length)) ?? Data()
      } catch {
        throw AttachmentError.Unreadable
      }
    }
  }

  /** Copies `url` into a private folder of its own, under `name`. */
  static func copy(_ url: URL, name: String) -> Attachment? {
    let folder = FileManager.default.temporaryDirectory
      .appendingPathComponent("Attachments", isDirectory: true)
      .appendingPathComponent(UUID().uuidString, isDirectory: true)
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

  /** Reads `url`. An `owned` copy is removed, with its own `folder` if any, once nothing reads it. */
  static func make(url: URL, name: String, owned: Bool, folder: URL? = nil) -> Attachment? {
    let remove = owned ? (folder ?? url) : nil
    guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      let handle = try? FileHandle(forReadingFrom: url)
    else {
      if let remove { try? FileManager.default.removeItem(at: remove) }
      return nil
    }
    let file = FileAttachment(handle: handle, folder: remove)
    return Attachment(name: name, size: UInt64(size), file: file)
  }
}
