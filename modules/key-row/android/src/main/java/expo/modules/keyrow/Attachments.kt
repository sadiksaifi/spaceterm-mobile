package expo.modules.keyrow

import android.app.Activity
import android.content.ContentResolver
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.activity.ComponentActivity
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.Executors
import uniffi.spaceterm_mobile.Attachment
import uniffi.spaceterm_mobile.AttachmentException
import uniffi.spaceterm_mobile.AttachmentFile

/** The words of the key row's Attach button and its menu. */
data class AttachText(val attach: String = "", val chooseFiles: String = "", val photoLibrary: String = "")

/** Where the person picks files to attach from. */
enum class AttachmentSource { FILES, PHOTOS }

/**
 * Picks files to attach with the system's pickers: the documents picker or the photo picker,
 * several at a time, in the order picked. Photos come as they are stored, not converted. Each
 * picked file is read where it is, through the app's access to it.
 *
 * A pick lives as long as the activity that showed it. Its key is new to this process, so a
 * result the system restores for an activity it recreated, as after it stopped the process, is
 * never given to a later pick, which may be in another Pane: such a result is dropped unread.
 */
internal object AttachmentPicker {
  private val reader = Executors.newSingleThreadExecutor { Thread(it, "SpaceTerm attachments") }
  private val main = Handler(Looper.getMainLooper())

  /**
   * Shows the picker for `source` over `activity`. `closed` hears as it closes, then `done` hears
   * what was picked, if anything, and whether any of it could not be read.
   */
  fun pick(
    activity: Activity,
    source: AttachmentSource,
    closed: () -> Unit,
    done: (List<Attachment>, Boolean) -> Unit
  ) {
    val registry = (activity as? ComponentActivity)?.activityResultRegistry ?: return
    val resolver = activity.contentResolver
    val key = "spaceterm.attach.${UUID.randomUUID()}"
    val picked = { uris: List<Uri> ->
      closed()
      if (uris.isNotEmpty()) {
        reader.execute {
          val attachments = uris.mapNotNull { open(resolver, it, activity.cacheDir) }
          main.post { done(attachments, attachments.size < uris.size) }
        }
      }
    }
    when (source) {
      AttachmentSource.FILES -> {
        var launcher: androidx.activity.result.ActivityResultLauncher<Array<String>>? = null
        launcher = registry.register(key, ActivityResultContracts.OpenMultipleDocuments()) { uris ->
          unregister(launcher)
          picked(uris)
        }
        launcher.launch(arrayOf("*/*"))
      }
      AttachmentSource.PHOTOS -> {
        var launcher: androidx.activity.result.ActivityResultLauncher<PickVisualMediaRequest>? = null
        launcher = registry.register(key, ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
          unregister(launcher)
          picked(uris)
        }
        launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
      }
    }
  }

  /**
   * Frees `launcher`'s key once its result is dispatched: the registry forgets a launched key only
   * after the callback returns, and would keep its request code in saved state for good.
   */
  private fun unregister(launcher: androidx.activity.result.ActivityResultLauncher<*>?) {
    main.post { launcher?.unregister() }
  }

  /** The picked file at `uri`, read in place, or from a copy where it cannot be read at an offset. */
  private fun open(resolver: ContentResolver, uri: Uri, cache: File): Attachment? {
    var name: String? = null
    try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
        if (it.moveToFirst()) name = it.getString(0)
      }
    } catch (_: Exception) {
    }
    val shown = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment ?: "File"
    // A provider that gives part of a file, or a pipe, has no descriptor to read at an offset.
    val descriptor = try {
      resolver.openFileDescriptor(uri, "r")
    } catch (_: Exception) {
      null
    }
    if (descriptor != null && descriptor.statSize >= 0) {
      return Attachment(shown, descriptor.statSize.toULong(), UriFile(descriptor, null))
    }
    descriptor?.close()
    // A stream is copied so it can be read at any offset, and its size is what was copied.
    val folder = File(cache, "Attachments/${UUID.randomUUID()}")
    return try {
      folder.mkdirs()
      val copy = File(folder, "file")
      resolver.openInputStream(uri)?.use { input -> copy.outputStream().use { input.copyTo(it) } }
        ?: throw IOException("unreadable")
      val copied = ParcelFileDescriptor.open(copy, ParcelFileDescriptor.MODE_READ_ONLY)
      Attachment(shown, copy.length().toULong(), UriFile(copied, folder))
    } catch (_: Exception) {
      folder.deleteRecursively()
      null
    }
  }
}

/** A picked file, read where the upload asks. A `folder` holding a copy goes with it. */
private class UriFile(private val descriptor: ParcelFileDescriptor, private val folder: File?) : AttachmentFile {
  private val channel = FileInputStream(descriptor.fileDescriptor).channel
  private var released = false

  override fun read(offset: ULong, length: UInt): ByteArray = synchronized(this) {
    if (released) throw AttachmentException.Unreadable()
    try {
      val buffer = ByteBuffer.allocate(length.toInt())
      var at = offset.toLong()
      while (buffer.hasRemaining()) {
        val read = channel.read(buffer, at)
        if (read < 0) break
        at += read
      }
      buffer.array().copyOf(buffer.position())
    } catch (_: IOException) {
      throw AttachmentException.Unreadable()
    }
  }

  override fun size(): ULong = synchronized(this) {
    if (released) throw AttachmentException.Unreadable()
    try {
      channel.size().toULong()
    } catch (_: IOException) {
      throw AttachmentException.Unreadable()
    }
  }

  /** The upload is done with the file: its descriptor closes and its copy goes. */
  override fun release() = synchronized(this) {
    if (released) return
    released = true
    try {
      channel.close()
      descriptor.close()
    } catch (_: IOException) {
    }
    folder?.deleteRecursively()
    Unit
  }
}
