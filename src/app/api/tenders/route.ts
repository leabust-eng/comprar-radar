import { NextResponse } from 'next/server';
import { getCachedDashboardDataset } from '@/lib/google-sheets';

export async function GET() {
  const dataset = await getCachedDashboardDataset();
  return NextResponse.json(dataset);
}
