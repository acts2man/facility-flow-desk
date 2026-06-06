import { useIsMobile } from "@/hooks/use-mobile";

// Picks `mobileView` or `desktopView` based on the < 768px breakpoint.
// Use this in pages whose mobile and desktop layouts are structurally
// different enough that branching with Tailwind responsive utilities
// would be more confusing than two parallel JSX trees.
//
// For pages that only need minor responsive tweaks, prefer Tailwind
// prefixes (md:, lg:) instead — this component is for cases where the
// information architecture itself changes.
export default function ResponsiveContainer({ mobileView, desktopView }) {
  const isMobile = useIsMobile();
  return isMobile ? mobileView : desktopView;
}
