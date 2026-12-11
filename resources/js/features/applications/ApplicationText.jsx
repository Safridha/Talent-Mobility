import { useCallback, useEffect, useId, useRef, useState } from 'react'

const webUrl = /https?:\/\/[^\s<>"']+/gi

function LinkWithCopy({ url }) {
  const targetId = useId()
  const linkRef = useRef(null)
  const [feedback, setFeedback] = useState('')
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url)
      setFeedback('Tautan disalin.')
    } catch {
      setFeedback('Gagal menyalin. Pilih dan salin alamat tautan.')
    }
  }, [url])
  useEffect(() => {
    const link = linkRef.current
    const handleCommand = (event) => { if (event.command === '--copy') void copy() }
    link.addEventListener('command', handleCommand)
    return () => link.removeEventListener('command', handleCommand)
  }, [copy])

  return (
    <span className="application-message-link">
      <a href={url} id={targetId} ref={linkRef} rel="noopener noreferrer" target="_blank">{url}</a>{' '}
      <button className="application-copy-link" command="--copy" commandfor={targetId} onClick={() => {
        if (!('CommandEvent' in window)) void copy()
      }} type="button">Salin tautan</button>
      <span className="application-copy-feedback" role="status">{feedback}</span>
    </span>
  )
}

export default function ApplicationText({ text }) {
  if (!text) return null
  const pieces = []
  let cursor = 0
  for (const match of text.matchAll(webUrl)) {
    const url = match[0].replace(/[.,;!?]+$/, '')
    pieces.push(text.slice(cursor, match.index))
    pieces.push(<LinkWithCopy key={match.index} url={url} />)
    cursor = match.index + url.length
  }
  pieces.push(text.slice(cursor))
  return <span className="application-message">{pieces}</span>
}
