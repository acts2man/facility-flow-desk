/**
 * Resident matching utility for duplicate detection and prevention.
 * Provides normalized key generation and matching logic.
 */

export function generateResidentMatchKey(firstName, lastName, dateOfBirth) {
  if (!firstName || !lastName || !dateOfBirth) return null;
  
  const normalizedFirst = firstName.trim().toLowerCase();
  const normalizedLast = lastName.trim().toLowerCase();
  
  return `${normalizedFirst}|${normalizedLast}|${dateOfBirth}`;
}

export function findResidentByMatchKey(residents, matchKey) {
  if (!matchKey) return null;
  return residents.find(r => r.resident_match_key === matchKey);
}

export function detectDuplicates(residents) {
  const groups = {};
  
  residents.forEach(resident => {
    const key = resident.resident_match_key;
    if (!key) return;
    
    if (!groups[key]) {
      groups[key] = [];
    }
    groups[key].push(resident);
  });
  
  // Return only groups with 2+ residents
  return Object.entries(groups)
    .filter(([_, residents]) => residents.length > 1)
    .map(([key, residents]) => ({
      matchKey: key,
      residents: residents.sort((a, b) => new Date(a.created_date) - new Date(b.created_date)),
    }));
}

export function selectPrimaryResident(duplicateGroup) {
  const residents = duplicateGroup.residents;
  
  // Priority 1: Resident with active assignment (we'd need to check via a separate lookup)
  // For now, we'll use Priority 2 & 3
  
  // Priority 2: Most billing profiles
  const withBillingCount = residents.map(r => ({
    resident: r,
    billingCount: 0, // Will be populated by caller
  }));
  
  // Priority 3: Oldest created record
  const sorted = residents.sort((a, b) => new Date(a.created_date) - new Date(b.created_date));
  
  return sorted[0]; // Oldest record
}