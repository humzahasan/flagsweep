import { useEffect, useRef, useState } from 'react'
import AppHeader from './components/AppHeader.jsx'
import SummaryCards from './components/SummaryCards.jsx'
import SelectionBar from './components/SelectionBar.jsx'
import Pagination from './components/Pagination.jsx'
import Toolbar from './components/filters/Toolbar.jsx'
import QuickFilters from './components/filters/QuickFilters.jsx'
import SavedViews from './components/filters/SavedViews.jsx'
import OrdersTable from './components/table/OrdersTable.jsx'
import DetailsPanel from './components/details/DetailsPanel.jsx'
import { useFlag } from './flags/useFlag.js'
import { useOrders } from './hooks/useOrders.js'
import { useOrderQuery } from './hooks/useOrderQuery.js'
import { useSelection } from './hooks/useSelection.js'
import { useStoredState } from './hooks/useStoredState.js'

/** Press "/" to jump to the search box. */
function useShortcuts(enabled, searchRef) {
  useEffect(() => {
    if (!enabled) return undefined
    const onKey = (event) => {
      const typing = event.target.closest?.('input, textarea, select')
      if (event.key === '/' && !typing) {
        event.preventDefault()
        searchRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [enabled, searchRef])
}

export default function App() {
  const liveUpdates = useFlag('live-updates')
  const summaryCards = useFlag('summary-cards')
  const quickFilters = useFlag('quick-filters')
  const savedViews = useFlag('saved-views')
  const keyboardShortcuts = useFlag('keyboard-shortcuts')

  const { orders, updates, markShipped } = useOrders({ live: liveUpdates })
  const view = useOrderQuery(orders)
  const selection = useSelection()
  const [density, setDensity] = useStoredState('orders.density', 'comfortable')
  const [openId, setOpenId] = useState(null)
  const searchRef = useRef(null)
  useShortcuts(keyboardShortcuts, searchRef)

  const openOrder = orders.find((order) => order.id === openId)
  const selectedOrders = orders.filter((order) => selection.selected.has(order.id))

  return (
    <>
      <AppHeader live={liveUpdates} updates={updates} />
      <main>
        <div className="page-title">
          <h1>Orders</h1>
          {savedViews && <SavedViews query={view.query} onApply={view.update} />}
        </div>
        {summaryCards && <SummaryCards orders={view.matches} />}
        <Toolbar
          view={view}
          searchRef={searchRef}
          density={density}
          onDensity={setDensity}
          exportRows={selectedOrders.length > 0 ? selectedOrders : view.matches}
          hasSelection={selectedOrders.length > 0}
        />
        {quickFilters && <QuickFilters query={view.query} onChange={view.update} />}
        <SelectionBar orders={selectedOrders} onClear={selection.clear} onShip={markShipped} />
        <OrdersTable view={view} selection={selection} density={density} openId={openId} onOpen={setOpenId} />
        <Pagination view={view} />
      </main>
      {openOrder && (
        <DetailsPanel
          key={openOrder.id}
          order={openOrder}
          orders={orders}
          onOpen={setOpenId}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  )
}
