// Rendering for Context Guardian (Phase 1: the compact band).
//
// Pure: turns a view model into an element tree using the element table the
// surface supplies. No engine calls, no state; button actions are handed in.
// Only elements every surface has (Box, Text, Button) are used.
import type { BoxProps, ButtonProps, ElementConstructor, RenderSurface, TextProps } from 'claude-code'
import type { BandButtonId, BandView } from './view-model.ts'
import type { Level } from './core.ts'
import type { PaneView, PaneAction, PaneSection } from './pane-model.ts'

export type BandElements = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}

export type BandActions = Record<BandButtonId, () => void>

const COLOR: Record<Level, string> = { unknown: 'subtle', ok: 'success', warn: 'warning', critical: 'error' }

// One row: no wrapping between items (the view model already fits them to the
// width), and each Text truncates at its end as a last-resort guard.
export function renderBand(el: BandElements, view: BandView, actions: BandActions) {
  const { Box, Text, Button } = el
  return (
    <Box flexDirection="row" flexWrap="nowrap" gap={1}>
      {view.items.map((it) =>
        it.kind === 'text'
          ? (
            <Text
              {...(view.plain || it.dim ? {} : { color: COLOR[it.level] })}
              bold={it.bold}
              dimColor={it.dim}
              wrap="truncate-end"
            >
              {it.text}
            </Text>
          )
          : <Button key={it.id} label={it.label} {...(it.hotkey ? { hotkey: it.hotkey } : {})} onPress={actions[it.id]} />,
      )}
    </Box>
  )
}

// ---- /guardian pane (M3 dashboard) -------------------------------------------------------------------------
// Pure as well: the pane view model says what to draw; this only maps it to elements. Rows that must stay on one
// line (header, bars, table) truncate as a last resort; prose lines wrap and were counted in rows by the model.
// Phase 6: a press passes the surface it came from (the export copies to that surface's clipboard).
export type PaneActions = { press: (id: PaneAction['id'], surface?: RenderSurface) => void; section: (id: PaneSection) => void }
const PANE_KEY: Record<PaneAction["id"], string> = { handoff: "pane-handoff", "show-band": "show-band", help: "pane-help", back: "pane-back", cancel: "pane-cancel", "history-clear": "history-clear", "history-delete": "history-delete", "history-keep": "history-keep", "history-json": "history-json", "history-csv": "history-csv" }

export function renderPane(el: BandElements, view: PaneView, actions: PaneActions) {
  const { Box, Text, Button } = el
  return (
    <Box flexDirection="column">
      <Text bold color={COLOR[view.header.level]} wrap="truncate-end">{view.header.text}</Text>
      {view.actions.map((row, r) => (
        <Box key={`actions-${r}`} flexDirection="row" gap={1}>
          {row.map((a) => <Button key={PANE_KEY[a.id]} label={a.label} onPress={(p) => actions.press(a.id, p?.surface)} />)}
        </Box>
      ))}
      {view.picker?.map((row, r) => (
        <Box key={`picker-${r}`} flexDirection="row" gap={1}>
          {row.map((c) => <Button key={`sec-${c.id}`} label={c.label} onPress={() => actions.section(c.id)} />)}
        </Box>
      ))}
      {view.lines.map((l) => {
        if (l.kind === 'title') return <Text bold wrap="truncate-end">{l.text}</Text>
        if (l.kind === 'bar') return <Text {...(l.level && l.level !== 'unknown' ? { color: COLOR[l.level] } : {})} wrap="truncate-end">{l.text}</Text>
        if (l.kind === 'head') return <Text bold wrap="truncate-end">{l.text}</Text>
        if (l.kind === 'row') return <Text wrap="truncate-end">{l.text}</Text>
        if (l.kind === 'dim') return <Text dimColor>{l.text}</Text>
        return <Text>{l.text}</Text>
      })}
    </Box>
  )
}
