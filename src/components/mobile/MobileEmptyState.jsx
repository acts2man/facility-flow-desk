// Compact empty-state placeholder for card bodies.
// Used both for "no data yet" (e.g., zero alerts) and "coming soon" cards
// where the underlying entity doesn't exist yet.
//
// @param {object} props
// @param {string} props.title           short headline (e.g., "All clear")
// @param {string} [props.subtitle]      optional secondary line
// @param {any}    [props.icon]          optional lucide icon component
// @param {"muted"|"comingSoon"} [props.tone]
export default function MobileEmptyState({ title, subtitle = null, icon: Icon = null, tone = "muted" }) {
  const iconClass = tone === "comingSoon" ? "text-amber-500" : "text-muted-foreground/60";
  return (
    <div className="flex items-start gap-2 py-1">
      {Icon ? <Icon className={`w-4 h-4 mt-0.5 ${iconClass} shrink-0`} /> : null}
      <div className="min-w-0">
        <p className="text-sm text-foreground">{title}</p>
        {subtitle ? <p className="text-[11px] text-muted-foreground mt-0.5">{subtitle}</p> : null}
      </div>
    </div>
  );
}
