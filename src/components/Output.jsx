import React, { useEffect, useRef } from 'react'
import './Output.css'

const TYPE_COLORS = {
  log:    'var(--text)',
  debug:  'var(--text-muted)',
  info:   'var(--blue)',
  warn:   'var(--yellow)',
  error:  'var(--red)',
  throw:  'var(--red)',
  return: 'var(--green)',
  table:  'var(--text)',
}

const VALUE_COLORS = {
  string:    'var(--orange)',
  number:    'var(--blue)',
  boolean:   'var(--purple)',
  null:      'var(--text-muted)',
  undefined: 'var(--text-muted)',
  function:  'var(--purple)',
  error:     'var(--red)',
}

const ICON = {
  log: '', debug: '·', info: 'ℹ', warn: '⚠', error: '✕', throw: '✕', return: '←', table: '⊞',
}

const DIAGNOSTIC_ICON = { 8: '✕', 4: '⚠', 2: 'ℹ', 1: '•' }

function Value({ val }) {
  if (!val) return null
  return <span style={{ color: VALUE_COLORS[val.type] || 'var(--text)' }}>{val.display}</span>
}

function Entry({ entry, index, onGoToLine, onHoverLine, onClearHover }) {
  const color    = TYPE_COLORS[entry.type] || 'var(--text)'
  const hasLine  = entry.line != null
  const icon     = ICON[entry.type] || ''

  return (
    <div
      className={`entry entry-${entry.type}${hasLine ? ' entry-hoverable' : ''}`}
      style={{ color }}
      title={hasLine ? `Ir a la línea ${entry.line}` : undefined}
      onClick={hasLine ? () => onGoToLine?.(entry.line) : undefined}
      onMouseEnter={hasLine ? () => onHoverLine(entry.line) : undefined}
      onMouseLeave={hasLine ? onClearHover : undefined}
    >
      <span className="entry-n">{index + 1}</span>
      {icon && <span className="entry-icon">{icon}</span>}
      <span className="entry-values">
        {entry.values.map((v, i) => (
          <React.Fragment key={i}>
            {i > 0 && ' '}
            <Value val={v} />
          </React.Fragment>
        ))}
      </span>
      {hasLine && <span className="entry-srcline">:{entry.line}</span>}
      {entry.stack && (
        <details className="entry-stack">
          <summary>stack trace</summary>
          <pre>{entry.stack}</pre>
        </details>
      )}
    </div>
  )
}

function Diagnostics({ markers, onGoToLine }) {
  if (!markers?.length) return null

  return (
    <div className="diagnostics">
      <div className="diagnostics-header">
        <span>Problemas</span>
        <span className="diagnostic-count">{markers.length}</span>
      </div>
      {markers.map((marker, i) => (
        <button
          key={`${marker.startLineNumber}:${marker.startColumn}:${i}`}
          className={`diagnostic diagnostic-${marker.severity}`}
          title={marker.message}
          onClick={() => onGoToLine?.(marker.startLineNumber, marker.startColumn)}
        >
          <span className="diagnostic-icon">{DIAGNOSTIC_ICON[marker.severity] ?? '•'}</span>
          <span className="diagnostic-message">{marker.message}</span>
          <span className="diagnostic-location">{marker.startLineNumber}:{marker.startColumn}</span>
        </button>
      ))}
    </div>
  )
}

export default function Output({ entries, running, execTime, diagnostics, onGoToLine, onHoverLine, onClearHover }) {
  const bottomRef = useRef(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [entries, diagnostics])

  return (
    <div className="output">
      <div className="output-header">
        <span>Output</span>
        {running  && <span className="running-dot" />}
        {!running && execTime != null && <span className="exec-time">{execTime.toFixed(1)}ms</span>}
      </div>
      <div className="output-body">
        <Diagnostics markers={diagnostics} onGoToLine={onGoToLine} />
        {entries.length === 0 && !running && !diagnostics?.length && (
          <div className="output-empty">Escribe código para ver los resultados</div>
        )}
        {entries.map((entry, i) => (
          <Entry
            key={entry.id ?? i}
            index={i}
            entry={entry}
            onGoToLine={onGoToLine}
            onHoverLine={onHoverLine}
            onClearHover={onClearHover}
          />
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}
