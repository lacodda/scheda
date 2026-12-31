// What a release brings, drawn from the changelog's own markdown.
//
// The changelog is written by git-cliff and uses four things: a heading over
// each group, a bullet for each change, `code` and links. Those are drawn, and
// anything else is shown as it is written - a small reader of one known page,
// not a markdown renderer beside the editor's.
import type { ReactNode } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'

/** A run of lines of one kind. */
export type NoteBlock = { kind: 'heading' | 'text'; text: string } | { kind: 'list'; items: string[] }

/** The blocks of a section's notes. A line that only goes on under a bullet or
 *  a sentence belongs to it. */
export function blocksOf(notes: string): NoteBlock[] {
  const blocks: NoteBlock[] = []
  let open = false
  for (const line of notes.split('\n')) {
    const text = line.trim()
    if (text === '') {
      open = false
      continue
    }
    const last = blocks.at(-1)
    const heading = /^#{1,6}\s+(.*)$/.exec(text)
    const bullet = /^[-*]\s+(.*)$/.exec(text)
    if (heading) {
      blocks.push({ kind: 'heading', text: heading[1]! })
      open = false
    } else if (bullet) {
      if (last?.kind === 'list') last.items.push(bullet[1]!)
      else blocks.push({ kind: 'list', items: [bullet[1]!] })
      open = true
    } else if (open && last?.kind === 'list') {
      last.items[last.items.length - 1] += ` ${text}`
    } else if (open && last?.kind === 'text') {
      last.text += ` ${text}`
    } else {
      blocks.push({ kind: 'text', text })
      open = true
    }
  }
  return blocks
}

/** A piece of a line: words, `code`, or a link. */
export type NotePiece = { kind: 'text' | 'code'; text: string } | { kind: 'link'; text: string; url: string }

const PIECE = /`([^`]+)`|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g

export function piecesOf(line: string): NotePiece[] {
  const pieces: NotePiece[] = []
  let from = 0
  for (const found of line.matchAll(PIECE)) {
    if (found.index > from) pieces.push({ kind: 'text', text: line.slice(from, found.index) })
    pieces.push(
      found[1] !== undefined
        ? { kind: 'code', text: found[1] }
        : { kind: 'link', text: found[2]!, url: found[3]! },
    )
    from = found.index + found[0].length
  }
  if (from < line.length) pieces.push({ kind: 'text', text: line.slice(from) })
  return pieces
}

function Line({ text }: { text: string }): ReactNode {
  return piecesOf(text).map((piece, at) => {
    if (piece.kind === 'code') return <code key={at}>{piece.text}</code>
    if (piece.kind === 'link') {
      return (
        <button key={at} type="button" className="settings-link" onClick={() => void openUrl(piece.url)}>
          {piece.text}
        </button>
      )
    }
    return piece.text
  })
}

export function ReleaseNotes({ notes }: { notes: string }) {
  return blocksOf(notes).map((block, at) => {
    if (block.kind === 'list') {
      return (
        <ul key={at}>
          {block.items.map((item, of) => (
            <li key={of}>
              <Line text={item} />
            </li>
          ))}
        </ul>
      )
    }
    if (block.kind === 'heading') return <h4 key={at}>{block.text}</h4>
    return (
      <p key={at}>
        <Line text={block.text} />
      </p>
    )
  })
}
