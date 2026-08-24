// ============================================================================
// The office names homes by NUMBER — "home 2", "home 12", "home 19". These are
// the two facts that make that work on /timesheets, and both fail silently:
//
//   1. home_number is TEXT in Postgres, so an unguarded sort puts #10 ahead of
//      #2 and the dropdown reads 10, 11, 12 … 2, 20, 21. Nobody reports that as
//      a bug; they just stop trusting the list.
//   2. ~19 facilities (the bed-lease / room-and-board records) carry no
//      home_number at all. They must label as the bare name — never "#null" —
//      and sort after every numbered home.
// ============================================================================
import { describe, it, expect, vi } from 'vitest';

// The helpers under test are pure, but the module imports the Supabase-backed
// client at load time — stub it out.
vi.mock('@/api/base44Client', () => ({ base44: {} }));

import { homeLabel, homeNumberOf, compareHome, rowsToCsv } from '@/lib/timesheetsData';

const home = (homeNumber, homeName) => ({ homeNumber, homeName });

describe('homeLabel — the number in front of the name', () => {
  it('renders "#2 Love and Serenity II"', () => {
    expect(homeLabel(home('2', 'Love and Serenity II'))).toBe('#2 Love and Serenity II');
  });

  it('leaves an unnumbered home as the bare name, never "#null"', () => {
    const label = homeLabel(home(null, 'House of Judah'));
    expect(label).toBe('House of Judah');
    expect(label).not.toContain('#');
  });

  it('treats an empty-string home_number as no number', () => {
    expect(homeLabel(home('  ', 'Share The Care'))).toBe('Share The Care');
    expect(homeNumberOf(home('  ', 'Share The Care'))).toBeNull();
  });

  it('trims the stored text rather than labelling "# 12"', () => {
    expect(homeLabel(home(' 12 ', 'Golden Heritage Senior Care III'))).toBe('#12 Golden Heritage Senior Care III');
  });
});

describe('compareHome — numeric, not alphabetical', () => {
  it('sorts 2, 4, 5 … 31 — never #10 before #2', () => {
    const shuffled = [
      home('10', 'Golden Residence Senior Care II'),
      home('2', 'Love and Serenity II'),
      home('31', 'Abundant Peace'),
      home('4', 'Golden Legacy Elderly Care III'),
      home('19', 'Villa Natomas Elderly Care'),
    ];
    expect([...shuffled].sort(compareHome).map(h => h.homeNumber)).toEqual(['2', '4', '10', '19', '31']);
  });

  it('puts every unnumbered home after every numbered one', () => {
    const mixed = [
      home(null, 'A Nurses Touch RCFE'),   // sorts first alphabetically, last by number
      home('31', 'Abundant Peace'),
      home(null, 'Zzz Guest Home'),
      home('2', 'Love and Serenity II'),
    ];
    expect([...mixed].sort(compareHome).map(h => h.homeName)).toEqual([
      'Love and Serenity II',
      'Abundant Peace',
      'A Nurses Touch RCFE',
      'Zzz Guest Home',
    ]);
  });

  it('breaks ties between unnumbered homes A–Z', () => {
    const two = [home(null, 'Senior Guest Home'), home(null, 'Good Hope Care Home')];
    expect([...two].sort(compareHome).map(h => h.homeName)).toEqual(['Good Hope Care Home', 'Senior Guest Home']);
  });
});

describe('rowsToCsv — the export carries the home number too', () => {
  // Same quote-aware line parser the other CSV tests use: cells can contain commas.
  const parseLine = (line) => {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
        } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const at = (row, name) => {
    const header = parseLine(rowsToCsv([]).split('\n')[0]);
    const i = header.indexOf(name);
    expect(i, `column "${name}" is present in the export`).toBeGreaterThan(-1);
    return parseLine(rowsToCsv([row]).split('\n')[1])[i];
  };
  const row = (extra) => ({
    caregiverName: 'Samantha Keni Makire',
    homeName: 'Golden Heritage Senior Care III',
    homeNumber: '12',
    llcName: 'Golden Heritage',
    workDate: '2026-08-12',
    statusLabel: 'Not submitted',
    tc: null,
    ...extra,
  });

  it('exports the Home column with the number, as the screen shows it', () => {
    expect(at(row(), 'Home')).toBe('#12 Golden Heritage Senior Care III');
  });

  it('repeats the number bare so a spreadsheet can sort on it', () => {
    expect(at(row(), 'Home #')).toBe('12');
  });

  it('exports an unnumbered home as the bare name and a blank number', () => {
    const r = row({ homeNumber: null, homeName: 'House of Judah' });
    expect(at(r, 'Home')).toBe('House of Judah');
    expect(at(r, 'Home #')).toBe('');
  });
});
