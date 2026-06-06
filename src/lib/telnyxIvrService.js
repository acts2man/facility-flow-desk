// Frontend utility library for Telnyx IVR service
// This is a client-side helper, not a backend function

import { base44 } from '@/api/base44Client';

/**
 * Look up facility and IVR menu by incoming Telnyx number
 */
export async function getFacilityIvrMenu(telnyxNumber) {
  return await base44.functions.invoke('getFacilityIvrMenuFunction', {
    telnyxNumber,
  });
}

/**
 * Create a facility with default IVR options
 */
export async function createFacilityWithDefaults(facilityData) {
  return await base44.functions.invoke('createFacilityWithDefaultsFunction', {
    ...facilityData,
  });
}

/**
 * Get all facilities
 */
export async function getFacilities(isActive = null) {
  return await base44.functions.invoke('getFacilitiesFunction', {
    isActive,
  });
}

/**
 * Get a single facility
 */
export async function getFacility(facilityId) {
  return await base44.functions.invoke('getFacilityFunction', {
    facilityId,
  });
}

/**
 * Update a facility
 */
export async function updateFacility(facilityId, updates) {
  return await base44.functions.invoke('updateFacilityFunction', {
    facilityId,
    updates,
  });
}

/**
 * Delete a facility
 */
export async function deleteFacility(facilityId) {
  return await base44.functions.invoke('deleteFacilityFunction', {
    facilityId,
  });
}

/**
 * Get IVR options for a facility
 */
export async function getFacilityIvrOptions(facilityId, isActive = null) {
  return await base44.functions.invoke('getFacilityIvrOptionsFunction', {
    facilityId,
    isActive,
  });
}

/**
 * Create an IVR option
 */
export async function createIvrOption(ivrData) {
  return await base44.functions.invoke('createIvrOptionFunction', {
    ...ivrData,
  });
}

/**
 * Update an IVR option
 */
export async function updateIvrOption(optionId, updates) {
  return await base44.functions.invoke('updateIvrOptionFunction', {
    optionId,
    updates,
  });
}

/**
 * Delete an IVR option
 */
export async function deleteIvrOption(optionId) {
  return await base44.functions.invoke('deleteIvrOptionFunction', {
    optionId,
  });
}