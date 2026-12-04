import { useState, useCallback, useEffect, useRef } from 'react'

export default function useCodeRunner(activeTab, updateTab) {
  const [runningTabId, setRunningTabId] = useState(null)
  const runSeqRef = useRef(0)
  const pendingRef = useRef(null)

  const cancelRun = useCallback(() => {
    runSeqRef.current++
    window.xp.cancelRun?.()
    setRunningTabId(null)
  }, [])

  const executeCode = useCallback(async (tabId, src, lang) => {
    const seq = ++runSeqRef.current
    setRunningTabId(tabId)
    const start = performance.now()
    try {
      const result  = await window.xp.runCode(src, lang)
      if (seq !== runSeqRef.current) return
      if (result?.cancelled) return
      const elapsed = performance.now() - start
      const entries = (result.logs ?? []).map(e => ({ ...e, id: crypto.randomUUID() }))
      if (result.error) {
        entries.push({ id: crypto.randomUUID(), type: 'throw', values: [{ type: 'error', display: result.error.message }], stack: result.error.stack, line: result.error.line })
      } else if (result.result !== undefined) {
        entries.push({ id: crypto.randomUUID(), type: 'return', values: [result.result] })
      }
      updateTab(tabId, { output: entries, execTime: elapsed })
    } catch (err) {
      if (seq !== runSeqRef.current) return
      updateTab(tabId, {
        output: [{ id: crypto.randomUUID(), type: 'throw', values: [{ type: 'error', display: err?.message ?? String(err) }], line: null }],
      })
    } finally {
      if (seq === runSeqRef.current) setRunningTabId(null)
    }
  }, [updateTab])

  const transformJSX = useCallback(async (tabId, src, lang) => {
    const seq = ++runSeqRef.current
    window.xp.cancelRun?.()
    try {
      const result = await window.xp.transformJSX(src, lang)
      if (seq !== runSeqRef.current) return
      if (result.error) {
        updateTab(tabId, {
          previewCode: null,
          output: [{ id: crypto.randomUUID(), type: 'throw', values: [{ type: 'error', display: result.error }], line: result.line ?? null }],
        })
      } else {
        updateTab(tabId, { previewCode: result.code, output: [] })
      }
    } catch (err) {
      if (seq !== runSeqRef.current) return
      updateTab(tabId, {
        previewCode: null,
        output: [{ id: crypto.randomUUID(), type: 'throw', values: [{ type: 'error', display: err.message }], line: null }],
      })
    }
  }, [updateTab])

  const { id: activeId, code: activeCode, language: activeLang } = activeTab ?? {}

  // Ref updated every render so Cmd+Enter always has fresh values without deps
  const runNowRef = useRef(null)
  runNowRef.current = () => {
    clearTimeout(pendingRef.current)
    if (!activeId) return
    if (activeLang === 'jsx' || activeLang === 'tsx') transformJSX(activeId, activeCode, activeLang)
    else executeCode(activeId, activeCode, activeLang)
  }

  // Auto-run with debounce on code/language change. Any in-flight execution is
  // cancelled first, so a long-running loop stops as soon as the user keeps editing.
  useEffect(() => {
    if (!activeId) return
    cancelRun()
    clearTimeout(pendingRef.current)
    if (activeLang === 'jsx' || activeLang === 'tsx') {
      pendingRef.current = setTimeout(() => transformJSX(activeId, activeCode, activeLang), 300)
    } else {
      pendingRef.current = setTimeout(() => executeCode(activeId, activeCode, activeLang), 600)
    }
    return () => clearTimeout(pendingRef.current)
  }, [activeId, activeCode, activeLang, executeCode, transformJSX, cancelRun])

  useEffect(() => () => {
    clearTimeout(pendingRef.current)
    runSeqRef.current++
    window.xp.cancelRun?.()
  }, [])

  return { runningTabId, executeCode, transformJSX, runNowRef }
}
