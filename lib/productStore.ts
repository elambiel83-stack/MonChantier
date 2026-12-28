import { products as seedProducts } from '@/components/monchantier/constants';
import { migrateStore, withStore } from './storeDb';
import type { PricingStatus } from './partnerPricing';
import { normalizeLegacyPricingStore } from './partnerPricingMigration';

export type StoredProduct = {
  id: number;
  fr: string;
  en: string;
  unitFr: string;
  unitEn: string;
  priceUSD: number | null;
  priceCDF: number | null;
  submittedPriceUSD: number | null;
  submittedPriceCDF: number | null;
  platformFeePercent: number;
  pricingStatus: PricingStatus;
  img: string;
  fallback: string;
  category: string;
  active: boolean;
  // null = stock non suivi (comportement historique, illimité). Un nombre
  // active le décrément atomique à la confirmation de paiement (voir
  // decrementStock) et empêche la survente.
  stock: number | null;
  // Absent = produit MonChantier (catalogue plateforme). Présent = produit
  // apporté par un partenaire (rôle "supplier"), identifié par son email.
  ownerIdentity?: string;
  createdAt: string;
  updatedAt: string;
};

type StockReservation = { items: Array<{ productId: number; quantity: number }>; expiresAt: string };
type ProductStoreModel = {
  products: StoredProduct[];
  nextId: number;
  reservations?: Record<string, StockReservation>;
  completedReservations?: string[];
};

const STORE_KEY = 'product-store';

function normalizeProductStore(store: ProductStoreModel): boolean {
  const normalized = { items: store.products, nextId: store.nextId };
  const changed = normalizeLegacyPricingStore(normalized);
  if (store.nextId !== normalized.nextId) store.nextId = normalized.nextId;
  return changed;
}

function buildSeedStore(): ProductStoreModel {
  const now = new Date().toISOString();
  const seeded: StoredProduct[] = seedProducts.map((p) => ({
    id: p.id,
    fr: p.fr,
    en: p.en,
    unitFr: p.unitFr,
    unitEn: p.unitEn,
    priceUSD: p.prices.USD,
    priceCDF: p.prices.CDF,
    submittedPriceUSD: p.prices.USD,
    submittedPriceCDF: p.prices.CDF,
    platformFeePercent: 0,
    pricingStatus: 'platform',
    img: p.img,
    fallback: p.fallback,
    category: p.category,
    active: true,
    stock: null,
    createdAt: now,
    updatedAt: now,
  }));
  const nextId = seeded.reduce((max, p) => Math.max(max, p.id), 0) + 1;
  return { products: seeded, nextId, reservations: {}, completedReservations: [] };
}

export async function listProducts(options?: { activeOnly?: boolean }): Promise<StoredProduct[]> {
  const store = await migrateStore(STORE_KEY, buildSeedStore, normalizeProductStore);
  return options?.activeOnly ? store.products.filter((p) => p.active) : store.products;
}

export async function getProduct(id: number): Promise<StoredProduct | null> {
  const store = await migrateStore(STORE_KEY, buildSeedStore, normalizeProductStore);
  return store.products.find((p) => p.id === id) || null;
}

export async function listProductsByOwner(ownerIdentity: string): Promise<StoredProduct[]> {
  const normalized = ownerIdentity.trim().toLowerCase();
  const store = await migrateStore(STORE_KEY, buildSeedStore, normalizeProductStore);
  return store.products.filter((p) => p.ownerIdentity === normalized);
}

export function createProduct(input: {
  fr: string;
  en: string;
  unitFr: string;
  unitEn: string;
  priceUSD: number | null;
  priceCDF: number | null;
  img: string;
  fallback?: string;
  category?: string;
  ownerIdentity?: string;
  submittedPriceUSD?: number | null;
  submittedPriceCDF?: number | null;
  platformFeePercent?: number;
  pricingStatus?: PricingStatus;
  active?: boolean;
  stock?: number | null;
}): Promise<StoredProduct> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    const now = new Date().toISOString();
    const product: StoredProduct = {
      id: store.nextId,
      fr: input.fr,
      en: input.en,
      unitFr: input.unitFr,
      unitEn: input.unitEn,
      priceUSD: input.priceUSD,
      priceCDF: input.priceCDF,
      submittedPriceUSD: input.submittedPriceUSD ?? input.priceUSD,
      submittedPriceCDF: input.submittedPriceCDF ?? input.priceCDF,
      platformFeePercent: input.platformFeePercent ?? 0,
      pricingStatus: input.pricingStatus ?? (input.ownerIdentity ? 'pending' : 'platform'),
      img: input.img,
      fallback: input.fallback || input.img,
      category: input.category || 'autres',
      active: input.active ?? !input.ownerIdentity,
      stock: input.stock ?? null,
      ownerIdentity: input.ownerIdentity?.trim().toLowerCase(),
      createdAt: now,
      updatedAt: now,
    };
    store.products.push(product);
    store.nextId += 1;
    return product;
  }, normalizeProductStore);
}

export type UpdateProductPatch = Partial<
  Pick<StoredProduct, 'fr' | 'en' | 'unitFr' | 'unitEn' | 'priceUSD' | 'priceCDF' | 'submittedPriceUSD' | 'submittedPriceCDF' | 'platformFeePercent' | 'pricingStatus' | 'img' | 'fallback' | 'category' | 'active' | 'stock'>
>;

export function updateProduct(id: number, patch: UpdateProductPatch): Promise<StoredProduct | null> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    const product = store.products.find((p) => p.id === id);
    if (!product) return null;
    Object.assign(product, patch, { updatedAt: new Date().toISOString() });
    return product;
  }, normalizeProductStore);
}

export function deleteProduct(id: number): Promise<boolean> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    const index = store.products.findIndex((p) => p.id === id);
    if (index === -1) return false;
    store.products.splice(index, 1);
    return true;
  }, normalizeProductStore);
}

export type StockShortfall = { productId: number; requested: number; available: number };
export type DecrementStockResult = { success: true } | { success: false; shortfalls: StockShortfall[] };

/**
 * Décrément atomique (tout-ou-rien) du stock pour une liste d'articles. Les
 * produits avec `stock === null` (non suivi) sont ignorés — c'est le
 * comportement historique par défaut, pour ne pas bloquer les articles ou
 * catalogues qui ne suivent pas de quantité. Verrouillé via withStore : deux
 * confirmations de paiement concurrentes sur le même produit ne peuvent pas
 * décrémenter en dessous de zéro.
 */
export function decrementStock(
  items: Array<{ productId: number; quantity: number }>
): Promise<DecrementStockResult> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    const shortfalls: StockShortfall[] = [];
    for (const item of items) {
      const product = store.products.find((p) => p.id === item.productId);
      if (!product || product.stock == null) continue;
      if (product.stock < item.quantity) {
        shortfalls.push({ productId: item.productId, requested: item.quantity, available: product.stock });
      }
    }
    if (shortfalls.length > 0) {
      return { success: false as const, shortfalls };
    }
    for (const item of items) {
      const product = store.products.find((p) => p.id === item.productId);
      if (!product || product.stock == null) continue;
      product.stock -= item.quantity;
      product.updatedAt = new Date().toISOString();
    }
    return { success: true as const };
  }, normalizeProductStore);
}

/** Restitue le stock d'une commande annulée (voir decrementStock). */
export function restockItems(items: Array<{ productId: number; quantity: number }>): Promise<void> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    for (const item of items) {
      const product = store.products.find((p) => p.id === item.productId);
      if (!product || product.stock == null) continue;
      product.stock += item.quantity;
      product.updatedAt = new Date().toISOString();
    }
  }, normalizeProductStore);
}


export const STOCK_RESERVATION_TTL_MS = 15 * 60 * 1000;
export type StockReservationResult =
  | { success: true; expiresAt: string }
  | { success: false; shortfalls: StockShortfall[] };

/** Réserve atomiquement les quantités suivies pendant 15 minutes. */
export function reserveStock(
  reference: string,
  items: Array<{ productId: number; quantity: number }>,
  now = new Date()
): Promise<StockReservationResult> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    store.reservations ||= {};
    store.completedReservations ||= [];
    const nowMs = now.getTime();
    for (const [key, reservation] of Object.entries(store.reservations)) {
      if (Date.parse(reservation.expiresAt) <= nowMs) delete store.reservations[key];
    }
    if (store.completedReservations.includes(reference) || store.reservations[reference]) {
      return { success: true as const, expiresAt: store.reservations[reference]?.expiresAt || now.toISOString() };
    }
    const aggregated = new Map<number, number>();
    for (const item of items) {
      if (!Number.isSafeInteger(item.productId) || item.productId <= 0 ||
          !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        return { success: false as const, shortfalls: [{ productId: item.productId, requested: item.quantity, available: 0 }] };
      }
      aggregated.set(item.productId, (aggregated.get(item.productId) || 0) + item.quantity);
    }
    const normalized = [...aggregated].map(([productId, quantity]) => ({ productId, quantity }));
    const shortfalls: StockShortfall[] = [];
    for (const item of normalized) {
      const product = store.products.find((p) => p.id === item.productId);
      if (!product || !product.active) {
        shortfalls.push({ productId: item.productId, requested: item.quantity, available: 0 });
        continue;
      }
      if (product.stock == null) continue;
      const reserved = Object.values(store.reservations).flatMap(r => r.items)
        .filter(i => i.productId === item.productId).reduce((sum, i) => sum + i.quantity, 0);
      const available = Math.max(0, product.stock - reserved);
      if (available < item.quantity) shortfalls.push({ productId: item.productId, requested: item.quantity, available });
    }
    if (shortfalls.length) return { success: false as const, shortfalls };
    const expiresAt = new Date(nowMs + STOCK_RESERVATION_TTL_MS).toISOString();
    store.reservations[reference] = { items: normalized, expiresAt };
    return { success: true as const, expiresAt };
  }, normalizeProductStore);
}

/** Libère une réservation non encore consommée (échec/annulation checkout). */
export function releaseStockReservation(reference: string): Promise<void> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    store.reservations ||= {};
    delete store.reservations[reference];
  }, normalizeProductStore);
}

export type CommitStockReservationResult =
  | { success: true; alreadyCommitted?: boolean }
  | { success: false; reason: 'missing_or_expired' | 'insufficient_stock'; shortfalls: StockShortfall[] };

/** Convertit une réservation en sortie de stock, une seule fois. */
export function commitStockReservation(reference: string, now = new Date()): Promise<CommitStockReservationResult> {
  return withStore(STORE_KEY, buildSeedStore, (store) => {
    store.reservations ||= {};
    store.completedReservations ||= [];
    if (store.completedReservations.includes(reference)) return { success: true as const, alreadyCommitted: true };
    const reservation = store.reservations[reference];
    if (!reservation || Date.parse(reservation.expiresAt) <= now.getTime()) {
      delete store.reservations[reference];
      return { success: false as const, reason: 'missing_or_expired' as const, shortfalls: [] };
    }
    const shortfalls: StockShortfall[] = [];
    for (const item of reservation.items) {
      const product = store.products.find(p => p.id === item.productId);
      if (!product || !product.active) {
        shortfalls.push({ productId: item.productId, requested: item.quantity, available: 0 });
      } else if (product.stock != null && product.stock < item.quantity) {
        shortfalls.push({ productId: item.productId, requested: item.quantity, available: product.stock });
      }
    }
    if (shortfalls.length) return { success: false as const, reason: 'insufficient_stock' as const, shortfalls };
    for (const item of reservation.items) {
      const product = store.products.find(p => p.id === item.productId);
      if (product?.stock != null) {
        product.stock -= item.quantity;
        product.updatedAt = now.toISOString();
      }
    }
    delete store.reservations[reference];
    store.completedReservations.push(reference);
    if (store.completedReservations.length > 10000) store.completedReservations.splice(0, store.completedReservations.length - 10000);
    return { success: true as const };
  }, normalizeProductStore);
}
