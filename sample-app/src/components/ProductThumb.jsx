import { useState } from 'react'
import { useFlag } from '../flags/useFlag.js'

export default function ProductThumb({ product }) {
  // Support turns this off when the image host is down, so rows don't wait on broken pictures.
  const remoteImages = useFlag('remote-images')
  const [failed, setFailed] = useState(false)

  if (remoteImages && !failed) {
    return (
      <img
        className="thumb"
        src={`https://images.fernhill.example/products/${product.sku}.jpg`}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span className="thumb" aria-hidden="true">
      {product.sku.slice(0, 1)}
    </span>
  )
}
