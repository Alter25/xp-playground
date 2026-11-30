const MOVE_ACTIONS = {
  KeyJ: 'editor.action.moveLinesDownAction',
  KeyK: 'editor.action.moveLinesUpAction',
}

export const VIM_VARIANTS = [
  { id: 'off', label: 'Desactivado', abbr: 'VIM' },
  { id: 'vim', label: 'Vim', abbr: 'VIM' },
  { id: 'nvim', label: 'Neovim (mi config)', abbr: 'NVIM' },
]

export function applyNvimConfig(editor, vimAdapter) {
  let mode = 'normal'

  const onModeChange = (event) => { mode = event.mode }
  vimAdapter.on('vim-mode-change', onModeChange)

  editor.updateOptions({ lineNumbers: 'on', smoothScrolling: true })

  const onKeyDown = (event) => {
    const action = MOVE_ACTIONS[event.code]
    if (!action || !event.altKey || event.ctrlKey || event.metaKey) return
    if (mode !== 'normal' && mode !== 'visual') return

    event.preventDefault()
    event.stopPropagation()

    const selection = mode === 'visual' ? editor.getSelection() : null
    const lineCount = editor.getModel()?.getLineCount() ?? 0
    const canMove = selection
      ? action === MOVE_ACTIONS.KeyJ
        ? selection.endLineNumber < lineCount
        : selection.startLineNumber > 1
      : true
    const offset = canMove ? (action === MOVE_ACTIONS.KeyJ ? 1 : -1) : 0

    editor.trigger('nvim-config', action, null)

    if (selection && offset) {
      editor.setSelection({
        startLineNumber: selection.startLineNumber + offset,
        startColumn: selection.startColumn,
        endLineNumber: selection.endLineNumber + offset,
        endColumn: selection.endColumn,
      })
    }
    editor.trigger('nvim-config', 'editor.action.reindentlines', null)
  }

  const domNode = editor.getDomNode()
  domNode?.addEventListener('keydown', onKeyDown, true)

  return () => {
    domNode?.removeEventListener('keydown', onKeyDown, true)
    vimAdapter.off('vim-mode-change', onModeChange)
  }
}
