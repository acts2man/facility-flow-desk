import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The module imports the Supabase-backed client at load time; stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { CERTIFICATION_TEXT, certificationPoints } from '@/lib/timesheetsData';

// The frontend mirrors the caregiver certification so the preview drawer can show
// the exact attestation a caregiver signed. The authoritative copy lives in the
// timesheet-portal edge function. This test reads THAT source (never a hand-typed
// third copy) and fails if the two have drifted for the current version — which
// would put words next to a signature the caregiver never agreed to.
const here = path.dirname(fileURLToPath(import.meta.url));
const PORTAL_SRC = path.resolve(here, '../../../supabase/functions/timesheet-portal/index.ts');

function readEdgeCertification() {
  const src = fs.readFileSync(PORTAL_SRC, 'utf8');
  const versionMatch = src.match(/const\s+CERT_VERSION\s*=\s*"([^"]+)"/);
  const pointsMatch = src.match(/const\s+CERT_POINTS\s*=\s*(\[[\s\S]*?\]);/);
  if (!versionMatch) throw new Error(`Could not find CERT_VERSION in ${PORTAL_SRC}`);
  if (!pointsMatch) throw new Error(`Could not find CERT_POINTS in ${PORTAL_SRC}`);
  // The array is a plain list of double-quoted strings; strip a trailing comma so
  // it is valid JSON, then parse. No hand-copied strings enter this test.
  const json = pointsMatch[1].replace(/,(\s*\])/, '$1');
  return { version: versionMatch[1], points: JSON.parse(json) };
}

describe('certification text — frontend mirror matches the edge function', () => {
  it('the edge-function source is parseable (guards against a refactor breaking this check)', () => {
    const { version, points } = readEdgeCertification();
    expect(version).toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(Array.isArray(points)).toBe(true);
    expect(points.length).toBeGreaterThan(0);
  });

  it('the frontend has an entry for the edge function\'s CURRENT version', () => {
    const { version } = readEdgeCertification();
    expect(
      CERTIFICATION_TEXT[version],
      `src/lib/timesheetsData.js CERTIFICATION_TEXT is missing the current portal version "${version}". Add it in the same change that bumps CERT_VERSION.`,
    ).toBeDefined();
  });

  it('the frontend text EXACTLY matches the edge function CERT_POINTS for the current version', () => {
    const { version, points } = readEdgeCertification();
    expect(
      CERTIFICATION_TEXT[version],
      `Certification drift: src/lib/timesheetsData.js version "${version}" does not match CERT_POINTS in the timesheet-portal edge function. These MUST be identical.`,
    ).toEqual(points);
  });

  it('certificationPoints returns that exact text for the current version', () => {
    const { version, points } = readEdgeCertification();
    expect(certificationPoints(version)).toEqual(points);
  });
});
