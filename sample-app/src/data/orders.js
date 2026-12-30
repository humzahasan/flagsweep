const products = [
  { sku: 'MUG-01', name: 'Stoneware mug', price: 18 },
  { sku: 'THR-02', name: 'Wool throw', price: 92 },
  { sku: 'LMP-03', name: 'Desk lamp', price: 64 },
  { sku: 'BRD-04', name: 'Oak serving board', price: 46 },
  { sku: 'CND-05', name: 'Soy candle set', price: 29 },
  { sku: 'APR-06', name: 'Linen apron', price: 38 },
  { sku: 'VAS-07', name: 'Glass vase', price: 55 },
  { sku: 'BSK-08', name: 'Woven basket', price: 34 },
  { sku: 'KTL-09', name: 'Pour-over kettle', price: 79 },
  { sku: 'CUS-10', name: 'Velvet cushion', price: 42 },
  { sku: 'CLK-11', name: 'Wall clock', price: 110 },
  { sku: 'PLN-12', name: 'Terracotta planter', price: 27 },
]

const firstNames = [
  'Amara', 'Ben', 'Chloe', 'Daniel', 'Elif', 'Farid', 'Grace', 'Hiro', 'Ines', 'Jonas',
  'Kavya', 'Liam', 'Mei', 'Noah', 'Olga', 'Priya', 'Rafael', 'Sofia', 'Tomas', 'Zainab',
]

const lastNames = [
  'Adeyemi', 'Becker', 'Costa', 'Dubois', 'Evans', 'Fischer', 'Garcia', 'Haddad', 'Ivanova',
  'Jensen', 'Kim', 'Lopez', 'Murphy', 'Nair', 'Okada', 'Petrov', 'Rossi', 'Silva', 'Turner', 'Walsh',
]

const cities = [
  'Austin', 'Boston', 'Chicago', 'Denver', 'Leeds', 'Lisbon', 'Lyon', 'Madison', 'Portland', 'Toronto',
]

export const statuses = ['pending', 'paid', 'shipped', 'delivered', 'refunded']
export const channels = ['Website', 'Phone', 'Marketplace', 'In store']

/** A small seeded generator, so every visit shows the same orders. */
function createRandom(seed) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (list) => list[Math.floor(next() * list.length)],
  }
}

/** The data is a fixed snapshot, so "today" is fixed too. */
export const AS_OF = new Date('2026-12-30T09:00:00Z')

const HOUR = 60 * 60 * 1000

function createOrders(count) {
  const random = createRandom(4021)
  let placedAt = AS_OF.getTime()
  return Array.from({ length: count }, (_, index) => {
    placedAt -= random.int(1, 16) * HOUR
    const product = random.pick(products)
    const quantity = random.int(1, 4)
    const first = random.pick(firstNames)
    const last = random.pick(lastNames)
    const age = AS_OF.getTime() - placedAt
    // Recent orders can't have been delivered yet.
    const status =
      age < 48 * HOUR
        ? random.pick(['pending', 'paid', 'paid'])
        : random.pick([...statuses.slice(1), 'delivered', 'delivered', 'shipped'])
    return {
      id: `FS-${10480 - index}`,
      customer: `${first} ${last}`,
      email: `${first}.${last}@example.com`.toLowerCase(),
      city: random.pick(cities),
      channel: random.pick(channels),
      product,
      quantity,
      total: product.price * quantity,
      cost: Math.round(product.price * quantity * (random.int(45, 70) / 100)),
      status,
      placedAt: new Date(placedAt).toISOString(),
    }
  })
}

export const orders = createOrders(208)
