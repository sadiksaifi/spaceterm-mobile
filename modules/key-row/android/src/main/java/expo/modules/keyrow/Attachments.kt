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
 */
internal object AttachmentPicker {
  private val reader = Executors.newSingleThreadExecutor { Thread(it, "SpaceTerm attachments") }
  private val main = Handler(Looper.getMainLooper())
  private var picks = 0

  /** Shows the picker for `source` over `activity`, then gives `done` what was picked, if any. */
  fun pick(activity: Activity, source: AttachmentSource, done: (List<Attachment>) -> Unit) {
    val registry = (activity as? ComponentActivity)?.activityResultRegistry ?: return
    val resolver = activity.contentResolver
    val key = "spaceterm.attach.${picks++}"
    val picked = { uris: List<Uri> ->
      if (uris.isNotEmpty()) {
        reader.execute {
          val attachments = uris.mapNotNull { open(resolver, it, activity.cacheDir) }
          if (attachments.isNotEmpty()) main.post { done(attachments) }
        }
      }
    }
    when (source) {
      AttachmentSource.FILES -> {
        var launcher: androidx.activity.result.ActivityResultLauncher<Array<String>>? = null
        launcher = registry.register(key, ActivityResultContracts.OpenMultipleDocuments()) { uris ->
          launcher?.unregister()
          picked(uris)
        }
        launcher.launch(arrayOf("*/*"))
      }
      AttachmentSource.PHOTOS -> {
        var launcher: androidx.activity.result.ActivityResultLauncher<PickVisualMediaRequest>? = null
        launcher = registry.register(key, ActivityResultContracts.PickMultipleVisualMedia()) { uris ->
          launcher?.unregister()
          picked(uris)
        }
        launcher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
      }
    }
  }

  /** The picked file at `uri`, read in place, or from a copy where it cannot be read at an offset. */
  private fun open(resolver: ContentResolver, uri: Uri, cache: File): Attachment? = try {
    var name: String? = null
    var size: Long? = null
    resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
      if (it.moveToFirst()) {
        name = it.getString(0)
        size = if (it.isNull(1)) null else it.getLong(1)
      }
    }
    val shown = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment ?: "File"
    val descriptor = resolver.openFileDescriptor(uri, "r")
    if (descriptor != null && descriptor.statSize >= 0) {
      Attachment(shown, descriptor.statSize.toULong(), UriFile(descriptor, null))
    } else {
      // A stream, as some providers give, is copied so it can be read at any offset.
      descriptor?.close()
      val folder = File(cache, "Attachments/${UUID.randomUUID()}").apply { mkdirs() }
      val copy = File(folder, "file")
      resolver.openInputStream(uri)?.use { input -> copy.outputStream().use { input.copyTo(it) } }
        ?: throw IOException("unreadable")
      val copied = ParcelFileDescriptor.open(copy, ParcelFileDescriptor.MODE_READ_ONLY)
      Attachment(shown, (size ?: copy.length()).coerceAtLeast(0).toULong(), UriFile(copied, folder))
    }
  } catch (_: Exception) {
    null
  }
}

/** A picked file, read where the upload asks. A `folder` holding a copy goes with it. */
private class UriFile(private val descriptor: ParcelFileDescriptor, private val folder: File?) : AttachmentFile {
  private val channel = FileInputStream(descriptor.fileDescriptor).channel

  override fun read(offset: ULong, length: UInt): ByteArray = synchronized(this) {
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

  /** Once the upload lets the file go, its descriptor closes and its copy goes. */
  protected fun finalize() {
    try {
      channel.close()
      descriptor.close()
    } catch (_: IOException) {
    }
    folder?.deleteRecursively()
  }
}
