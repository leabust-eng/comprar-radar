import { getCachedDashboardDataset } from '@/lib/google-sheets';
import { DashboardClient } from '@/components/DashboardClient';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const initialDataset = await getCachedDashboardDataset();
  return <DashboardClient initialDataset={initialDataset} />;
}
