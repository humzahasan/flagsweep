import { capitalise } from '../../lib/format.js'

const STEPS = ['pending', 'paid', 'shipped', 'delivered']

export default function StatusTimeline({ order }) {
  const refunded = order.status === 'refunded'
  const steps = refunded ? ['pending', 'paid', 'refunded'] : STEPS
  const reached = steps.indexOf(order.status)

  return (
    <section>
      <h3>Progress</h3>
      <ol className="timeline">
        {steps.map((step, index) => (
          <li key={step} className={index <= reached ? 'done' : undefined} aria-current={index === reached ? 'step' : undefined}>
            {capitalise(step)}
          </li>
        ))}
      </ol>
    </section>
  )
}
