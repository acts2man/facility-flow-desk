// The one client write of a lapse's notice date on an EXISTING lapse (the
// Insurance tab banner and the weekly check both use it). The database trigger
// then starts the 30-day clock (coverage_lapse_sync). Never overwrites a date.
import { base44 } from "@/api/base44Client";

export async function setLapseNoticeDate(lapse, noticeDate) {
  if (!lapse?.id || !noticeDate || lapse.notice_received_date) return false;
  await base44.entities.CoverageLapseEvent.update(lapse.id, { notice_received_date: noticeDate });
  return true;
}
