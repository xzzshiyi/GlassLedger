import { EnvironmentValuesReader, Intent, Navigation, Script, useEffect, useState, WebView, Widget } from "scripting"
import type { DynamicTypeSize } from "scripting"
import { bookStore, DEFAULT_NAME, L, readAppearance, saveAppearance, readLargeStyle, saveLargeStyle } from "./book"
import type { Appearance, Book, LargeStyle } from "./book"
import { cleanName, launchOptions, calendarPreference } from "./ledger"
import { sampleBook } from "./sample"

type ExportReceipt = { revision: number, time: number }
const receiptKey = "GlassLedger.lastJSONExport.v1"

const featureKey = "GlassLedger.features.v1"
// Only the generated standalone preview has its own private preferences.
// A sample launched inside the real script must never touch real settings.
const previewPreferences = false
type Features = Record<string, boolean>
function readFeatures(): Features {
  const value = Storage.get<Features>(featureKey)
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([k,v]) =>
    /^[a-z][a-zA-Z]{0,31}$/.test(k) && typeof v === "boolean"))
}

const calendarKey = "GlassLedger.calendarPalette.v1"
function readCalendarPreference() {
  try { return calendarPreference(Storage.get(calendarKey)) }
  catch { console.log("暂时无法读取日历配色"); return null }
}

type Request = { op: "save", revision: number, data: Book }
  | { op: "widgetRefresh", revision: number, override: string }
  | { op: "restore", revision: number, data: Book }
  | { op: "backup" | "csv" | "rollbackInfo", revision: number }
  | { op: "rollback", revision: number, rollbackId: string }
  | { op: "recover", revision: number }
  | { op: "import" }
  | { op: "feature", key: string, value: boolean }
  | { op: "calendarPalette", value: unknown }
  | { op: "close" }
  | { op: "appearance", value: Appearance }
  | { op: "largeStyle", value: LargeStyle }

type RollbackSnapshot = { id: string, time: number, book: Book }
type RollbackInfo = { id: string, time: number, revision: number, rows: number }

function rollbackInfo(snapshot: RollbackSnapshot | null): RollbackInfo | null {
  if (!snapshot) return null
  if (typeof snapshot.id !== "string" || !snapshot.id || !Number.isFinite(snapshot.time)) throw Error("恢复前快照信息无效。")
  const book: Book = L.validate(snapshot.book)
  return { id: snapshot.id, time: snapshot.time, revision: book.revision, rows: book.rows.length }
}

// Restoring a backup replaces transactions and budgets, never the device's
// current privacy setting or the current book's display name.
function restorePreview(current: Book, incoming: Book, nextRevision: number): Book {
  const source: Book = L.validate(incoming)
  return L.validate(JSON.parse(JSON.stringify({
    ...current, rows: source.rows, budgets: source.budgets, revision: nextRevision
  })))
}

function inlineJSON(data: unknown) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
}
// Script metadata is the installed project's version, not the host app's.
function installedScriptVersion(): string | null {
  try {
    const value = Script.metadata?.version
    if (typeof value !== "string") return null
    const version = value.trim()
    return version && version.length <= 64 ? version : null
  } catch { return null }
}
function buildHTML(payload: unknown) {
  const read = (file: string) => FileManager.readAsStringSync(Script.directory + "/" + file)
  const code = read("ledger.js").replace(/^export\s*\{[^}]*\}\s*$/m, "")
  return read("screen.html")
    .replace("/*@style*/", () => read("style.css"))
    .replace("/*@model*/", () => code)
    .replace("/*@payload*/", () => inlineJSON(payload))
}

async function pickBackup() {
  const [path] = await DocumentPicker.pickFiles({ types: ["public.json"] })
  if (!path) return {}
  try {
    if ((await FileManager.stat(path)).size > 25000000) throw Error("请选择 25 MB 以内的 JSON 文件")
    const raw = await FileManager.readAsString(path)
    try { return { book: L.validate(JSON.parse(raw.replace(/^\ufeff/, ""))) } }
    catch { throw Error("无法识别这份 JSON 备份，原账本未更改。") }
  } finally { DocumentPicker.stopAcessingSecurityScopedResources() }
}
async function exportBook(db: Book, name: string, csv: boolean) {
  const safe = name.replace(/[\\/:*?"<>|]/g, "_")
  const file = safe + (csv ? "-明细-" : "-备份-") + L.date() + "-r" + db.revision + (csv ? ".csv" : ".json")
  const data = Data.fromString(csv ? L.csv(db) : JSON.stringify(db))
  if (!data) throw Error("无法生成文件")
  const paths = await DocumentPicker.exportFiles({ files: [{ data, name: file }] })
  return { sent: !!paths?.length }
}

async function run() {
  const query = Script.queryParameters ?? {}
  const preview = query.preview === "sample" || query.preview === "empty"
  // Sample previews must not pick up real shortcut drafts or widget parameters.
  const input = preview ? undefined : Intent.shortcutParameter
  const opts = launchOptions(query, input?.type === "fileURL" ? undefined : input?.value, preview ? "" : Script.widgetParameter, DEFAULT_NAME)
  const store = preview ? null : bookStore()
  const state = store ? store.read() : { db: query.preview === "sample" ? sampleBook(L) : L.fresh(), damaged: false, repairable: false }
  let current: Book = state.db
  let damaged = state.damaged, repairable = state.repairable
  const readOnlyMessage = "本机账本状态需要核对，普通写入已停止。请重新打开检查，仅在确认可安全恢复时选择本机恢复。"
  let memoryRollback: RollbackSnapshot | null = null, previewSequence = 0
  const name = () => opts.override || cleanName(current.displayName) || DEFAULT_NAME

  async function readRollbackInfo(): Promise<RollbackInfo | null> {
    return rollbackInfo(store ? await store.readRollback() : memoryRollback)
  }
  // Only a user-confirmed dedicated request may replace a damaged local slot.
  // The writer performs original-byte archive + valid rollback point verification.
  async function recoverLocal(revision: number) {
    if (!store) throw Error("预览不恢复本机账本。")
    if (!damaged || !repairable) throw Error("当前没有可安全恢复的单份损坏账本，请重新打开检查。")
    const before = current
    const result = await store.recover(revision)
    const next: Book = L.validate(result.db)
    if (result.revision !== revision + 1 || JSON.stringify(next) !== JSON.stringify({ ...before, revision: revision + 1 })) {
      throw Error("本机恢复回执无法核对，请重新打开账本，不要重复恢复。")
    }
    current = next
    damaged = false; repairable = false
    try { Widget.reloadAll() } catch { /* 系统随后刷新。 */ }
    let recovery: RollbackInfo | null = null, recoveryUnavailable = false
    try { recovery = await readRollbackInfo() }
    catch { recoveryUnavailable = true }
    return { db: current, damaged, repairable, recovery, recoveryUnavailable }
  }

  async function restoreLocal(q: Extract<Request, {op:"restore"|"rollback"}>) {
    if (q.op === "rollback" && (typeof q.rollbackId !== "string" || !q.rollbackId)) {
      throw Error("无法识别恢复前快照。")
    }
    const previous = current
    let next: Book
    if (store) {
      // The store owns the single writer guard. It checks the current revision,
      // verifies an independent recovery snapshot, and only then publishes.
      const result = q.op === "restore"
        ? await store.restore(L.validate(q.data), q.revision)
        : await store.rollback(q.rollbackId, q.revision)
      next = L.validate(result.db)
      if (next.revision !== q.revision + 1) throw Error("恢复回执无法核对，请重新打开账本。")
    } else {
      // Same state transitions on synthetic data, no filesystem or Storage.
      const source = q.op === "restore" ? q.data : memoryRollback?.id === q.rollbackId ? memoryRollback.book : null
      if (!source) throw Error("恢复前快照已变化，请重新查看。")
      next = restorePreview(previous, source, q.revision + 1)
      memoryRollback = {
        id: "preview-" + (++previewSequence), time: Date.now(),
        book: JSON.parse(JSON.stringify(previous))
      }
    }
    if (next.privateWidget !== previous.privateWidget || next.displayName !== previous.displayName) {
      throw Error("恢复回执中的隐私或名称无法核对，请重新打开账本。")
    }
    current = next
    if (store) { try { Widget.reloadAll() } catch { /* 系统随后刷新。 */ } }
    // The ledger is already committed here. A snapshot-list read failure should
    // not misreport the successful restore as a failed write.
    let recovery: RollbackInfo | null = null, recoveryUnavailable = false
    try { recovery = await readRollbackInfo() }
    catch { recoveryUnavailable = true }
    return { db: current, recovery, recoveryUnavailable }
  }
  const web = new WebViewController({ ephemeral: true, settings: { bounces: false, allowsLinkPreview: false } })
  let appearance: Appearance = "system"
  if (!preview || previewPreferences) {
    try { appearance = readAppearance() } catch { console.log("暂时无法读取界面外观") }
  }
  let updateAppearance: ((value: Appearance) => void) | undefined
  let dismiss: (() => void) | undefined
  function LedgerView({ ledgerMode: mode, readingSize: size, raisedContrast: contrast }: {
    ledgerMode: Appearance, readingSize: DynamicTypeSize, raisedContrast: boolean
  }) {
    useEffect(() => {
      const args = inlineJSON({ size, contrast })
      web.evaluateJavaScript("window.applyReadingPreferences(" + args + ");return true")
        .catch(() => console.log("未能更新文字尺寸"))
    }, [size, contrast])
    return <WebView controller={web} preferredColorScheme={mode === "system" ? undefined : mode}
      ignoresSafeArea={{ regions: "container" }} />
  }
  function Screen() {
    dismiss = Navigation.useDismiss()
    const [mode, setMode] = useState<Appearance>(appearance)
    updateAppearance = setMode
    return <EnvironmentValuesReader keys={["dynamicTypeSize","colorSchemeContrast"]}>
      {values => <LedgerView ledgerMode={mode} readingSize={values.dynamicTypeSize} raisedContrast={values.colorSchemeContrast === "increased"} />}
    </EnvironmentValuesReader>
  }
  async function handle(q: Request) {
    if (q.op === "feature") {
      if (typeof q.key !== "string" || !/^[a-z][a-zA-Z]{0,31}$/.test(q.key) || typeof q.value !== "boolean")
        throw Error("无效的功能设置")
      if (!preview || previewPreferences) {
        const values = q.key === "defaults" ? {} : { ...readFeatures(), [q.key]: q.value }
        if (!Storage.set(featureKey, values)) throw Error("未能保存功能设置，请重试。")
      }
      return {}
    }
    if (q.op === "calendarPalette") {
      const value = calendarPreference(q.value)
      if (!value) throw Error("日历配色无效。")
      if ((!preview || previewPreferences) && !Storage.set(calendarKey, value))
        throw Error("未能保存日历配色，请重试。")
      return {}
    }
    if (q.op === "close") { dismiss?.(); return {} }
    if (q.op === "largeStyle") {
      if (!["auto","chart","receipt"].includes(q.value)) throw Error("无法识别的小组件样式")
      if (!preview) {
        saveLargeStyle(q.value)
        try { Widget.reloadAll() } catch { /* 系统会在下一次刷新时应用样式。 */ }
      }
      return {}
    }
    if (q.op === "appearance") {
      if (!["light", "dark", "system"].includes(q.value)) throw Error("无法识别的外观")
      if (!preview || previewPreferences) saveAppearance(q.value)
      updateAppearance?.(q.value)
      if (!preview) {
        try { Widget.reloadAll() } catch { /* 在下一次刷新时应用外观。 */ }
      }
      return {}
    }
    // Native sample mode demonstrates restoration without opening personal files.
    if (q.op === "import") {
      if (damaged) throw Error(readOnlyMessage)
      return preview ? { book: sampleBook(L) } : pickBackup()
    }
    if (q.revision !== current.revision) throw Error("数据已更新，请重新打开账本。")
    if (q.op === "widgetRefresh") {
      // A different window may have committed a newer revision while this one was hidden.
      const latest = store?.read()
      if (latest) {
        if (latest.db.revision < current.revision ||
            (latest.db.revision === current.revision && JSON.stringify(latest.db) !== JSON.stringify(current))) {
          damaged = true; repairable = false
          throw Error("本机账本版本无法核对，请关闭后重新打开。")
        }
        current = latest.db
        damaged = latest.damaged
        repairable = latest.repairable
      }
      opts.override = cleanName(q.override)
      if (current.revision === q.revision) return { damaged, repairable }
      let recovery: RollbackInfo | null = null, recoveryUnavailable = false
      try { recovery = await readRollbackInfo() }
      catch { recoveryUnavailable = true }
      return { db: current, damaged, repairable, recovery, recoveryUnavailable }
    }
    if (q.op === "recover") return recoverLocal(q.revision)
    if (damaged && (q.op === "save" || q.op === "restore" || q.op === "rollback")) {
      throw Error(readOnlyMessage)
    }
    if (q.op === "rollbackInfo") {
      return { recovery: await readRollbackInfo() }
    }
    if (q.op === "restore" || q.op === "rollback") return restoreLocal(q)
    if (q.op === "save") {
      if (q.data.revision !== q.revision) throw Error("保存版本不一致，请重新打开账本。")
      const revision = store ? await store.write(q.data, q.revision) : L.validate(q.data).revision + 1
      current = { ...q.data, revision }
      if (store) {
        try { Widget.reloadAll() } catch { /* 系统会在下一次刷新时读取最新版本。 */ }
      }
      return { revision }
    }
    if (q.op === "backup" || q.op === "csv") {
      if (preview) return { sent: false, preview: true }
      const db = store?.read().db ?? current
      if (q.revision !== db.revision) throw Error("数据已更新，请重新打开后导出。")
      const result = await exportBook(db, name(), q.op === "csv")
      if (store && q.op === "backup" && result.sent) {
        const lastExport: ExportReceipt = { revision: db.revision, time: Date.now() }
        try { Storage.set(receiptKey, lastExport) } catch { /* 导出成功时仍可显示本次结果 */ }
        return { ...result, lastExport }
      }
      return result
    }
    throw Error("无法识别的操作")
  }
  // Keep just the latest target during startup or while the WebView bridge is busy.
  let ready = false, delivering = false
  let pending: ReturnType<typeof launchOptions> | undefined
  async function deliverWidget() {
    if (!ready || delivering) return
    delivering = true
    try {
      while (ready && pending) {
        const next = pending
        pending = undefined
        await web.evaluateJavaScript("window.ledgerWidgetLaunch(" + inlineJSON(next) + ");return true")
      }
    } catch {
      if (ready) console.error("记账本未能接收小组件操作")
    } finally { delivering = false }
  }
  const stopResume = Script.onResume(event => {
    const params = event.queryParameters
    // A plain foreground/resume is not a widget tap. Never replay the original
    // shortcut input, or deliver a live widget action into a sample preview.
    if (!params || (params.preview ?? "") !== (preview ? query.preview : "")) return
    if (!["home", "add", "budget", "week", "stats"].includes(params.action)) return
    if (Object.keys(params).some(key => !["action", "name", "preview"].includes(key))) return
    pending = launchOptions(params, undefined, event.widgetParameter ?? "", DEFAULT_NAME)
    void deliverWidget()
  })
  try {
    await web.addScriptMessageHandler<string, string>("ledger", async raw => {
      try { return JSON.stringify(await handle(JSON.parse(raw))) }
      catch (error) {
        // A late write failure may have left a damaged slot. Keep the current
        // screen read-only; if the revision differs, reopening is mandatory.
        if (store) {
          try {
            const checked = store.read()
            if (checked.damaged) {
              damaged = true
              repairable = checked.repairable && checked.db.revision === current.revision
                && JSON.stringify(checked.db) === JSON.stringify(current)
            }
          } catch {
            // Both invalid, conflicting equal revisions, or another uncertain
            // read: no safe local repair can be offered from this window.
            damaged = true; repairable = false
          }
        }
        return JSON.stringify({ error: error instanceof Error ? error.message : String(error), ...(damaged ? { damaged, repairable } : {}) })
      }
    })
    const calendarPalette = !preview || previewPreferences ? readCalendarPreference() : null
    const lastExport = preview ? null : Storage.get<ExportReceipt>(receiptKey)
    const largeStyle = preview ? "auto" : readLargeStyle()
    let recovery: RollbackInfo | null = null, recoveryUnavailable = false
    try { recovery = await readRollbackInfo() }
    catch { recoveryUnavailable = true }
    let features: Features = {}
    if (!preview || previewPreferences) {
      try { features = readFeatures() } catch { console.log("暂时无法读取功能设置") }
    }
    const loaded = await web.loadHTML(buildHTML({ ...state, features, opts, demo: false, preview, temporaryPreferences: preview && !previewPreferences, calendarPalette, appearance, lastExport, largeStyle, recovery, recoveryUnavailable, appVersion: installedScriptVersion() }))
    if (!loaded || !await web.evaluateJavaScript<boolean>("return window.ledgerReady === true")) {
      throw Error("界面加载失败，请检查脚本的页面和样式文件是否已同步完整。")
    }
    const shown = Navigation.present({ element: <Screen />, modalPresentationStyle: "fullScreen", swipeBackBehavior: "disabled", isModalInPresentation: true })
    ready = true
    void deliverWidget()
    console.log("LEDGER_READY")
    await shown
  } finally {
    ready = false
    stopResume()
    web.dispose()
  }
}

run().then(() => Script.exit()).catch(async error => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(message)
  if (!Script.queryParameters?.preview) await Dialog.alert({ title: DEFAULT_NAME, message })
  Script.exit()
})

