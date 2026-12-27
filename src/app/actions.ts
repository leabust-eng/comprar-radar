'use server';

import { revalidateTag } from 'next/cache';
import { getCachedDashboardDataset, LICITACIONES_CACHE_TAG } from '@/lib/google-sheets';
import type { DashboardDataset } from '@/types/comprar';

export async function refreshDatasetAction(): Promise<DashboardDataset> {
  revalidateTag(LICITACIONES_CACHE_TAG);
  return getCachedDashboardDataset();
}
