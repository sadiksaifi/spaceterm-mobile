package expo.modules.libspaceterm

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.annotation.RequiresApi
import expo.modules.interfaces.permissions.PermissionsStatus
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import uniffi.spaceterm_mobile.Changes
import uniffi.spaceterm_mobile.Connection
import uniffi.spaceterm_mobile.CreatedWorkspace
import uniffi.spaceterm_mobile.InvitationReading
import uniffi.spaceterm_mobile.InvitedMachine
import uniffi.spaceterm_mobile.JoinState
import uniffi.spaceterm_mobile.Machines
import uniffi.spaceterm_mobile.MachinesException
import uniffi.spaceterm_mobile.PairedMachine
import uniffi.spaceterm_mobile.NewWorktreeBranch
import uniffi.spaceterm_mobile.PanePreview
import uniffi.spaceterm_mobile.PaneScreen
import uniffi.spaceterm_mobile.PaneSide
import uniffi.spaceterm_mobile.PaneSummary
import uniffi.spaceterm_mobile.GroupSummary
import uniffi.spaceterm_mobile.MissingDirectory
import uniffi.spaceterm_mobile.PreviewRead
import uniffi.spaceterm_mobile.SessionEnded
import uniffi.spaceterm_mobile.PreviewTarget
import uniffi.spaceterm_mobile.PreviewWindows
import uniffi.spaceterm_mobile.RunColor
import uniffi.spaceterm_mobile.RunUnderline
import uniffi.spaceterm_mobile.ScreenColors
import uniffi.spaceterm_mobile.ScreenRun
import uniffi.spaceterm_mobile.TabSummary
import uniffi.spaceterm_mobile.WorkspaceSummary
import uniffi.spaceterm_mobile.WorktreeCreation
import uniffi.spaceterm_mobile.WorktreeRemoval
import uniffi.spaceterm_mobile.WorktreeRemovalCheck
import uniffi.spaceterm_mobile.WorktreeRemovalFailure
import uniffi.spaceterm_mobile.WorktreeSummary

class LibspacetermModule : Module() {
  private val changesLock = Any()
  private var changes: Changes? = null
  private val joins = mutableSetOf<String>()

  override fun definition() = ModuleDefinition {
    Name("Libspaceterm")
    Events("onChange")

    Function("readInvitation") { link: String ->
      when (val reading = machines().readInvitation(link)) {
        is InvitationReading.Invitation -> reading.machine.toMap("invitation")
        InvitationReading.Unusable -> mapOf("kind" to "unusable")
        is InvitationReading.AlreadyPaired -> reading.machine.toMap("already-paired")
      }
    }

    Function("join") { link: String, networkAddress: String? ->
      try {
        val join = machines().join(link, networkAddress)
        synchronized(joins) { joins.add(join) }
        mapOf("kind" to "joining", "join" to join)
      } catch (error: MachinesException) {
        val kind = when (error) {
          is MachinesException.UnusableInvitation -> "unusable"
          is MachinesException.InvalidAddress -> "invalid-address"
          else -> "unavailable"
        }
        mapOf("kind" to kind)
      }
    }

    Function("joinState") { join: String ->
      when (val state = machines().joinState(join)) {
        JoinState.Reaching -> mapOf("kind" to "reaching")
        is JoinState.Comparing -> mapOf("kind" to "comparing", "code" to state.code)
        is JoinState.Paired -> mapOf("kind" to "paired", "machineId" to state.machineId)
        JoinState.Paused -> mapOf("kind" to "paused")
        JoinState.Declined -> mapOf("kind" to "declined")
        JoinState.Unreachable -> mapOf("kind" to "unreachable")
        is JoinState.Full -> mapOf("kind" to "full", "unfinished" to state.unfinished.toInt())
      }
    }

    Function("paired") {
      machines().paired().map { it.toMap() }
    }

    Function("retryJoin") { join: String ->
      machines().retryJoin(join)
    }

    AsyncFunction("allowLocalNetwork") { promise: Promise ->
      // Android 17 refuses traffic to private addresses from an app that declares the permission
      // without holding it. An app that targets SDK 36 and leaves it undeclared is granted it, so the
      // app asks only when it declares it. A debug build declares it through React Native.
      val permissions = appContext.permissions
      when {
        Build.VERSION.SDK_INT < ANDROID_17 -> promise.resolve(true)
        permissions == null -> promise.resolve(false)
        !declaresLocalNetwork() -> promise.resolve(true)
        else -> permissions.askForPermissions(
          { result -> promise.resolve(result[LOCAL_NETWORK]?.status == PermissionsStatus.GRANTED) },
          LOCAL_NETWORK
        )
      }
    }

    AsyncFunction("cancelJoin") { join: String ->
      machines().cancelJoin(join)
    }

    AsyncFunction("stopUnfinishedPairings") { -> machines().stopUnfinishedPairings() }

    AsyncFunction("connect") { machineId: String ->
      changeMachine { connect(machineId) }
    }

    AsyncFunction("disconnect") { machineId: String ->
      changeMachine { disconnect(machineId) }
    }

    AsyncFunction("unpair") { machineId: String ->
      changeMachine { unpair(machineId) }
    }

    // Each waits up to ten seconds for the Machine's answer, on the IO dispatcher: Expo's shared
    // queue would hold every other call of this module behind it. libspaceterm runs one edit per
    // Machine at a time.
    AsyncFunction("renameWorkspace") Coroutine { machineId: String, workspaceId: String, seen: String, name: String ->
      withContext(Dispatchers.IO) { machines().renameWorkspace(machineId, workspaceId, seen, name) }
    }

    AsyncFunction("killWorkspace") Coroutine { machineId: String, workspaceId: String, seen: String ->
      withContext(Dispatchers.IO) { machines().killWorkspace(machineId, workspaceId, seen) }
    }

    AsyncFunction("directoryHome") Coroutine { machineId: String ->
      withContext(Dispatchers.IO) { machines().directoryHome(machineId) }
    }

    AsyncFunction("listDirectory") Coroutine { machineId: String, path: String ->
      withContext(Dispatchers.IO) { machines().listDirectory(machineId, path) }
    }

    AsyncFunction("createWorkspace") Coroutine { machineId: String, path: String, name: String, createDirectory: Boolean, again: Boolean ->
      withContext(Dispatchers.IO) {
        when (val created = machines().createWorkspace(machineId, path, name, createDirectory, again)) {
          is CreatedWorkspace.Created -> mapOf("kind" to "created", "workspaceId" to created.workspaceId)
          CreatedWorkspace.MissingDirectory -> mapOf("kind" to "missing-directory")
          CreatedWorkspace.Failed -> mapOf("kind" to "failed")
        }
      }
    }

    AsyncFunction("newTab") Coroutine { machineId: String, workspaceId: String, again: Boolean ->
      withContext(Dispatchers.IO) { machines().newTab(machineId, workspaceId, again) }
    }

    AsyncFunction("newPane") Coroutine { machineId: String, workspaceId: String, tabId: String, source: String, down: Boolean, again: Boolean ->
      withContext(Dispatchers.IO) { machines().newPane(machineId, workspaceId, tabId, source, down, again) }
    }

    AsyncFunction("moveTab") Coroutine { machineId: String, workspaceId: String, tabId: String, beside: String, after: Boolean ->
      withContext(Dispatchers.IO) { machines().moveTab(machineId, workspaceId, tabId, beside, after) }
    }

    AsyncFunction("close") Coroutine { machineId: String, workspaceId: String, tabId: String, paneId: String?, seen: String, asked: Boolean ->
      withContext(Dispatchers.IO) { machines().close(machineId, workspaceId, tabId, paneId, seen, asked) }
    }

    // `null` from a Machine that reads no previews.
    AsyncFunction("panePreviewWindows") Coroutine { machineId: String, targets: List<PreviewAsk>, columns: Int, rows: Int ->
      withContext(Dispatchers.IO) {
        val read = machines().panePreviewWindows(
          machineId,
          targets.map { PreviewTarget(it.pane, it.known) },
          columns.coerceIn(0, UShort.MAX_VALUE.toInt()).toUShort(),
          rows.coerceIn(0, UShort.MAX_VALUE.toInt()).toUShort()
        )
        when (read) {
          is PreviewWindows.Read -> read.previews.map { it.toMap() }
          is PreviewWindows.Unsupported -> null
        }
      }
    }

    AsyncFunction("worktreeContext") Coroutine { machineId: String, root: String ->
      withContext(Dispatchers.IO) {
        machines().worktreeContext(machineId, root)?.let { context ->
          mapOf(
            "root" to context.root,
            "local" to context.local,
            "remote" to context.remote,
            "checkedOut" to context.checkedOut,
            "startFrom" to context.startFrom,
            "template" to context.template,
            "home" to context.home
          )
        }
      }
    }

    Function("worktreeLocation") { template: String, home: String, root: String, branch: String ->
      machines().worktreeLocation(template, home, root, branch)
    }

    AsyncFunction("createWorktree") Coroutine { machineId: String, workspaceId: String, root: String, home: String, location: String, kind: String, name: String, base: String ->
      val branch = when (kind) {
        "existing" -> NewWorktreeBranch.Existing(name)
        "remote" -> NewWorktreeBranch.Remote(base, name)
        "new-from-remote" -> NewWorktreeBranch.New(name, base, true)
        else -> NewWorktreeBranch.New(name, base, false)
      }
      withContext(Dispatchers.IO) {
        when (val creation = machines().createWorktree(machineId, workspaceId, root, home, location, branch)) {
          is WorktreeCreation.Created -> mapOf("kind" to "created", "workspaceId" to creation.workspace)
          WorktreeCreation.InvalidName -> mapOf("kind" to "invalid-name")
          WorktreeCreation.BranchExists -> mapOf("kind" to "branch-exists")
          WorktreeCreation.NotEmpty -> mapOf("kind" to "not-empty")
          WorktreeCreation.Failed -> mapOf("kind" to "failed")
        }
      }
    }

    AsyncFunction("checkWorktreeRemoval") Coroutine { machineId: String, root: String, path: String ->
      withContext(Dispatchers.IO) {
        when (val check = machines().checkWorktreeRemoval(machineId, root, path)) {
          is WorktreeRemovalCheck.Review -> mapOf(
            "kind" to "review",
            "boot" to check.review.boot,
            "confirmation" to check.review.confirmation,
            "changes" to check.review.changes,
            "submodules" to check.review.submodules,
            "workspaces" to check.review.workspaces.toInt(),
            "sessions" to check.review.sessions.toInt(),
          )
          is WorktreeRemovalCheck.Resumed -> mapOf("kind" to "resumed", "removal" to removalAnswer(check.removal))
          is WorktreeRemovalCheck.Failed -> mapOf("kind" to "failed", "failure" to check.failure.toValue())
        }
      }
    }

    AsyncFunction("removeWorktree") Coroutine { machineId: String, root: String, path: String, boot: String, confirmation: String ->
      withContext(Dispatchers.IO) {
        removalAnswer(machines().removeWorktree(machineId, root, path, boot, confirmation))
      }
    }

    OnStartObserving("onChange") { startObserving() }
    OnStopObserving("onChange") { stopObserving() }
    OnDestroy {
      stopObserving()
      endUnfinishedJoins()
    }
  }

  private fun machines(): Machines {
    val context = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
    return sharedMachines(context)
  }

  /** Android 17 lists a permission it grants implicitly among the requested ones, flagged implicit. */
  @RequiresApi(ANDROID_17)
  private fun declaresLocalNetwork(): Boolean {
    val context = appContext.reactContext ?: return false
    val flags = PackageManager.PackageInfoFlags.of(PackageManager.GET_PERMISSIONS.toLong())
    val info = context.packageManager.getPackageInfo(context.packageName, flags)
    val index = info.requestedPermissions?.indexOf(LOCAL_NETWORK) ?: -1
    if (index < 0) return false
    return info.requestedPermissionsFlags!![index] and PackageInfo.REQUESTED_PERMISSION_IMPLICIT == 0
  }

  private inline fun changeMachine(change: Machines.() -> Unit): Boolean = try {
    machines().change()
    true
  } catch (_: MachinesException) {
    false
  }

  private fun startObserving() {
    synchronized(changesLock) {
      if (changes != null) return
      val listener = machines().changes()
      changes = listener
      thread(isDaemon = true, name = "Libspaceterm changes") {
        try {
          while (listener.next()) {
            synchronized(changesLock) {
              if (changes !== listener) return@thread
              sendEvent("onChange")
            }
          }
        } finally {
          synchronized(changesLock) {
            if (changes === listener) stopObserving()
          }
          listener.close()
        }
      }
      // A change before the subscription reached no one, so JavaScript reads everything once now.
      sendEvent("onChange")
    }
  }

  /** A join this runtime started ends with it, so no pairing completes that nobody saw. */
  private fun endUnfinishedJoins() {
    val started = synchronized(joins) { joins.toList().also { joins.clear() } }
    val machines = sharedMachinesOrNull() ?: return
    for (join in started) {
      when (machines.joinState(join)) {
        JoinState.Reaching, is JoinState.Comparing, JoinState.Paused -> machines.cancelJoin(join)
        is JoinState.Paired, JoinState.Declined, JoinState.Unreachable, is JoinState.Full -> Unit
      }
    }
  }

  private fun stopObserving() {
    synchronized(changesLock) {
      val listener = changes ?: return
      changes = null
      listener.stop()
    }
  }

  private companion object {
    const val ANDROID_17 = 37
    const val LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"
  }
}

// One `Machines` per process. A JS runtime reload creates another Expo module instance in the same
// process, and two `Machines` would write the same Saved Connections file.
private val machinesLock = Any()
private var processMachines: Machines? = null

private fun sharedMachinesOrNull(): Machines? = synchronized(machinesLock) { processMachines }

/** The one `Machines`, for the native views that use it directly, such as a Pane's terminal. */
fun sharedMachines(context: Context): Machines = synchronized(machinesLock) {
  processMachines?.let { return it }
  val directory = File(context.noBackupFilesDir, "connections")
  if (!directory.mkdirs() && !directory.isDirectory) throw MachinesException.Unavailable()
  val deviceName = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) {
    Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
  } else {
    null
  }
  Machines(
    directory.absolutePath,
    deviceName?.takeIf { it.isNotBlank() } ?: Build.MODEL,
    KeystoreSecretStore(context.applicationContext)
  ).also { processMachines = it }
}

private fun InvitedMachine.toMap(kind: String) = mapOf(
  "kind" to kind,
  "machineId" to machineId,
  "machineName" to machineName,
  "address" to address
)

private fun PairedMachine.toMap() = mapOf(
  "id" to id,
  "name" to name,
  "address" to address,
  "connection" to when (connection) {
    Connection.CONNECTED -> "connected"
    Connection.CONNECTING -> "connecting"
    Connection.DISCONNECTED -> "disconnected"
    Connection.UNAVAILABLE -> "unavailable"
  },
  "workspaces" to workspaces?.map { it.toMap() }
)

private fun WorkspaceSummary.toMap() = mapOf(
  "id" to id,
  "name" to name,
  "directory" to directory,
  "branch" to branch,
  "terminalSessions" to terminalSessions.toInt(),
  "seen" to seen,
  "tabs" to tabs.map { it.toMap() },
  "worktree" to worktree?.toMap(),
  "group" to group?.toMap(),
  "missing" to when (missing) {
    MissingDirectory.WORKTREE -> "worktree"
    MissingDirectory.DIRECTORY -> "directory"
    null -> null
  }
)

private fun TabSummary.toMap() = mapOf(
  "id" to id,
  "name" to name,
  "panes" to panes.map { it.toMap() },
  "seen" to seen
)

/** A Pane to read, with the stamp of the screen JavaScript holds of it. */
data class PreviewAsk(
  @Field val pane: String = "",
  @Field val known: String? = null
) : Record

private fun PanePreview.toMap(): Map<String, Any> = when (val read = read) {
  is PreviewRead.Screen -> mapOf("pane" to pane, "read" to "screen", "screen" to read.screen.toMap())
  PreviewRead.Unchanged -> mapOf("pane" to pane, "read" to "unchanged")
  PreviewRead.Unavailable -> mapOf("pane" to pane, "read" to "unavailable")
  PreviewRead.NotStarted -> mapOf("pane" to pane, "read" to "not-started")
  // Absent where the Machine gave no cause.
  is PreviewRead.Ended -> when (val cause = read.cause) {
    null -> mapOf("pane" to pane, "read" to "ended")
    else -> mapOf("pane" to pane, "read" to "ended", "cause" to cause.toMap())
  }
}

/** What ended a Session, as JavaScript reads it. */
private fun SessionEnded.toMap(): Map<String, Any> = when (this) {
  is SessionEnded.Exited -> mapOf("kind" to "exited", "code" to code.toLong())
  SessionEnded.Signaled -> mapOf("kind" to "signaled")
  SessionEnded.EndAllSessions -> mapOf("kind" to "end-all-sessions")
}

private fun PaneScreen.toMap() = mapOf(
  "stamp" to stamp,
  "columns" to columns.toInt(),
  "rowCount" to rowCount.toInt(),
  "sourceColumns" to sourceColumns.toInt(),
  "sourceRows" to sourceRows.toInt(),
  "rows" to rows.map { row -> row.map { it.toMap() } },
  "colors" to colors.toMap()
)

private fun ScreenColors.toMap() = mapOf(
  "reversed" to reversed,
  "foreground" to foreground.toInt(),
  "background" to background.toInt(),
  "cursor" to cursor.toInt(),
  "cursorText" to cursorText.toInt(),
  "palette" to palette.map { it.toInt() },
  "foregroundOverridden" to foregroundOverridden,
  "backgroundOverridden" to backgroundOverridden,
  "cursorOverridden" to cursorOverridden,
  "paletteOverridden" to paletteOverridden.map { it.toInt() }
)

private fun ScreenRun.toMap() = mapOf(
  "text" to text,
  "cells" to cells.map { it.toInt() },
  "foreground" to foreground?.toValue(),
  "background" to background?.toValue(),
  "inverse" to inverse,
  "bold" to bold,
  "faint" to faint,
  "italic" to italic,
  "underline" to when (underline) {
    RunUnderline.SINGLE -> "single"
    RunUnderline.DOUBLE -> "double"
    RunUnderline.CURLY -> "curly"
    RunUnderline.DOTTED -> "dotted"
    RunUnderline.DASHED -> "dashed"
    null -> null
  },
  "underlineColor" to underlineColor?.toValue(),
  "overline" to overline,
  "strikethrough" to strikethrough
)

/** `#rrggbb` as a string, a palette entry as its index. */
private fun RunColor.toValue(): Any = when (this) {
  is RunColor.Rgb -> hex
  is RunColor.Palette -> index.toInt()
}

private fun PaneSummary.toMap() = mapOf(
  "id" to id,
  "name" to name,
  "source" to source,
  "side" to when (side) {
    PaneSide.RIGHT -> "right"
    PaneSide.DOWN -> "down"
    PaneSide.LEFT -> "left"
    PaneSide.UP -> "up"
  },
  "running" to running,
  "seen" to seen
)

private fun WorktreeSummary.toMap() = mapOf(
  "root" to root,
  "path" to path,
  "name" to name,
  "main" to main
)

private fun GroupSummary.toMap() = mapOf(
  "id" to id,
  "name" to name,
  "namedAt" to namedAt.toDouble()
)

private fun removalAnswer(removal: WorktreeRemoval): Map<String, Any> = when (removal) {
  WorktreeRemoval.Removed -> mapOf("kind" to "removed")
  is WorktreeRemoval.Failed -> mapOf("kind" to "failed", "failure" to removal.failure.toValue())
}

private fun WorktreeRemovalFailure.toValue() = when (this) {
  WorktreeRemovalFailure.MAIN -> "main"
  WorktreeRemovalFailure.LOCKED -> "locked"
  WorktreeRemovalFailure.MISSING -> "missing"
  WorktreeRemovalFailure.CHANGED -> "changed"
  WorktreeRemovalFailure.CHANGED_AFTER_CLOSING -> "changed-after-closing"
  WorktreeRemovalFailure.INTERRUPTED -> "interrupted"
  WorktreeRemovalFailure.UNANSWERED -> "unanswered"
  WorktreeRemovalFailure.FAILED -> "failed"
}
