import './startup-aura.css';

export function StartupAura({ loading = false, compact = false }: { loading?: boolean; compact?: boolean }) {
  const logoSize = compact ? 26 : 64;
  return (
    <div className="startup-aura" data-loading={loading} data-compact={compact} aria-hidden="true">
      <img src="/favicon.svg" alt="" width={logoSize} height={logoSize} />
    </div>
  );
}
