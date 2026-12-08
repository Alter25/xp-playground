import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import installMenu from './menu.js'

app.setName('XP Playground')

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

const _require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// esbuild errors have structured location data in err.errors[0].location.line
function parseEsbuildLine(err) {
  if (err?.errors?.[0]?.location?.line) return err.errors[0].location.line
  // Fallback: parse text format "<stdin>:5:2: error: ..."
  const m = (err?.message ?? '').match(/(?:<stdin>|\[stdin\]):(\d+):\d+:/)
  return m ? parseInt(m[1], 10) : null
}

// Worker line numbers refer to esbuild's generated code, which prepends CJS
// helpers to modules. Clamp them so Monaco never receives an out-of-range line.
function clampLine(line, lineCount) {
  const n = Number(line)
  if (!Number.isFinite(n)) return null
  return Math.min(Math.max(1, Math.trunc(n)), lineCount)
}

function clampResultLines(result, lineCount) {
  if (!result) return result
  return {
    ...result,
    logs: Array.isArray(result.logs)
      ? result.logs.map(entry => ({ ...entry, line: clampLine(entry.line, lineCount) }))
      : [],
    error: result.error
      ? { ...result.error, line: clampLine(result.error.line, lineCount) }
      : result.error,
  }
}

const JS_TIMEOUT_MS = 3000
const PYTHON_TIMEOUT_MS = 5000

let activeRun = null
let runGeneration = 0

let hasUnsavedChanges = false
let forceQuit = false
let closePromptOpen = false

function cancelActiveRun() {
  runGeneration++
  const run = activeRun
  activeRun = null
  try { run?.cancel?.() } catch {}
}

ipcMain.handle('cancel-run', () => {
  cancelActiveRun()
  return true
})

ipcMain.on('set-dirty-state', (_event, dirty) => {
  hasUnsavedChanges = !!dirty
})

ipcMain.handle('confirm-close-tab', async (event, fileName) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  return confirmDiscardChanges(
    win,
    '¿Cerrar la pestaña?',
    `"${fileName || 'Sin título'}" tiene cambios sin guardar.`,
  )
})

function confirmDiscardChanges(win, message, detail) {
  return dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Cerrar sin guardar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    message,
    detail,
  }).then(result => result.response === 0)
}

// ── esbuild ───────────────────────────────────────────────────────────────────
// ESM `import` is hoisted and evaluated before any code here runs.
// esbuild captures ESBUILD_BINARY_PATH at module-load time, so we CANNOT set it
// via a top-level import and then hope to override it. Instead we use createRequire
// to lazy-load esbuild after setting the env var to the known unpacked path.
let _esbuild = null
function getEsbuild() {
  if (_esbuild) return _esbuild
  if (!process.env.VITE_DEV_SERVER_URL) {
    // Packaged app: asar patches require.resolve inconsistently for native binaries.
    // Point directly at the unpacked binary so esbuild doesn't try to resolve through asar.
    const bin = path.join(
      process.resourcesPath,
      'app.asar.unpacked', 'node_modules',
      `@esbuild/${process.platform}-${process.arch}`,
      'bin', 'esbuild'
    )
    if (fs.existsSync(bin)) process.env.ESBUILD_BINARY_PATH = bin
  }
  _esbuild = _require('esbuild')
  return _esbuild
}

// ── Ventana ───────────────────────────────────────────────────────────────────
function createWindow() {
  forceQuit = false
  hasUnsavedChanges = false
  const win = new BrowserWindow({
    width: 1200,
    height: 750,
    minWidth: 700,
    minHeight: 500,
    show: false,
    backgroundColor: '#1e1e1e',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 14 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  win.on('close', (event) => {
    if (forceQuit || !hasUnsavedChanges) return
    event.preventDefault()
    if (closePromptOpen) return
    closePromptOpen = true
    confirmDiscardChanges(win, '¿Cerrar XP Playground?', 'Hay cambios sin guardar.').then((ok) => {
      closePromptOpen = false
      if (!ok) return
      forceQuit = true
      win.close()
    })
  })
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

// ── Runner Python ─────────────────────────────────────────────────────────────
// Se escribe a /tmp una sola vez al arrancar la app.
// Captura print() con número de línea via inspect.currentframe().
// El código de usuario se compila con filename='playground.py' para que los
// tracebacks muestren el número de línea relativo al código del usuario.
const PYTHON_RUNNER = `\
import sys, json, builtins, inspect, traceback

_logs = []

def _print(*args, sep=' ', end='\\n', file=None, flush=False):
    frame = inspect.currentframe()
    line = frame.f_back.f_lineno if frame and frame.f_back else None
    _logs.append({'type': 'log', 'line': line, 'value': sep.join(str(a) for a in args)})

builtins.print = _print

with open(sys.argv[1], encoding='utf-8') as _f:
    _code = _f.read()

try:
    exec(compile(_code, 'playground.py', 'exec'), {'__name__': '__main__'})
except SystemExit:
    pass
except Exception as _e:
    _tb = [f for f in traceback.extract_tb(sys.exc_info()[2]) if f.filename == 'playground.py']
    if isinstance(_e, SyntaxError) and _e.lineno is not None:
        _line = _e.lineno
    else:
        _line = _tb[-1].lineno if _tb else None
    _stack = ''.join(traceback.format_list(_tb)) + ''.join(traceback.format_exception_only(type(_e), _e))
    _logs.append({'type': 'error', 'line': _line, 'value': str(_e), 'stack': _stack})

sys.stdout.write(json.dumps({'logs': _logs}))
`

const RUNNER_PATH = path.join(tmpdir(), 'xp_runner.py')

function resolvePython() {
  if (process.env.XP_PYTHON) return process.env.XP_PYTHON
  const candidates = [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
  ]
  return candidates.find(candidate => fs.existsSync(candidate)) ?? 'python3'
}

// ── Ejecución Python ──────────────────────────────────────────────────────────
async function runPython(code) {
  cancelActiveRun()
  const generation = runGeneration
  const codeFile = path.join(tmpdir(), `xp_${Date.now()}.py`)
  fs.writeFileSync(codeFile, code, 'utf-8')

  if (generation !== runGeneration) {
    try { fs.unlinkSync(codeFile) } catch {}
    return { logs: [], result: undefined, error: null, cancelled: true }
  }

  return new Promise((resolve) => {
    const proc = spawn(resolvePython(), [RUNNER_PATH, codeFile])

    let stdout = '', stderr = '', settled = false, cancelled = false
    const token = { cancel() { cancelled = true; try { proc.kill() } catch {} } }
    activeRun = token

    const settle = (val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (activeRun === token) activeRun = null
      try { fs.unlinkSync(codeFile) } catch {}
      resolve(val)
    }

    const timer = setTimeout(() => {
      try { proc.kill() } catch {}
      settle({ logs: [], result: undefined, error: { message: `Tiempo de ejecución excedido (>${PYTHON_TIMEOUT_MS / 1000}s)`, line: null } })
    }, PYTHON_TIMEOUT_MS)

    proc.stdout.on('data', d => { stdout += d })
    proc.stderr.on('data', d => { stderr += d })

    proc.on('close', () => {
      if (cancelled) return settle({ logs: [], result: undefined, error: null, cancelled: true })
      try {
        const data = JSON.parse(stdout)
        const logs = data.logs.map(entry => ({
          type: entry.type === 'error' ? 'throw' : 'log',
          line: entry.line ?? null,
          values: [{ type: 'raw', display: entry.value }],
          ...(entry.stack ? { stack: entry.stack } : {}),
        }))
        settle({ logs, result: undefined, error: null })
      } catch {
        settle({ logs: [], result: undefined, error: { message: stderr.trim() || stdout.trim() || 'Error desconocido', line: null } })
      }
    })

    proc.on('error', (err) => {
      const msg = err.code === 'ENOENT'
        ? 'Python 3 no encontrado. Instálalo con Homebrew (brew install python3) o define XP_PYTHON con la ruta al ejecutable.'
        : err.message
      settle({ logs: [], result: undefined, error: { message: msg, line: null } })
    })
  })
}

// ── Ejecución JS / TS ─────────────────────────────────────────────────────────
async function runJS(code, language) {
  // Compilar siempre a CJS via esbuild (async, no bloquea):
  //  - TS: quita tipos y transforma JSX si lo hubiera
  //  - JS: convierte import/export a require/module.exports para que node:vm pueda ejecutarlo
  cancelActiveRun()
  const generation = runGeneration
  const loader = language === 'typescript' ? 'ts' : 'js'
  const lineCount = Math.max(1, code.split('\n').length)
  let jsCode
  let sourceMap
  try {
    const out = await getEsbuild().transform(code, { loader, target: 'esnext', format: 'cjs', sourcemap: true })
    jsCode = out.code
    sourceMap = out.map
  } catch (err) {
    return clampResultLines(
      { logs: [], result: undefined, error: { message: err.message, stack: err.stack, line: parseEsbuildLine(err) } },
      lineCount
    )
  }

  if (generation !== runGeneration) {
    return { logs: [], result: undefined, error: null, cancelled: true }
  }

  // Ejecutar en Worker thread — no bloquea el main process (punto 4)
  return new Promise((resolve) => {
    const workerPath = path.join(__dirname, 'js-worker.js')
    const worker = new Worker(workerPath, {
      workerData: { code: jsCode, map: sourceMap, timeout: JS_TIMEOUT_MS },
    })

    let settled = false, cancelled = false
    const token = { cancel() { cancelled = true; worker.terminate().catch(() => {}) } }
    activeRun = token

    const settle = (val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (activeRun === token) activeRun = null
      worker.terminate().catch(() => {})
      resolve(clampResultLines(val, lineCount))
    }

    // Timeout exterior: por si el worker se cuelga en código async (fetch, timers, etc.)
    const timer = setTimeout(() => {
      settle({ logs: [], result: undefined, error: { message: `Tiempo de ejecución excedido (>${JS_TIMEOUT_MS / 1000}s)`, line: null } })
    }, JS_TIMEOUT_MS + 1000)

    worker.on('message', (result) => { clearTimeout(timer); settle(result) })
    worker.on('error',   (err)    => { clearTimeout(timer); settle({ logs: [], result: undefined, error: { message: err.message, line: null } }) })
    worker.on('exit',    (code)   => {
      clearTimeout(timer)
      if (cancelled) settle({ logs: [], result: undefined, error: null, cancelled: true })
      else if (code !== 0) settle({ logs: [], result: undefined, error: { message: `Worker terminó inesperadamente`, line: null } })
    })
  })
}

ipcMain.handle('run-code', async (_event, { code, language }) => {
  if (language === 'python') return runPython(code)
  return runJS(code, language)
})

// async build — no bloquea el main process (punto 3)
ipcMain.handle('transform-jsx', async (_event, { code, language }) => {
  try {
    const result = await getEsbuild().build({
      stdin: {
        contents: code,
        loader: language === 'tsx' ? 'tsx' : 'jsx',
        resolveDir: path.join(__dirname, '..'),
      },
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      write: false,
      logLevel: 'silent',
    })
    return { code: result.outputFiles[0].text, error: null }
  } catch (err) {
    return { code: null, error: err.message, line: parseEsbuildLine(err) }
  }
})

// ── Archivos ──────────────────────────────────────────────────────────────────
ipcMain.handle('file-open', async (e) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    filters: [
      { name: 'Código',      extensions: ['js', 'mjs', 'ts', 'jsx', 'tsx', 'py'] },
      { name: 'JavaScript',  extensions: ['js', 'mjs'] },
      { name: 'TypeScript',  extensions: ['ts'] },
      { name: 'JSX / TSX',   extensions: ['jsx', 'tsx'] },
      { name: 'Python',      extensions: ['py'] },
      { name: 'Todos',       extensions: ['*'] },
    ],
    properties: ['openFile'],
  })
  if (canceled || !filePaths[0]) return null
  const content = fs.readFileSync(filePaths[0], 'utf-8')
  return { path: filePaths[0], content }
})

ipcMain.handle('file-save', async (_e, { filePath, content }) => {
  fs.writeFileSync(filePath, content, 'utf-8')
  return true
})

ipcMain.handle('file-save-as', async (e, { content, language }) => {
  const win = BrowserWindow.fromWebContents(e.sender)
  const FILTERS = {
    typescript: [{ name: 'TypeScript', extensions: ['ts']  }, { name: 'Todos', extensions: ['*'] }],
    python:     [{ name: 'Python',     extensions: ['py']  }, { name: 'Todos', extensions: ['*'] }],
    javascript: [{ name: 'JavaScript', extensions: ['js']  }, { name: 'Todos', extensions: ['*'] }],
    jsx:        [{ name: 'JSX',        extensions: ['jsx'] }, { name: 'Todos', extensions: ['*'] }],
    tsx:        [{ name: 'TSX',        extensions: ['tsx'] }, { name: 'Todos', extensions: ['*'] }],
  }
  const DEFAULT_NAMES = {
    typescript: 'playground.ts', python: 'playground.py', javascript: 'playground.js',
    jsx: 'Component.jsx', tsx: 'Component.tsx',
  }
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    filters: FILTERS[language] ?? FILTERS.javascript,
    defaultPath: DEFAULT_NAMES[language] ?? 'playground.js',
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

// ── Plugins ───────────────────────────────────────────────────────────────────
ipcMain.handle('get-plugins', async () => {
  const dir = path.join(app.getPath('userData'), 'plugins')
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  let files
  try { files = fs.readdirSync(dir).filter(f => f.endsWith('.js')) }
  catch { return [] }
  return files.map(file => {
    try { return { name: file, code: fs.readFileSync(path.join(dir, file), 'utf-8'), error: null } }
    catch (e) { return { name: file, code: null, error: e.message } }
  })
})

ipcMain.handle('open-plugins-dir', async () => {
  const dir = path.join(app.getPath('userData'), 'plugins')
  try { fs.mkdirSync(dir, { recursive: true }) } catch {}
  shell.openPath(dir)
})

app.on('before-quit', (event) => {
  if (forceQuit || !hasUnsavedChanges) return
  event.preventDefault()
  if (closePromptOpen) return
  closePromptOpen = true
  const win = BrowserWindow.getAllWindows()[0]
  confirmDiscardChanges(win, '¿Salir de XP Playground?', 'Hay cambios sin guardar.').then((ok) => {
    closePromptOpen = false
    if (!ok) return
    forceQuit = true
    app.quit()
  })
})

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return
  fs.writeFileSync(RUNNER_PATH, PYTHON_RUNNER, 'utf-8')
  app.setAboutPanelOptions({
    applicationName: 'XP Playground',
    applicationVersion: app.getVersion(),
  })
  installMenu()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
