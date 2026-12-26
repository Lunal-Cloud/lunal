import { useMemo } from 'react'
import type { Reveal } from '@/hooks/useEditorTabs'
import { getActiveEditor, setActiveEditor, setEditorStatus, updateEditorSettings, useEditorSettings } from '@/lib/editorState'
import { monaco } from '@/lib/monaco'

/* What the code and diff editors share beyond Monaco: extra commands, the status bar, search results. */

/** Reports the cursor and the file's settings to the status bar. */
export const publishStatus = (editor: monaco.editor.ICodeEditor) => {
  const model = editor.getModel()
  const position = editor.getPosition()
  if (!model || !position) return
  const selections = editor.getSelections() ?? []
  const options = model.getOptions()
  setEditorStatus({
    line: position.lineNumber,
    column: position.column,
    selected: selections.reduce((sum, selection) => sum + model.getValueLengthInRange(selection), 0),
    selections: selections.length,
    language: model.getLanguageId(),
    eol: model.getEOL() === '\r\n' ? 'CRLF' : 'LF',
    tabSize: options.tabSize,
    insertSpaces: options.insertSpaces,
  })
}

/** Editor commands Monaco doesn't have on its own, bound on an editor. */
export const addCommands = (editor: monaco.editor.IStandaloneCodeEditor) => {
  // ⌥Z: toggle word wrap (for every editor, as one setting).
  editor.addAction({
    id: 'lunal.toggleWordWrap',
    label: 'View: Toggle Word Wrap',
    keybindings: [monaco.KeyMod.Alt | monaco.KeyCode.KeyZ],
    run: () => updateEditorSettings({ wordWrap: editor.getOption(monaco.editor.EditorOption.wordWrap) === 'off' }),
  })
  editor.addAction({
    id: 'lunal.toggleMinimap',
    label: 'View: Toggle Minimap',
    run: () => updateEditorSettings({ minimap: !editor.getOption(monaco.editor.EditorOption.minimap).enabled }),
  })
  editor.addAction({
    id: 'lunal.toggleStickyScroll',
    label: 'View: Toggle Sticky Scroll',
    run: () => updateEditorSettings({ stickyScroll: !editor.getOption(monaco.editor.EditorOption.stickyScroll).enabled }),
  })
  // ⌘⇧P (the editor's command palette; Monaco only binds F1) is an app shortcut: see lib/shortcuts.
  const track = () => {
    setActiveEditor(editor)
    publishStatus(editor)
  }
  editor.onDidFocusEditorText(track)
  editor.onDidChangeCursorSelection(() => editor.hasTextFocus() && publishStatus(editor))
  editor.onDidChangeModelOptions(() => editor.hasTextFocus() && publishStatus(editor))
}

/** Puts the cursor on a search result, selecting the match. */
export const revealIn = (editor: monaco.editor.IStandaloneCodeEditor, reveal: Reveal) => {
  const column = reveal.column ?? 1
  const range = new monaco.Range(reveal.line, column, reveal.line, column + (reveal.length ?? 0))
  editor.setSelection(range)
  editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Immediate)
  editor.focus()
}

/** The shared view settings as Monaco options. */
export const useViewOptions = () => {
  const settings = useEditorSettings()
  return useMemo(
    () => ({
      wordWrap: settings.wordWrap ? ('on' as const) : ('off' as const),
      minimap: { enabled: settings.minimap, renderCharacters: false, maxColumn: 80, showSlider: 'mouseover' as const },
      stickyScroll: { enabled: settings.stickyScroll },
      fontSize: settings.fontSize,
    }),
    [settings],
  )
}

/** An editor no longer showing: the status bar stops describing it. */
export const letGo = (editor: monaco.editor.ICodeEditor | null) => {
  if (!editor || getActiveEditor() !== editor) return
  setActiveEditor(null)
  setEditorStatus(null)
}
