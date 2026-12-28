import { readFileSync } from 'node:fs';
import path from 'node:path';
import { newDb } from 'pg-mem';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/monchantier/constants', () => ({
  products: [
    {
      id: 1,
      fr: 'Ciment',
      en: 'Cement',
      unitFr: 'sac',
      unitEn: 'bag',
      prices: { USD: 10, CDF: 28500 },
      img: 'cement.jpg',
      fallback: 'cement.jpg',
    },
  ],
  services: [],
}));

const mem = newDb({ autoCreateForeignKeyIndices: true });
const schema = readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
mem.public.none(schema);
const { Pool } = mem.adapters.createPg();
vi.mock('pg', () => ({ Pool }));
process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';

let createProduct: typeof import('./productStore').createProduct;
let decrementStock: typeof import('./productStore').decrementStock;
let restockItems: typeof import('./productStore').restockItems;
let getProduct: typeof import('./productStore').getProduct;
let reserveStock: typeof import('./productStore').reserveStock;
let commitStockReservation: typeof import('./productStore').commitStockReservation;
let releaseStockReservation: typeof import('./productStore').releaseStockReservation;

beforeAll(async () => {
  ({ createProduct, decrementStock, restockItems, getProduct, reserveStock, commitStockReservation, releaseStockReservation } = await import('./productStore'));
});

describe('decrementStock / restockItems', () => {
  it('decrements stock atomically when enough is available', async () => {
    const product = await createProduct({
      fr: 'Sable',
      en: 'Sand',
      unitFr: 'm3',
      unitEn: 'm3',
      priceUSD: 5,
      priceCDF: 14000,
      img: 'sand.jpg',
      stock: 10,
    });

    const result = await decrementStock([{ productId: product.id, quantity: 3 }]);
    expect(result.success).toBe(true);

    const updated = await getProduct(product.id);
    expect(updated?.stock).toBe(7);
  });

  it('rejects the whole batch (all-or-nothing) when one item is short', async () => {
    const productA = await createProduct({
      fr: 'Brique A',
      en: 'Brick A',
      unitFr: 'unité',
      unitEn: 'unit',
      priceUSD: 1,
      priceCDF: 2800,
      img: 'brick-a.jpg',
      stock: 5,
    });
    const productB = await createProduct({
      fr: 'Brique B',
      en: 'Brick B',
      unitFr: 'unité',
      unitEn: 'unit',
      priceUSD: 1,
      priceCDF: 2800,
      img: 'brick-b.jpg',
      stock: 2,
    });

    const result = await decrementStock([
      { productId: productA.id, quantity: 1 },
      { productId: productB.id, quantity: 10 },
    ]);

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.shortfalls).toEqual([{ productId: productB.id, requested: 10, available: 2 }]);
    }

    // Le produit A n'a pas été décrémenté malgré une quantité suffisante:
    // c'est tout ou rien.
    const updatedA = await getProduct(productA.id);
    expect(updatedA?.stock).toBe(5);
  });

  it('ignores products with untracked stock (null)', async () => {
    const product = await createProduct({
      fr: 'Service sur devis',
      en: 'Quote-based service',
      unitFr: 'unité',
      unitEn: 'unit',
      priceUSD: null,
      priceCDF: null,
      img: 'quote.jpg',
      stock: null,
    });

    const result = await decrementStock([{ productId: product.id, quantity: 99999 }]);
    expect(result.success).toBe(true);
  });

  it('restocks items back after a cancellation', async () => {
    const product = await createProduct({
      fr: 'Ciment gris',
      en: 'Grey cement',
      unitFr: 'sac',
      unitEn: 'bag',
      priceUSD: 10,
      priceCDF: 28500,
      img: 'cement-grey.jpg',
      stock: 4,
    });

    await decrementStock([{ productId: product.id, quantity: 4 }]);
    expect((await getProduct(product.id))?.stock).toBe(0);

    await restockItems([{ productId: product.id, quantity: 4 }]);
    expect((await getProduct(product.id))?.stock).toBe(4);
  });
});


describe('reserveStock / commitStockReservation', () => {
  it('reserves stock for 15 minutes and prevents another checkout from taking it', async () => {
    const product = await createProduct({
      fr: 'Bloc 15', en: 'Block 15', unitFr: 'pièce', unitEn: 'piece',
      priceUSD: 1, priceCDF: 2800, img: 'block.jpg', stock: 5,
    });
    const now = new Date('2026-12-28T10:00:00.000Z');
    const first = await reserveStock('order-a', [{ productId: product.id, quantity: 4 }], now);
    const second = await reserveStock('order-b', [{ productId: product.id, quantity: 2 }], now);
    expect(first.success).toBe(true);
    expect(first.success && first.expiresAt).toBe('2026-12-28T10:15:00.000Z');
    expect(second.success).toBe(false);
  });

  it('releases expired reservations automatically for a later checkout', async () => {
    const product = await createProduct({
      fr: 'Sable', en: 'Sand', unitFr: 'm3', unitEn: 'm3',
      priceUSD: 5, priceCDF: 14000, img: 'sand.jpg', stock: 3,
    });
    await reserveStock('expired-order', [{ productId: product.id, quantity: 3 }], new Date('2026-12-28T10:00:00.000Z'));
    const later = await reserveStock('new-order', [{ productId: product.id, quantity: 3 }], new Date('2026-12-28T10:16:00.000Z'));
    expect(later.success).toBe(true);
  });

  it('commits a reservation exactly once', async () => {
    const product = await createProduct({
      fr: 'Brique', en: 'Brick', unitFr: 'pièce', unitEn: 'piece',
      priceUSD: 1, priceCDF: 2800, img: 'brick.jpg', stock: 8,
    });
    await reserveStock('paid-order', [{ productId: product.id, quantity: 3 }]);
    const first = await commitStockReservation('paid-order');
    const second = await commitStockReservation('paid-order');
    expect(first.success).toBe(true);
    expect(second.success && second.alreadyCommitted).toBe(true);
    expect((await getProduct(product.id))?.stock).toBe(5);
  });

  it('releases a reservation when checkout is cancelled', async () => {
    const product = await createProduct({
      fr: 'Gravier', en: 'Gravel', unitFr: 'm3', unitEn: 'm3',
      priceUSD: 8, priceCDF: 22000, img: 'gravel.jpg', stock: 6,
    });
    await reserveStock('cancelled-order', [{ productId: product.id, quantity: 6 }]);
    await releaseStockReservation('cancelled-order');
    const next = await reserveStock('next-order', [{ productId: product.id, quantity: 6 }]);
    expect(next.success).toBe(true);
  });

  it('does not commit an expired reservation after a late payment', async () => {
    const product = await createProduct({
      fr: 'Tout venant', en: 'Aggregate', unitFr: 'm3', unitEn: 'm3',
      priceUSD: 7, priceCDF: 19000, img: 'aggregate.jpg', stock: 4,
    });
    await reserveStock('late-order', [{ productId: product.id, quantity: 2 }], new Date('2026-12-28T10:00:00.000Z'));
    const result = await commitStockReservation('late-order', new Date('2026-12-28T10:16:00.000Z'));
    expect(result.success).toBe(false);
    expect((await getProduct(product.id))?.stock).toBe(4);
  });
});
