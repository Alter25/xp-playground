import { workerData, parentPort } from 'node:worker_threads'
import vm from 'node:vm'
import { types as utilTypes } from 'node:util'
import { createLineMapper } from './sourcemap.js'

const VM_FILENAME = 'playground.js'

let lineMapper = line => line

function vmLine(stack) {
  const m = (stack || '').match(/playground\.js:(\d+)/)
  if (!m) return null
  const generatedLine = parseInt(m[1], 10) - 1
  const originalLine = lineMapper(generatedLine)
  return originalLine ?? generatedLine
}

function serialize(val) {
  if (val === null)      return { type: 'null',      display: 'null' }
  if (val === undefined) return { type: 'undefined', display: 'undefined' }
  if (typeof val === 'function') return { type: 'function', display: `[Function: ${val.name || 'anonymous'}]` }
  if (typeof val === 'symbol')   return { type: 'symbol',   display: val.toString() }
  if (typeof val === 'bigint')   return { type: 'bigint',   display: `${val}n` }
  if (typeof val === 'number')   return { type: 'number',   display: String(val) }
  if (typeof val === 'boolean')  return { type: 'boolean',  display: String(val) }
  if (typeof val === 'string')   return { type: 'string',   display: JSON.stringify(val) }
  if (utilTypes.isNativeError(val)) return { type: 'error', display: `${val.name}: ${val.message}` }
  try { return { type: typeof val, display: JSON.stringify(val, null, 2) } }
  catch { return { type: typeof val, display: String(val) } }
};

(async () => {
  const { code, map, timeout } = workerData
  lineMapper = createLineMapper(map)
  const logs = []
  const timers = new Map()

  const sandbox = {
    require: (name) => {
      throw new Error(`No se puede importar "${name}" en el playground`)
    },
    console: {
      log:   (...args) => { const line = vmLine(new Error().stack); logs.push({ type: 'log',   values: args.map(serialize), line }) },
      debug: (...args) => { const line = vmLine(new Error().stack); logs.push({ type: 'debug', values: args.map(serialize), line }) },
      dir:   (data)    => { const line = vmLine(new Error().stack); logs.push({ type: 'log',   values: [serialize(data)], line }) },
      error: (...args) => { const line = vmLine(new Error().stack); logs.push({ type: 'error', values: args.map(serialize), line }) },
      warn:  (...args) => { const line = vmLine(new Error().stack); logs.push({ type: 'warn',  values: args.map(serialize), line }) },
      info:  (...args) => { const line = vmLine(new Error().stack); logs.push({ type: 'info',  values: args.map(serialize), line }) },
      table: (data)    => { const line = vmLine(new Error().stack); logs.push({ type: 'table', values: [serialize(data)], line }) },
      time:  (label = 'default') => { timers.set(label, performance.now()) },
      timeEnd: (label = 'default') => {
        const line  = vmLine(new Error().stack)
        const start = timers.get(label)
        if (start == null) return
        timers.delete(label)
        const message = `${label}: ${(performance.now() - start).toFixed(3)}ms`
        logs.push({ type: 'log', values: [serialize(message)], line })
      },
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: globalThis.fetch,
  }

  vm.createContext(sandbox)

  // CJS module objects live inside the vm realm so `instanceof` behaves consistently
  const cjsModule = vm.runInContext('({ exports: {} })', sandbox)
  sandbox.module = cjsModule
  sandbox.exports = cjsModule.exports

  try {
    const wrapped = `(async () => {\n${code}\n})()`
    const script  = new vm.Script(wrapped, { filename: VM_FILENAME })
    const result  = await script.runInContext(sandbox, { timeout: timeout ?? 3000 })
    parentPort.postMessage({
      logs,
      result: result !== undefined ? serialize(result) : undefined,
      error: null,
    })
  } catch (err) {
    const line = vmLine(err.stack)
    parentPort.postMessage({
      logs,
      result: undefined,
      error: { message: err.message, stack: err.stack, line },
    })
  }
})()
