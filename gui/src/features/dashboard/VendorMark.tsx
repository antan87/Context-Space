import { Activity, ChartColumn, Cloud, CodeXml, CreditCard, Database, FolderGit2, Globe, Mail, Package, ShoppingCart, Sun, Users, type LucideIcon } from 'lucide-react';
import type { Vendor, VendorIcon } from '../../../../src/shared/dashboard.js';
import { cn } from '../../lib/utils.js';

const ICONS: Record<VendorIcon, LucideIcon> = {
  activity: Activity, chart: ChartColumn, cloud: Cloud, code: CodeXml, database: Database, globe: Globe, mail: Mail, money: CreditCard,
  package: Package, repository: FolderGit2, shop: ShoppingCart, sun: Sun, users: Users,
};

/** The picture of a source. Its name is always beside it or in its tooltip. */
export function VendorMark({ vendor, small }: { vendor?: Pick<Vendor, 'name' | 'icon'>; small?: boolean }) {
  const Icon = ICONS[vendor?.icon ?? 'database'];
  return (
    <span title={vendor?.name} aria-hidden="true" className={cn('flex shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary', small ? 'size-5' : 'size-8')}>
      <Icon className={small ? 'size-3' : 'size-4'} />
    </span>
  );
}
