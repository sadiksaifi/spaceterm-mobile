import ExpoDevice
import ExpoModulesCore
import UIKit

/// One `Machines` per process. A development reload makes a new module, and two `Machines` would
/// write the same Saved Connections file.
private let shared: Machines = {
  _ = keepConnectionsOutOfBackup()
  let service = "\(Bundle.main.bundleIdentifier ?? "spaceterm").pairing"
  return Machines(
    directory: connections.path,
    deviceName: deviceName(),
    secrets: KeychainSecretStore(service: service)
  )
}()

/// The one `Machines`, for the native views that use it directly, such as a Pane's terminal.
public var sharedMachines: Machines { shared }

/// Workspace edits run concurrently; libspaceterm runs one per Machine at a time.
private let edits = DispatchQueue(
  label: "libspaceterm.edits", qos: .userInitiated, attributes: .concurrent)

/// Directory reads wait up to ten seconds for a Machine, so they run off Expo's shared queue,
/// where one that stalls would hold up every other call.
private let reads = DispatchQueue(
  label: "libspaceterm.reads", qos: .userInitiated, attributes: .concurrent)

private let connections = FileManager.default
  .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
  .appendingPathComponent("connections", isDirectory: true)

/// Saved Connections are useless without their secrets, which never leave this device, so they stay
/// out of backups. Returns `false` when the directory can't be made or excluded.
private func keepConnectionsOutOfBackup() -> Bool {
  var directory = connections
  var values = URLResourceValues()
  values.isExcludedFromBackup = true
  do {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    try directory.setResourceValues(values)
    return true
  } catch {
    return false
  }
}

/// What Machines call this device: its model, such as "iPhone 17 Pro". iOS gives apps only a
/// generic "iPhone" for the name the person set, without an entitlement Apple must grant.
private func deviceName() -> String {
  #if targetEnvironment(simulator)
    // A simulator's model reads as "Simulator iOS"; its own name says which iPhone it plays.
    if let name = ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"], !name.isEmpty {
      return name
    }
  #endif
  return UIDevice.modelName
}

public class LibspacetermModule: Module {
  private var changes: Changes?
  private var joins = Set<String>()
  private let joinsLock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("Libspaceterm")

    Events("onChange")

    OnStartObserving {
      self.startListening()
    }

    OnStopObserving {
      self.stopListening()
    }

    OnDestroy {
      self.stopListening()
      self.endUnfinishedJoins()
    }

    Function("readInvitation") { (link: String) -> [String: Any] in
      switch shared.readInvitation(link: link) {
      case .invitation(let machine):
        return invited("invitation", machine)
      case .alreadyPaired(let machine):
        return invited("already-paired", machine)
      case .unusable:
        return ["kind": "unusable"]
      }
    }

    Function("join") { (link: String, networkAddress: String?) -> [String: Any] in
      // A pairing saves the Machine's name and address, which must not reach a backup.
      guard keepConnectionsOutOfBackup() else { return ["kind": "unavailable"] }
      do {
        let join = try shared.join(link: link, networkAddress: networkAddress)
        self.joinsLock.withLock { _ = self.joins.insert(join) }
        return ["kind": "joining", "join": join]
      } catch MachinesError.UnusableInvitation {
        return ["kind": "unusable"]
      } catch MachinesError.InvalidAddress {
        return ["kind": "invalid-address"]
      } catch {
        return ["kind": "unavailable"]
      }
    }

    Function("joinState") { (join: String) -> [String: Any] in
      switch shared.joinState(join: join) {
      case .reaching:
        return ["kind": "reaching"]
      case .comparing(let code):
        return ["kind": "comparing", "code": code]
      case .paired(let machineId):
        return ["kind": "paired", "machineId": machineId]
      case .paused:
        return ["kind": "paused"]
      case .declined:
        return ["kind": "declined"]
      case .unreachable:
        return ["kind": "unreachable"]
      case .full(let unfinished):
        return ["kind": "full", "unfinished": Int(unfinished)]
      }
    }

    Function("retryJoin") { (join: String) -> Bool in
      shared.retryJoin(join: join)
    }

    // iOS asks for Local Network access itself, the first time the app reaches a Machine.
    AsyncFunction("allowLocalNetwork") { () -> Bool in
      true
    }

    AsyncFunction("cancelJoin") { (join: String) in
      shared.cancelJoin(join: join)
    }

    AsyncFunction("stopUnfinishedPairings") { () -> Bool in
      shared.stopUnfinishedPairings()
    }

    Function("paired") { () -> [[String: Any]] in
      shared.paired().map { machine in
        [
          "id": machine.id,
          "name": machine.name,
          "address": machine.address,
          "connection": connection(machine.connection),
          "workspaces": machine.workspaces.map { $0.map(workspace) } as Any? ?? NSNull(),
        ]
      }
    }

    AsyncFunction("connect") { (machineId: String) -> Bool in
      (try? shared.connect(machineId: machineId)) != nil
    }

    AsyncFunction("disconnect") { (machineId: String) -> Bool in
      (try? shared.disconnect(machineId: machineId)) != nil
    }

    AsyncFunction("unpair") { (machineId: String) -> Bool in
      (try? shared.unpair(machineId: machineId)) != nil
    }

    // Each waits up to ten seconds for the Machine's answer, on a queue of its own: Expo's shared
    // queue would hold every other call of this module behind it.
    AsyncFunction("renameWorkspace") {
      (machineId: String, workspaceId: String, seen: String, name: String) -> Bool in
      shared.renameWorkspace(machineId: machineId, workspaceId: workspaceId, seen: seen, name: name)
    }.runOnQueue(edits)

    AsyncFunction("killWorkspace") { (machineId: String, workspaceId: String, seen: String) -> Bool in
      shared.killWorkspace(machineId: machineId, workspaceId: workspaceId, seen: seen)
    }.runOnQueue(edits)

    AsyncFunction("directoryHome") { (machineId: String) -> String? in
      shared.directoryHome(machineId: machineId)
    }.runOnQueue(reads)

    AsyncFunction("listDirectory") { (machineId: String, path: String) -> [String]? in
      shared.listDirectory(machineId: machineId, path: path)
    }.runOnQueue(reads)

    AsyncFunction("createWorkspace") {
      (machineId: String, path: String, name: String, createDirectory: Bool, again: Bool)
        -> [String: Any] in
      switch shared.createWorkspace(
        machineId: machineId, path: path, name: name, createDirectory: createDirectory,
        again: again)
      {
      case .created(let workspaceId): return ["kind": "created", "workspaceId": workspaceId]
      case .missingDirectory: return ["kind": "missing-directory"]
      case .failed: return ["kind": "failed"]
      }
    }.runOnQueue(edits)

    AsyncFunction("newTab") { (machineId: String, workspaceId: String, again: Bool) -> String? in
      shared.newTab(machineId: machineId, workspaceId: workspaceId, again: again)
    }.runOnQueue(edits)

    AsyncFunction("newPane") {
      (machineId: String, workspaceId: String, tabId: String, source: String, down: Bool, again: Bool)
        -> String? in
      shared.newPane(
        machineId: machineId, workspaceId: workspaceId, tabId: tabId, source: source, down: down,
        again: again)
    }.runOnQueue(edits)

    AsyncFunction("moveTab") {
      (machineId: String, workspaceId: String, tabId: String, beside: String, after: Bool) -> Bool
      in
      shared.moveTab(
        machineId: machineId, workspaceId: workspaceId, tabId: tabId, beside: beside, after: after)
    }.runOnQueue(edits)

    AsyncFunction("close") {
      (
        machineId: String, workspaceId: String, tabId: String, paneId: String?, seen: String,
        asked: Bool
      ) -> Bool in
      shared.close(
        machineId: machineId, workspaceId: workspaceId, tabId: tabId, paneId: paneId, seen: seen,
        asked: asked)
    }.runOnQueue(edits)

    // `nil` from a Machine that reads no previews.
    AsyncFunction("panePreviewWindows") {
      (machineId: String, targets: [PreviewAsk], columns: Int, rows: Int) -> [[String: Any]]? in
      switch shared.panePreviewWindows(
        machineId: machineId,
        targets: targets.map { PreviewTarget(pane: $0.pane, known: $0.known) },
        columns: UInt16(clamping: columns), rows: UInt16(clamping: rows)
      ) {
      case .read(let previews): previews.map(panePreview)
      case .unsupported: nil
      }
    }.runOnQueue(edits)

    AsyncFunction("worktreeContext") { (machineId: String, root: String) -> [String: Any]? in
      shared.worktreeContext(machineId: machineId, root: root).map { context in
        [
          "root": context.root,
          "local": context.local,
          "remote": context.remote,
          "checkedOut": context.checkedOut,
          "startFrom": context.startFrom as Any? ?? NSNull(),
          "template": context.template,
          "home": context.home,
        ]
      }
    }.runOnQueue(edits)

    Function("worktreeLocation") {
      (template: String, home: String, root: String, branch: String) -> String? in
      shared.worktreeLocation(template: template, home: home, root: root, branch: branch)
    }

    AsyncFunction("createWorktree") {
      (machineId: String, workspaceId: String, root: String, home: String, location: String,
        kind: String,
        name: String, base: String) -> [String: Any] in
      let branch: NewWorktreeBranch
      switch kind {
      case "existing": branch = .existing(name: name)
      case "remote": branch = .remote(remote: base, name: name)
      case "new-from-remote": branch = .new(name: name, base: base, baseIsRemote: true)
      default: branch = .new(name: name, base: base, baseIsRemote: false)
      }
      switch shared.createWorktree(
        machineId: machineId, workspaceId: workspaceId, root: root, home: home, location: location,
        branch: branch)
      {
      case .created(let workspace): return ["kind": "created", "workspaceId": workspace]
      case .invalidName: return ["kind": "invalid-name"]
      case .branchExists: return ["kind": "branch-exists"]
      case .notEmpty: return ["kind": "not-empty"]
      case .failed: return ["kind": "failed"]
      }
    }.runOnQueue(edits)

    AsyncFunction("checkWorktreeRemoval") {
      (machineId: String, root: String, path: String) -> [String: Any] in
      switch shared.checkWorktreeRemoval(machineId: machineId, root: root, path: path) {
      case .review(let review):
        return [
          "kind": "review",
          "boot": review.boot,
          "confirmation": review.confirmation,
          "changes": review.changes,
          "submodules": review.submodules,
          "workspaces": Int(review.workspaces),
          "sessions": Int(review.sessions),
        ]
      case .resumed(let removal): return ["kind": "resumed", "removal": removalAnswer(removal)]
      case .failed(let failure): return ["kind": "failed", "failure": removalFailure(failure)]
      }
    }.runOnQueue(edits)

    AsyncFunction("removeWorktree") {
      (machineId: String, root: String, path: String, boot: String, confirmation: String)
        -> [String: Any] in
      removalAnswer(
        shared.removeWorktree(
          machineId: machineId, root: root, path: path, boot: boot, confirmation: confirmation))
    }.runOnQueue(edits)
  }

  private func startListening() {
    guard changes == nil else { return }
    let listener = shared.changes()
    changes = listener
    let thread = Thread { [weak self] in
      while listener.next() {
        self?.sendEvent("onChange")
      }
    }
    thread.name = "libspaceterm-changes"
    thread.start()
    // A change before the subscription reached no one, so JavaScript reads everything once now.
    sendEvent("onChange")
  }

  /// A join this runtime started ends with it, so no pairing completes that nobody saw.
  private func endUnfinishedJoins() {
    let started = joinsLock.withLock {
      let started = joins
      joins.removeAll()
      return started
    }
    for join in started {
      switch shared.joinState(join: join) {
      case .reaching, .comparing, .paused:
        shared.cancelJoin(join: join)
      case .paired, .declined, .unreachable, .full:
        break
      }
    }
  }

  private func stopListening() {
    changes?.stop()
    changes = nil
  }
}

private func invited(_ kind: String, _ machine: InvitedMachine) -> [String: Any] {
  [
    "kind": kind,
    "machineId": machine.machineId,
    "machineName": machine.machineName,
    "address": machine.address,
  ]
}

private func workspace(_ workspace: WorkspaceSummary) -> [String: Any] {
  [
    "id": workspace.id,
    "name": workspace.name,
    "directory": workspace.directory,
    "branch": workspace.branch as Any? ?? NSNull(),
    "terminalSessions": Int(workspace.terminalSessions),
    "seen": workspace.seen,
    "tabs": workspace.tabs.map(tab),
    "worktree": workspace.worktree.map(worktree) as Any? ?? NSNull(),
    "group": workspace.group.map(group) as Any? ?? NSNull(),
    "missing": workspace.missing.map(missing) as Any? ?? NSNull(),
  ]
}

private func tab(_ tab: TabSummary) -> [String: Any] {
  [
    "id": tab.id,
    "name": tab.name,
    "panes": tab.panes.map(pane),
    "seen": tab.seen,
  ]
}

/// A Pane to read, with the stamp of the screen JavaScript holds of it.
private struct PreviewAsk: Record {
  @Field var pane = ""
  @Field var known: String? = nil
}

private func panePreview(_ preview: PanePreview) -> [String: Any] {
  switch preview.read {
  case .screen(let screen):
    ["pane": preview.pane, "read": "screen", "screen": paneScreen(screen)]
  case .unchanged: ["pane": preview.pane, "read": "unchanged"]
  case .unavailable: ["pane": preview.pane, "read": "unavailable"]
  case .notStarted: ["pane": preview.pane, "read": "not-started"]
  case .ended(let cause):
    // Absent where the Machine gave no cause.
    if let cause {
      ["pane": preview.pane, "read": "ended", "cause": sessionEnded(cause)]
    } else {
      ["pane": preview.pane, "read": "ended"]
    }
  }
}

/// What ended a Session, as JavaScript reads it.
private func sessionEnded(_ cause: SessionEnded) -> [String: Any] {
  switch cause {
  case .exited(let code): ["kind": "exited", "code": code]
  case .signaled: ["kind": "signaled"]
  case .endAllSessions: ["kind": "end-all-sessions"]
  }
}

private func paneScreen(_ screen: PaneScreen) -> [String: Any] {
  [
    "stamp": screen.stamp,
    "columns": Int(screen.columns),
    "rowCount": Int(screen.rowCount),
    "sourceColumns": Int(screen.sourceColumns),
    "sourceRows": Int(screen.sourceRows),
    "rows": screen.rows.map { $0.map(screenRun) },
    "colors": screenColors(screen.colors),
  ]
}

private func screenColors(_ colors: ScreenColors) -> [String: Any] {
  [
    "reversed": colors.reversed,
    "foreground": Int(colors.foreground),
    "background": Int(colors.background),
    "cursor": Int(colors.cursor),
    "cursorText": Int(colors.cursorText),
    "palette": colors.palette.map(Int.init),
    "foregroundOverridden": colors.foregroundOverridden,
    "backgroundOverridden": colors.backgroundOverridden,
    "cursorOverridden": colors.cursorOverridden,
    "paletteOverridden": colors.paletteOverridden.map(Int.init),
  ]
}

private func screenRun(_ run: ScreenRun) -> [String: Any] {
  [
    "text": run.text,
    "cells": run.cells.map(Int.init),
    "foreground": runColor(run.foreground),
    "background": runColor(run.background),
    "inverse": run.inverse,
    "bold": run.bold,
    "faint": run.faint,
    "italic": run.italic,
    "underline": run.underline.map(runUnderline) as Any? ?? NSNull(),
    "underlineColor": runColor(run.underlineColor),
    "overline": run.overline,
    "strikethrough": run.strikethrough,
  ]
}

private func runUnderline(_ underline: RunUnderline) -> String {
  switch underline {
  case .single: "single"
  case .double: "double"
  case .curly: "curly"
  case .dotted: "dotted"
  case .dashed: "dashed"
  }
}

/// `#rrggbb` as a string, a palette entry as its index, the terminal's own color as null.
private func runColor(_ color: RunColor?) -> Any {
  switch color {
  case .rgb(let hex): return hex
  case .palette(let index): return Int(index)
  case nil: return NSNull()
  }
}

private func pane(_ pane: PaneSummary) -> [String: Any] {
  [
    "id": pane.id,
    "name": pane.name,
    "source": pane.source as Any? ?? NSNull(),
    "side": side(pane.side),
    "running": pane.running,
    "progress": progress(pane.progress),
    "seen": pane.seen,
  ]
}

/// The work a Pane's program reports, null for none.
private func progress(_ progress: PaneProgress) -> Any {
  switch progress {
  case .none: return NSNull()
  case .busy(let percent): return ["kind": "busy", "percent": Int(percent)]
  case .indeterminate: return ["kind": "indeterminate"]
  case .error(let percent): return ["kind": "error", "percent": Int(percent)]
  case .paused(let percent): return ["kind": "paused", "percent": Int(percent)]
  }
}

private func side(_ side: PaneSide) -> String {
  switch side {
  case .right: return "right"
  case .down: return "down"
  case .left: return "left"
  case .up: return "up"
  }
}

private func worktree(_ worktree: WorktreeSummary) -> [String: Any] {
  ["root": worktree.root, "path": worktree.path, "name": worktree.name, "main": worktree.main]
}

private func group(_ group: GroupSummary) -> [String: Any] {
  ["id": group.id, "name": group.name, "namedAt": Double(group.namedAt)]
}

private func missing(_ missing: MissingDirectory) -> String {
  switch missing {
  case .worktree: return "worktree"
  case .directory: return "directory"
  }
}

private func connection(_ connection: Connection) -> String {
  switch connection {
  case .connected: return "connected"
  case .connecting: return "connecting"
  case .disconnected: return "disconnected"
  case .unavailable: return "unavailable"
  }
}

private func removalAnswer(_ removal: WorktreeRemoval) -> [String: Any] {
  switch removal {
  case .removed: return ["kind": "removed"]
  case .failed(let failure): return ["kind": "failed", "failure": removalFailure(failure)]
  }
}

private func removalFailure(_ failure: WorktreeRemovalFailure) -> String {
  switch failure {
  case .main: return "main"
  case .locked: return "locked"
  case .missing: return "missing"
  case .changed: return "changed"
  case .changedAfterClosing: return "changed-after-closing"
  case .interrupted: return "interrupted"
  case .unanswered: return "unanswered"
  case .failed: return "failed"
  }
}
