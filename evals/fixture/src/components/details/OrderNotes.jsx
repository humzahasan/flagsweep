import { useStoredState } from '../../hooks/useStoredState.js'

export default function OrderNotes({ orderId }) {
  const [note, setNote] = useStoredState(`orders.note.${orderId}`, '')

  return (
    <section>
      <h3>
        <label htmlFor="note">Team note</label>
      </h3>
      <textarea
        id="note"
        rows={3}
        placeholder="Only your team sees this"
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
    </section>
  )
}
