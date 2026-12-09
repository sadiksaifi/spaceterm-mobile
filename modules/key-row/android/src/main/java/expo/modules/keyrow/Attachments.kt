package expo.modules.keyrow

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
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
 * A pick lives as long as the process that showed it, so an activity the system recreates while
 * the picker shows, as one it destroyed to free memory, still hands the result to where the pick
 * was bound: the result comes by its request code, through `delivered`, as the app's activity
 * starts afresh without its saved state, and with it what an activity result registry would
 * know. A result the system restores after it stopped the process finds no pick, which may be in
 * another Pane by then, and is dropped unread.
 */
object AttachmentPicker {
  private val reader = Executors.newSingleThreadExecutor { Thread(it, "SpaceTerm attachments") }
  private val main = Handler(Looper.getMainLooper())
  private val files = ActivityResultContracts.OpenMultipleDocuments()
  private val photos = ActivityResultContracts.PickMultipleVisualMedia()

  /**
   * Each pick whose picker shows, by its request code, until its result comes: touched on the main
   * thread. The codes stay below those an activity result registry hands out, from 65536.
   */
  private val outstanding = mutableMapOf<Int, Outstanding>()
  private class Outstanding(val parse: (Int, Intent?) -> List<Uri>, val picked: (List<Uri>) -> Unit)
  private var picks = 0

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
    // The application's, not the activity's, which may be gone by the time the result comes.
    val app = activity.applicationContext
    val picked = { uris: List<Uri> ->
      closed()
      if (uris.isNotEmpty()) {
        reader.execute {
          val attachments = uris.mapNotNull { open(app.contentResolver, it, app.cacheDir) }
          main.post { done(attachments, attachments.size < uris.size) }
        }
      }
    }
    val (intent, parse) = when (source) {
      AttachmentSource.FILES ->
        files.createIntent(activity, arrayOf("*/*")) to { code: Int, data: Intent? -> files.parseResult(code, data) }
      AttachmentSource.PHOTOS ->
        photos.createIntent(activity, PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) to
          { code: Int, data: Intent? -> photos.parseResult(code, data) }
    }
    val request = FIRST_REQUEST + picks++ % REQUESTS
    outstanding[request] = Outstanding(parse, picked)
    try {
      @Suppress("DEPRECATION")
      activity.startActivityForResult(intent, request)
    } catch (_: ActivityNotFoundException) {
      outstanding.remove(request)
      closed()
    }
  }

  /**
   * Takes the result an activity got for `request`, if a pick asked for it, and returns whether one
   * did. Call it on the main thread from each of the app's activities.
   */
  fun delivered(request: Int, resultCode: Int, data: Intent?): Boolean {
    val pick = outstanding.remove(request) ?: return false
    pick.picked(pick.parse(resultCode, data))
    return true
  }

  private const val FIRST_REQUEST = 0x5370
  private const val REQUESTS = 256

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
