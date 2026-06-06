/**
 * Format facility name for invoice display (PDF and email only)
 * Strips internal facility number prefix while preserving original database value
 * 
 * @param {string} rawName - Raw facility name from database
 * @returns {string} - Formatted facility name for invoice display
 * 
 * Example: "#23 Vita Bella Elderly Care III" -> "Vita Bella Elderly Care III"
 */
export function formatFacilityDisplayName(rawName) {
  if (!rawName) return rawName;
  return rawName.replace(/^#\d+\s*/, '');
}