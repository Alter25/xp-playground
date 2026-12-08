import React, { useRef, useEffect } from 'react'
import './PreviewPane.css'
import reactBundle from '../assets/react-bundle.js'
import tailwindBundle from '../assets/tailwind-bundle.js'

const REACT_SHIM =
  "data:text/javascript,const R=globalThis.React;" +
  "export default R;" +
  "export const {Children,Component,Fragment,Profiler,PureComponent,StrictMode,Suspense,SuspenseList," +
  "act,cache,captureOwnerStack,cloneElement,createContext,createElement,createFactory,createRef," +
  "forwardRef,isValidElement,lazy,memo,startTransition,use,useActionState,useCallback,useContext," +
  "useDebugValue,useDeferredValue,useEffect,useId,useImperativeHandle,useInsertionEffect," +
  "useLayoutEffect,useMemo,useOptimistic,useReducer,useRef,useState,useSyncExternalStore," +
  "useTransition,version}=R;"

const REACT_DOM_SHIM =
  "data:text/javascript,const RD=globalThis.ReactDOM;" +
  "export default RD;" +
  "export const {createRoot,hydrateRoot,createPortal,flushSync,findDOMNode,hydrate,render," +
  "unmountComponentAtNode,unstable_batchedUpdates,version,preload,preinit,preinitModule," +
  "preloadModule,useFormStatus,useFormState}=RD;"

const JSX_RT_SHIM =
  "data:text/javascript,const J=globalThis['react/jsx-runtime'];" +
  "export const {jsx,jsxs,Fragment}=J;export default J;"

const JSX_DEV_RT_SHIM =
  "data:text/javascript,const D=globalThis['react/jsx-dev-runtime'];const J=globalThis['react/jsx-runtime'];" +
  "export const jsxDEV=(D&&D.jsxDEV)||J.jsx;export const Fragment=J.Fragment;export default D;"

const IMPORT_MAP = JSON.stringify({
  imports: {
    "react":                 REACT_SHIM,
    "react-dom":             REACT_DOM_SHIM,
    "react-dom/client":      REACT_DOM_SHIM,
    "react/jsx-runtime":     JSX_RT_SHIM,
    "react/jsx-dev-runtime": JSX_DEV_RT_SHIM,
  },
})

// El srcdoc se construye una sola vez al cargar el módulo.
// React y Tailwind (~700 KB) se inyectan aquí; los cambios de código llegan
// después por postMessage sin tener que reparsear estos scripts en cada keystroke.
const INIT_SRCDOC = (() => {
  const twScript = tailwindBundle ? `<script>${tailwindBundle}</script>` : ''
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<script type="importmap">${IMPORT_MAP}</script>
${twScript}
<style>
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:#fff;color:#111}
body{padding:1rem;overflow:auto;font-family:system-ui,sans-serif;font-size:14px}
</style>
</head>
<body>
<div id="root"></div>
<script>${reactBundle}</script>
<script type="module">
let _root = null
let _currentCode = null

const reportPreviewError = (err) => {
  const message = err && err.message ? err.message : String(err)
  const stack = err && err.stack ? err.stack : null
  window.parent.postMessage({ __xp_preview_error: true, message, stack, code: _currentCode }, '*')
}

window.addEventListener('error', (e) => {
  if (!e.error && !e.message) return
  reportPreviewError(e.error || { message: e.message })
})
window.addEventListener('unhandledrejection', (e) => {
  reportPreviewError(e.reason)
})

const React = window.React

class PreviewErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error) { reportPreviewError(error) }
  render() {
    if (this.state.error) {
      return React.createElement('pre', {
        style: { color: '#d33', padding: '12px', whiteSpace: 'pre-wrap', fontSize: '12px', fontFamily: 'monospace' }
      }, String(this.state.error.message || this.state.error))
    }
    return this.props.children
  }
}

window.addEventListener('message', async (e) => {
  const code = e.data
  if (typeof code !== 'string' && code !== null) return
  _currentCode = code

  // Desmontar componente anterior
  if (_root) { try { _root.unmount() } catch {} _root = null }

  if (code === null) {
    document.getElementById('root').innerHTML = ''
    return
  }

  const blob = new Blob([code], { type: 'text/javascript' })
  const url  = URL.createObjectURL(blob)
  try {
    const mod  = await import(url)
    URL.revokeObjectURL(url)
    if (_currentCode !== code) return
    const Comp = mod.default
    const isRenderable = typeof Comp === 'function' ||
      (Comp !== null && typeof Comp === 'object' && Comp.$$typeof != null)
    if (isRenderable) {
      _root = window.ReactDOM.createRoot(document.getElementById('root'))
      _root.render(React.createElement(PreviewErrorBoundary, null, React.createElement(Comp)))
    } else {
      document.getElementById('root').innerHTML =
        '<p style="color:#888;padding:8px;font-size:12px;font-family:monospace">export default tu componente para previsualizarlo</p>'
    }
  } catch (err) {
    URL.revokeObjectURL(url)
    if (_currentCode !== code) return
    reportPreviewError(err)
    document.getElementById('root').innerHTML =
      '<pre style="color:#d33;padding:12px;white-space:pre-wrap;font-size:12px;font-family:monospace">' + err.message + '</pre>'
  }
})

// Avisar al padre que el iframe está listo para recibir código
window.parent.postMessage('__xp_ready__', '*')
</script>
</body>
</html>`
})()

export default function PreviewPane({ transformedCode, onPreviewError }) {
  const iframeRef = useRef(null)
  const readyRef  = useRef(false)
  // Siempre apunta al código más reciente, sin causar re-renders
  const codeRef   = useRef(transformedCode)
  codeRef.current = transformedCode
  const onErrorRef = useRef(onPreviewError)
  onErrorRef.current = onPreviewError
  const lastErrorRef = useRef(null)

  // Inicializar el iframe una sola vez: inyectar React + Tailwind + el listener
  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe) return

    const onMsg = (e) => {
      if (e.source !== iframe.contentWindow) return
      if (e.data === '__xp_ready__') {
        readyRef.current = true
        lastErrorRef.current = null
        // Enviar el código que ya esté disponible en el momento del ready
        iframe.contentWindow.postMessage(codeRef.current ?? null, '*')
        return
      }
      if (e.data && typeof e.data === 'object' && e.data.__xp_preview_error) {
        if (e.data.code !== codeRef.current) return
        const key = `${e.data.message}\n${e.data.stack ?? ''}`
        if (key === lastErrorRef.current) return
        lastErrorRef.current = key
        onErrorRef.current?.({
          message: e.data.message,
          stack: e.data.stack ?? null,
          line: e.data.line ?? null,
        })
      }
    }

    window.addEventListener('message', onMsg)
    readyRef.current = false
    iframe.srcdoc = INIT_SRCDOC

    return () => window.removeEventListener('message', onMsg)
  }, [])

  // Actualizar el componente cuando cambia el código transformado
  useEffect(() => {
    if (!readyRef.current) return // el ready handler ya enviará codeRef.current
    lastErrorRef.current = null
    iframeRef.current?.contentWindow?.postMessage(transformedCode ?? null, '*')
  }, [transformedCode])

  return (
    <div className="preview-pane">
      <div className="preview-header">
        <span>Preview</span>
      </div>
      <iframe
        ref={iframeRef}
        className="preview-iframe"
        title="Preview"
        sandbox="allow-scripts allow-forms allow-modals"
      />
    </div>
  )
}
