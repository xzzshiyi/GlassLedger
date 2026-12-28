import { Ledger } from "./ledger"

// name 参数和「设置 → 账本名称」都留空时使用这里的名称。
export const DEFAULT_NAME = "记账本"

// 显示偏好独立于账本，恢复 JSON 和改名都不会改变设备外观。
export type Appearance = "system" | "light" | "dark"
export type LargeStyle = "auto" | "chart" | "receipt"
const largeStyleKey = "GlassLedger.largeStyle.v1"
export function readLargeStyle(): LargeStyle {
  const value = Storage.get<string>(largeStyleKey)
  return value === "chart" || value === "receipt" ? value : "auto"
}
export function saveLargeStyle(value: LargeStyle) {
  if (!Storage.set(largeStyleKey, value)) throw Error("未能保存大号样式，请重试。")
}
const appearanceKey = "appearance.v1"
export function readAppearance(): Appearance {
  const value = Storage.get<string>(appearanceKey)
  return value === "light" || value === "dark" ? value : "system"
}
export function saveAppearance(value: Appearance) {
  if (!Storage.set(appearanceKey, value)) throw Error("未能保存外观，请重试。")
}

export type Row = {
  id: string, day: string, time: string, type: "in" | "out", cat: string,
  account: string, note: string, sum: number
}
export type Book = {
  format: string, rows: Row[], budgets: Record<string, number>,
  privateWidget: boolean, revision: number, displayName?: string
}

export const L = Ledger()

// Keep the same two ledger files; the new lock and rollback files never replace them.
export function bookStore() {
  const dir = FileManager.appGroupDocumentsDirectory + "/GlassLedger-v1"
  const files = [dir + "/book-a.json", dir + "/book-b.json"]
  const lockPath = dir + "/.write-lock"
  const ownerPath = lockPath + "/owner"
  const rollbackDir = dir + "/rollback"
  const busyMessage = "另一个记账实例正在保存，或上次异常退出保留了保护锁。请关闭所有记账窗口后再打开；如果仍有提示，先联系维护者核对，勿强行解除。"
  const recoveryMessage = "有一份账本无法读取。已保留两份文件，普通写入已停止。请先核对可用账本，再明确选择恢复。"
  let exclusiveVerified = false
  const token = () => Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2)
  function requireSafeDirectory(path: string, create = false) {
    if (!FileManager.existsSync(path) && create) {
      // Creating the enclosing data directory is NOT a lock. Concurrent
      // directory creation is fine; the exclusive lock below is separate.
      try { FileManager.createDirectorySync(path, true) }
      catch (error) { if (!FileManager.existsSync(path)) throw error }
    }
    if (!FileManager.isDirectorySync(path) || FileManager.isLinkSync(path))
      throw Error("账本目录不可安全访问，已停止操作。")
  }
  function exactEntry(path: string, child: string, item: string) {
    return item === child || item === path + "/" + child
  }

  // Scripting's native mkdir(false) must reject an existing destination.
  // Verify that behavior with an empty, isolated, uniquely created probe.
  // Independent device tests are also required before enabling this candidate.
  function verifyExclusiveCreation() {
    if (exclusiveVerified) return
    const path = dir + "/.mkdir-test-" + token()
    let created = false, passed = false
    try {
      FileManager.createDirectorySync(path, false)
      created = true
      requireSafeDirectory(path)
      let refused = false
      try { FileManager.createDirectorySync(path, false) }
      catch { refused = true }
      if (!refused || FileManager.readDirectorySync(path, false).length)
        throw Error("当前设备不支持安全的独占写入，账本保持只读。")
      passed = true
    } finally {
      // Remove only our freshly created, still empty, exact probe directory.
      if (created && FileManager.isDirectorySync(path) && !FileManager.isLinkSync(path)
        && FileManager.readDirectorySync(path, false).length === 0) {
        FileManager.removeSync(path)
      }
    }
    exclusiveVerified = passed
  }

  function withWriter<T>(work: (assertOwner: () => void, owner: string) => T): T {
    requireSafeDirectory(dir, true)
    verifyExclusiveCreation()
    // IMPORTANT: never check "exists" then write. A single exclusive mkdir
    // operation admits exactly one writer. Never remove a stale or foreign lock.
    try { FileManager.createDirectorySync(lockPath, false) }
    catch { throw Error(busyMessage) }
    const owner = token()
    // Failure before proving ownership leaves an intentional fail-closed lock.
    requireSafeDirectory(lockPath)
    if (FileManager.readDirectorySync(lockPath, false).length)
      throw Error(busyMessage)
    FileManager.writeAsStringSync(ownerPath, owner)
    function assertOwner() {
      requireSafeDirectory(lockPath)
      const entries = FileManager.readDirectorySync(lockPath, false)
      if (entries.length !== 1 || !exactEntry(lockPath, "owner", entries[0])
        || FileManager.isLinkSync(ownerPath) || !FileManager.isFileSync(ownerPath)
        || FileManager.readAsStringSync(ownerPath) !== owner)
        throw Error("账本写入保护的持有者已变化，操作停止。")
    }
    assertOwner()
    let saved = false
    try {
      const result = work(assertOwner, owner)
      saved = true
      return result
    } finally {
      // Only the known owner may clear its own directory, never an abandoned
      // lock. No timeout, force deletion, or automatic lock stealing.
      try {
        assertOwner()
        FileManager.removeSync(ownerPath)
        if (FileManager.readDirectorySync(lockPath, false).length)
          throw Error("保护目录含有未知文件")
        FileManager.removeSync(lockPath)
      } catch {
        throw Error(saved
          ? "账本已写入并核对成功，但保护锁未能安全释放。请关闭窗口、重新打开核对；不要重复提交或强行解除。"
          : "本次保存结果仍需核对，且保护锁未能安全释放。请关闭窗口、重新打开核对；不要重复提交或强行解除。")
      }
    }
  }

  function read() {
    let current: Book | undefined, slot = -1
    const damagedSlots: number[] = []
    if (FileManager.existsSync(dir)) requireSafeDirectory(dir)
    for (const [i, path] of files.entries()) {
      if (!FileManager.existsSync(path)) continue
      let candidate: Book
      try {
        if (!FileManager.isFileSync(path) || FileManager.isLinkSync(path))
          throw Error("非普通账本文件")
        candidate = L.validate(JSON.parse(FileManager.readAsStringSync(path)))
      } catch { damagedSlots.push(i); continue }
      // Both are valid, but there is no safe proof which equal-version book
      // is correct. Do not silently choose, merge, repair, or overwrite either.
      if (current && candidate.revision === current.revision
        && JSON.stringify(candidate) !== JSON.stringify(current)) {
        throw Error("两份账本版本相同但内容不一致。已停止写入并保留两份文件，需要先核对选择。")
      }
      if (!current || candidate.revision > current.revision) {
        current = candidate
        slot = i
      }
    }
    const damaged = damagedSlots.length > 0
    if (damaged && !current)
      throw Error("两份本地数据均无法读取，已停止写入。请解锁后重试并保留原文件。")
    const db: Book = current ?? L.fresh()
    return { db, slot, damaged, damagedSlots, repairable: damagedSlots.length === 1 && slot >= 0 }
  }

  type State = ReturnType<typeof read>
  function checkRevision(previous: State, revision: number) {
    if (!Number.isSafeInteger(revision) || previous.db.revision !== revision)
      throw Error("账本已更新，请重新打开后再操作。")
  }
  function ready(revision: number) {
    const previous = read()
    checkRevision(previous, revision)
    if (previous.damaged) throw Error(recoveryMessage)
    return previous
  }
  function commit(previous: State, data: Book, assertOwner: () => void) {
    const revision = previous.db.revision
    const next: Book = L.validate({ ...data, revision: revision + 1 })
    const body = JSON.stringify(next), path = files[previous.slot === 0 ? 1 : 0]
    assertOwner()
    const latest = read()
    if (latest.slot !== previous.slot || JSON.stringify(latest.db) !== JSON.stringify(previous.db)
      || JSON.stringify(latest.damagedSlots) !== JSON.stringify(previous.damagedSlots))
      throw Error("账本在保存前已经变动，已停止写入。")
    if (FileManager.existsSync(path) && (!FileManager.isFileSync(path) || FileManager.isLinkSync(path)))
      throw Error("目标账本文件类型异常，已停止写入。")
    FileManager.writeAsStringSync(path, body)
    // Alternate slot never destroys the currently selected valid revision.
    // A failed/uncertain readback is not a success: reload before any retry.
    if (FileManager.readAsStringSync(path) !== body)
      throw Error("写入核对失败，请重新打开账本检查，勿重复提交。")
    return next
  }

  async function write(data: Book, revision: number): Promise<number> {
    if (data.revision !== revision) throw Error("账本已更新，请重新打开后再操作。")
    return withWriter(assertOwner => {
      const previous = ready(revision)
      return commit(previous, data, assertOwner).revision
    })
  }

  type Snapshot = { id: string, time: number, book: Book }
  const snapshotPattern = /^rollback-r(\d{1,16})-(\d{1,16})-([a-z0-9-]{1,100})$/
  function snapshotFile(id: string) {
    if (!snapshotPattern.test(id)) throw Error("无法识别的本地回滚点")
    return rollbackDir + "/" + id + ".json"
  }
  function saveRollback(previous: Book, owner: string): Snapshot {
    requireSafeDirectory(rollbackDir, true)
    const time = Date.now(), id = "rollback-r" + previous.revision + "-" + time + "-" + owner
    const path = snapshotFile(id)
    if (FileManager.existsSync(path)) throw Error("回滚点名称冲突，未更改账本。")
    const body = JSON.stringify({ format: "GlassLedger-rollback-1", id, time, book: previous })
    FileManager.writeAsStringSync(path, body)
    if (FileManager.readAsStringSync(path) !== body || loadRollback(id).book.revision !== previous.revision)
      throw Error("独立回滚点校验失败，未更改账本。")
    return { id, time, book: previous }
  }
  function loadRollback(id: string): Snapshot {
    const path = snapshotFile(id)
    requireSafeDirectory(rollbackDir)
    if (!FileManager.isFileSync(path) || FileManager.isLinkSync(path))
      throw Error("回滚点不可读取")
    const value = JSON.parse(FileManager.readAsStringSync(path))
    const match = snapshotPattern.exec(id)
    if (!match || value?.format !== "GlassLedger-rollback-1" || value.id !== id
      || !Number.isSafeInteger(value.time) || value.time !== Number(match[2]))
      throw Error("回滚点校验失败")
    const book: Book = L.validate(value.book)
    if (book.revision !== Number(match[1])) throw Error("回滚点版本不匹配")
    return { id, time: value.time, book }
  }
  function readRollback(): Snapshot | null {
    if (!FileManager.existsSync(rollbackDir)) return null
    requireSafeDirectory(rollbackDir)
    const ids = FileManager.readDirectorySync(rollbackDir, false)
      .map(item => item.startsWith(rollbackDir + "/") ? item.slice(rollbackDir.length + 1) : item)
      .filter(item => item.endsWith(".json"))
      .map(item => item.slice(0, -5))
      .filter(id => snapshotPattern.test(id))
      .sort((a, b) => Number(snapshotPattern.exec(b)![2]) - Number(snapshotPattern.exec(a)![2]) || Number(snapshotPattern.exec(b)![1]) - Number(snapshotPattern.exec(a)![1]) || b.localeCompare(a))
    // Ignore unreadable incomplete snapshots, never remove or overwrite them.
    for (const id of ids) {
      try { return loadRollback(id) } catch { /* try the previous valid point */ }
    }
    return null
  }
  function restoredBook(previous: Book, incoming: Book): Book {
    const validated: Book = L.validate(incoming)
    // Import only ledger content. Keep the current device's display name and
    // privacy setting (including hidden-widget status), regardless of backup.
    return { ...previous, rows: validated.rows, budgets: validated.budgets }
  }
  function restoreLocked(previous: State, data: Book, assertOwner: () => void, owner: string) {
    const next = restoredBook(previous.db, data)
    L.validate({ ...next, revision: previous.db.revision + 1 })
    assertOwner()
    const snapshot = saveRollback(previous.db, owner)
    const db = commit(previous, next, assertOwner)
    return { db, revision: db.revision, rollbackId: snapshot.id }
  }
  async function restore(data: Book, revision: number) {
    return withWriter((assertOwner, owner) =>
      restoreLocked(ready(revision), data, assertOwner, owner))
  }
  async function rollback(id: string, revision: number) {
    return withWriter((assertOwner, owner) => {
      const previous = ready(revision)
      const snapshot = loadRollback(id)
      return restoreLocked(previous, snapshot.book, assertOwner, owner)
    })
  }
  async function recover(revision: number) {
    return withWriter((assertOwner, owner) => {
      const previous = read()
      checkRevision(previous, revision)
      if (!previous.repairable) throw Error("没有可安全自动恢复的单份损坏账本")
      const damagedPath = files[previous.damagedSlots[0]]
      if (!FileManager.isFileSync(damagedPath) || FileManager.isLinkSync(damagedPath))
        throw Error("损坏文件无法原样保存，已停止恢复。")
      // Before replacing the damaged slot, save its exact raw bytes. If any
      // step fails, the original is left untouched, even when JSON is invalid.
      assertOwner()
      const bytes = FileManager.readAsBytesSync(damagedPath)
      requireSafeDirectory(rollbackDir, true)
      const archive = rollbackDir + "/damaged-r" + revision + "-" + owner + ".bin"
      if (FileManager.existsSync(archive)) throw Error("损坏副本名称冲突，未更改账本。")
      FileManager.writeAsBytesSync(archive, bytes)
      const verify = FileManager.readAsBytesSync(archive)
      if (verify.length !== bytes.length || !verify.every((byte, i) => byte === bytes[i]))
        throw Error("损坏原件归档校验失败，未更改账本。")
      const point = saveRollback(previous.db, "recover-" + owner)
      const latestBytes = FileManager.readAsBytesSync(damagedPath)
      if (latestBytes.length !== bytes.length || !latestBytes.every((byte, i) => byte === bytes[i]))
        throw Error("损坏原件在恢复前变动，已停止写入。")
      const db = commit(previous, previous.db, assertOwner)
      return { db, revision: db.revision, rollbackId: point.id }
    })
  }

  return { read, write, restore, rollback, readRollback, recover }
}

