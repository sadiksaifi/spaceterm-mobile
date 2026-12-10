package expo.modules.keyrow

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import uniffi.spaceterm_mobile.Attachment
import uniffi.spaceterm_mobile.AttachmentException
import uniffi.spaceterm_mobile.AttachmentFile
import uniffi.spaceterm_mobile.AttachmentPick

/** The words of the key row's Attach button and its menu. */
data class AttachText(val attach: String = "", val chooseFiles: String = "", val photoLibrary: String = "")

/** Where the person picks files to attach from. */
enum class AttachmentSource { FILES, PHOTOS }

/**
 * Picks files to attach with the system's pickers: the documents picker or the photo picker,
 * several at a time, in the order picked where the picker keeps it: a photo picker too old to
 * number what is tapped returns its own order. Photos come as they are stored, not converted.
 * Each picked file is read where it is, through the app's access to it.
 *
 * A pick lives as long as the process that showed it, so an activity the system recreates while
 * the picker shows, as one it destroyed to free memory, still hands the result to where the pick
 * was bound: the result comes by its request code, through `delivered`, as the app's activity
 * starts afresh without its saved state, and with it what an activity result registry would
 * know. A result the system restores after it stopped the process finds no pick, which may be in
 * another Pane by then, and is dropped unread.
 */
object AttachmentPicker {
  // One thread for each pick being read, so one a slow provider holds up keeps no other waiting.
  private val reader = Executors.newCachedThreadPool { Thread(it, "SpaceTerm attachments") }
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
   * Shows the picker for `source` over `activity`. `closed` hears as it closes. `pick` hears that
   * the person picked something as the picker returns it, then gets the files once they are read,
   * with whether any could not be; it hears nothing when the person cancelled.
   */
  fun pick(activity: Activity, source: AttachmentSource, closed: () -> Unit, pick: AttachmentPick) {
    // The application's, not the activity's, which may be gone by the time the result comes.
    val app = activity.applicationContext
    val picked = { uris: List<Uri> ->
      closed()
      if (uris.isNotEmpty()) {
        // Cancel reaches it from here, however long the provider takes.
        pick.selected()
        val reads = Reads(pick, uris.size)
        reader.execute {
          for (uri in uris) {
            if (reads.stopped) break
            // One that cannot be read fails the whole pick, so the rest are not waited for.
            reads.add(open(app.contentResolver, uri, copies(app.cacheDir), reads) ?: break)
          }
          main.post { reads.deliver() }
        }
      }
    }
    val (intent, parse) = when (source) {
      AttachmentSource.FILES ->
        files.createIntent(activity, arrayOf("*/*")) to { code: Int, data: Intent? -> files.parseResult(code, data) }
      AttachmentSource.PHOTOS ->
        photos.createIntent(
          activity,
          PickVisualMediaRequest.Builder()
            .setMediaType(ActivityResultContracts.PickVisualMedia.ImageAndVideo)
            .setOrderedSelection(true)
            .build(),
        ) to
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

  private const val COPY_CHUNK = 256 * 1024
  private const val FIRST_REQUEST = 0x5370
  private const val REQUESTS = 256

  /** This process's folder for copies, under the app's cache. */
  private val own = UUID.randomUUID().toString()
  private var swept = false

  private fun copies(cache: File) = File(cache, "Attachments/$own")

  /**
   * Clears the copies an earlier process left, as one stopped mid-upload, once in this process.
   * Call it on the main thread.
   */
  fun sweep(cache: File) {
    if (swept) return
    swept = true
    reader.execute {
      File(cache, "Attachments").listFiles()?.filter { it.name != own }?.forEach { it.deleteRecursively() }
    }
  }

  /**
   * The picked file at `uri`, read in place, or from a copy in a folder of its own under `copies`
   * where it cannot be read at an offset. Its reads stop, and a copy goes, once `reads` stopped.
   */
  private fun open(resolver: ContentResolver, uri: Uri, copies: File, reads: Reads): Attachment? {
    var name: String? = null
    try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null, reads.signal)?.use {
        if (it.moveToFirst()) name = it.getString(0)
      }
    } catch (_: Exception) {
    }
    val shown = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment ?: "File"
    // A provider that gives part of a file, or a pipe, has no descriptor to read at an offset.
    val descriptor = try {
      resolver.openFileDescriptor(uri, "r", reads.signal)
    } catch (_: Exception) {
      null
    }
    if (descriptor != null && descriptor.statSize >= 0) {
      return Attachment(shown, descriptor.statSize.toULong(), UriFile(descriptor, null))
    }
    descriptor?.close()
    // A stream is copied so it can be read at any offset, and its size is what was copied.
    val folder = File(copies, UUID.randomUUID().toString())
    return try {
      folder.mkdirs()
      val copy = File(folder, "file")
      resolver.openAssetFileDescriptor(uri, "r", reads.signal)?.createInputStream()?.use { input ->
        reads.reading(input)
        copy.outputStream().use { output ->
          val buffer = ByteArray(COPY_CHUNK)
          while (true) {
            if (reads.stopped) throw IOException("cancelled")
            val read = input.read(buffer)
            if (read < 0 || reads.stopped) break
            output.write(buffer, 0, read)
          }
        }
        if (reads.stopped) throw IOException("cancelled")
      } ?: throw IOException("unreadable")
      val copied = ParcelFileDescriptor.open(copy, ParcelFileDescriptor.MODE_READ_ONLY)
      Attachment(shown, copy.length().toULong(), UriFile(copied, folder))
    } catch (_: Exception) {
      folder.deleteRecursively()
      null
    }
  }
}

/**
 * The reads of one pick's `count` files. Once Cancel ends the pick, which it is asked a few times
 * a second, they stop: the provider is told, a blocked stream is closed so its read returns, and
 * what was read goes to `attach` at once, which lets it go. What is read after that is let go as
 * it comes. `attach` hears once.
 */
private class Reads(private val pick: AttachmentPick, private val count: Int) {
  val signal = CancellationSignal()
  private val read = mutableListOf<Attachment>()
  private var delivered = false
  @Volatile private var stream: InputStream? = null
  private val main = Handler(Looper.getMainLooper())

  init {
    main.postDelayed(::watch, WATCH_EVERY)
  }

  val stopped: Boolean get() = signal.isCanceled

  /** `input` is the stream a copy reads now. */
  fun reading(input: InputStream) {
    stream = input
    if (stopped) close()
  }

  fun add(attachment: Attachment) {
    val late = synchronized(this) {
      if (!delivered) read += attachment
      delivered
    }
    if (late) attachment.file.release()
  }

  /** Hands `attach` what was read, once. Call it on the main thread. */
  fun deliver() {
    val files = synchronized(this) {
      if (delivered) return
      delivered = true
      read.toList()
    }
    pick.attach(files, files.size < count)
  }

  private fun watch() {
    if (synchronized(this) { delivered }) return
    if (!pick.cancelled()) {
      main.postDelayed(::watch, WATCH_EVERY)
      return
    }
    signal.cancel()
    close()
    deliver()
  }

  private fun close() {
    try {
      stream?.close()
    } catch (_: IOException) {
    }
  }

  private companion object {
    const val WATCH_EVERY = 250L
  }
}

/**
 * A picked file, read where the upload asks. A `folder` holding a copy goes with it. Releasing it
 * returns at once: its copy goes, and it closes on a thread of its own, as closing waits for a read
 * a provider holds up, which then returns.
 */
private class UriFile(private val descriptor: ParcelFileDescriptor, private val folder: File?) : AttachmentFile {
  private val channel = FileInputStream(descriptor.fileDescriptor).channel
  private val released = AtomicBoolean(false)

  // Reads at an offset leave the channel's position alone, so they need no lock.
  override fun read(offset: ULong, length: UInt): ByteArray {
    if (released.get()) throw AttachmentException.Unreadable()
    try {
      val buffer = ByteBuffer.allocate(length.toInt())
      var at = offset.toLong()
      while (buffer.hasRemaining()) {
        val read = channel.read(buffer, at)
        if (read < 0) break
        at += read
      }
      return buffer.array().copyOf(buffer.position())
    } catch (_: IOException) {
      throw AttachmentException.Unreadable()
    }
  }

  override fun size(): ULong {
    if (released.get()) throw AttachmentException.Unreadable()
    try {
      return channel.size().toULong()
    } catch (_: IOException) {
      throw AttachmentException.Unreadable()
    }
  }

  /** The upload is done with the file: its copy goes and its descriptor closes. */
  override fun release() {
    if (released.getAndSet(true)) return
    folder?.deleteRecursively()
    closer.execute {
      try {
        channel.close()
        descriptor.close()
      } catch (_: IOException) {
      }
    }
  }

  private companion object {
    val closer = Executors.newCachedThreadPool { Thread(it, "SpaceTerm attachment close") }
  }
}
