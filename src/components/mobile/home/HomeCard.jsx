import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { useCanOpen } from "@/hooks/useCanOpen";

// Standard tap-to-drill-down card used on every mobile home variant.
//
// @param {object} props
// @param {string} props.title          shown as the header
// @param {string} [props.subtitle]     small grey text under the title
// @param {string} [props.to]           if provided AND the person's role may open that page, the whole card is a
//                                      Link with a chevron; otherwise the card is shown without a link
// @param {any}    [props.icon]         lucide icon component for the header
// @param {"default"|"warning"|"danger"} [props.tone]
// @param {boolean} [props.loading]     if true, shows a skeleton instead of children
// @param {any}    [props.children]
export default function HomeCard({ title, subtitle = null, to: requestedTo = null, icon: Icon = null, tone = "default", loading = false, children = null }) {
  const canOpen = useCanOpen();
  const to = requestedTo && canOpen(requestedTo) ? requestedTo : null;
  const toneClass =
    tone === "danger"
      ? "border-destructive/30"
      : tone === "warning"
        ? "border-amber-500/30"
        : "border-border";

  const iconClass =
    tone === "danger"
      ? "text-destructive"
      : tone === "warning"
        ? "text-amber-600"
        : "text-primary";

  const Header = (
    <div className="flex items-center gap-2 px-4 pt-4 pb-2">
      {Icon ? <Icon className={`w-4 h-4 ${iconClass}`} /> : null}
      <div className="flex-1 min-w-0">
        <h2 className="text-sm font-semibold text-foreground truncate">{title}</h2>
        {subtitle ? <p className="text-[11px] text-muted-foreground truncate mt-0.5">{subtitle}</p> : null}
      </div>
      {to ? <ChevronRight className="w-4 h-4 text-muted-foreground/60 shrink-0" /> : null}
    </div>
  );

  const Body = (
    <div className="px-4 pb-4">
      {loading ? (
        <div className="space-y-2 animate-pulse">
          <div className="h-4 bg-muted rounded w-1/2" />
          <div className="h-3 bg-muted rounded w-3/4" />
        </div>
      ) : (
        children
      )}
    </div>
  );

  const cardClass = `bg-card border ${toneClass} rounded-xl shadow-sm overflow-hidden`;

  if (to) {
    return (
      <Link to={to} className={`${cardClass} block hover:bg-accent/40 transition-colors`}>
        {Header}
        {Body}
      </Link>
    );
  }
  return (
    <div className={cardClass}>
      {Header}
      {Body}
    </div>
  );
}
