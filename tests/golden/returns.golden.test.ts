/**
 * Planetary returns against the real ephemeris, on the reference chart.
 *
 * The ages asserted here are MEASURED on 12 Aug 1987 Rome, not copied from
 * the conventional tables — and the two disagree in exactly the way the
 * vocabulary warns about. Chiron's first opposition lands at 13.8 years, not
 * the ~25 every introductory text quotes, because Chiron's orbit is markedly
 * eccentric and this natal position sits on the fast side of it. That gap is
 * the reason the engine root-finds against the ephemeris instead of shipping
 * a table of ages.
 */

import { beforeAll, describe, expect, it } from 'vitest';

import { ASPECTS, ORB_POLICIES } from '../../src/domain/orb-policy.js';
import type { BodyId } from '../../src/ephemeris/bodies.js';
import {
  bodyState,
  jdFromUtc,
  setEphemerisPath,
  setForbidFallback,
  type JulianDayUT,
} from '../../src/ephemeris/swe.js';
import { signedSeparation } from '../../src/math/angle.js';
import {
  planetaryReturns,
  RETURN_BODIES,
  type PlanetaryReturn,
} from '../../src/transits/returns.js';
import { useRepoEphemeris } from '../helpers/ephem-path.js';

const EPHE_PATH = useRepoEphemeris();

let natalJd: JulianDayUT;
let horizonJd: JulianDayUT;
let natalLon: Map<BodyId, number>;
let events: PlanetaryReturn[];

/** The UTC calendar day of an instant: what an almanac would print. */
const dayOf = (jd: number): string =>
  new Date((jd - 2440587.5) * 86_400_000).toISOString().slice(0, 10);

/** One body's events for another birth instant, over 60 years. */
function eventsBornAt(
  utc: { year: number; month: number; day: number; hour: number; minute: number },
  body: BodyId,
): PlanetaryReturn[] {
  const birthJd = jdFromUtc(utc);
  return planetaryReturns({
    bodies: [body],
    natalLon: new Map([[body, bodyState(birthJd, body).lon]]),
    birthJd,
    toJd: (birthJd + 365.25 * 60) as JulianDayUT,
  });
}

function only(list: PlanetaryReturn[], aspect: string, side: 1 | -1): PlanetaryReturn {
  const found = list.filter((event) => event.aspect === aspect && event.side === side);
  const first = found[0];
  if (first === undefined || found.length !== 1) {
    throw new Error(`expected exactly one ${aspect} on side ${String(side)}`);
  }
  return first;
}

const ageOf = (event: PlanetaryReturn): number => (event.exactJd - natalJd) / 365.25;

function find(body: string, aspect: string, side: 1 | -1, occurrence: number): PlanetaryReturn {
  const found = events.find(
    (event) =>
      event.body === body &&
      event.aspect === aspect &&
      event.side === side &&
      event.occurrence === occurrence,
  );
  if (found === undefined) {
    throw new Error(
      `expected an event: ${body} ${aspect} side ${String(side)} occ ${String(occurrence)}`,
    );
  }
  return found;
}

beforeAll(() => {
  setEphemerisPath(EPHE_PATH);
  setForbidFallback(true);

  // 12 Aug 1987, 11:32 CEST Rome. One scan for the whole suite: a century of
  // four bodies costs about 1.2 seconds.
  natalJd = jdFromUtc({ year: 1987, month: 8, day: 12, hour: 9, minute: 32 });
  horizonJd = (natalJd + 365.25 * 100) as JulianDayUT;
  natalLon = new Map(RETURN_BODIES.map((id) => [id, bodyState(natalJd, id).lon]));

  events = planetaryReturns({ natalLon, birthJd: natalJd, toJd: horizonJd });
});

describe('the milestones land where the ephemeris puts them', () => {
  it('finds the first Saturn Return near age 29', () => {
    const saturnReturn = find('saturn', 'conjunction', 1, 1);
    expect(ageOf(saturnReturn)).toBeGreaterThan(28);
    expect(ageOf(saturnReturn)).toBeLessThan(30);
  });

  it('finds the Uranus opposition — the midlife marker — in the early 40s', () => {
    const midlife = find('uranus', 'opposition', 1, 1);
    expect(ageOf(midlife)).toBeGreaterThan(40);
    expect(ageOf(midlife)).toBeLessThan(45);
  });

  it('finds the Chiron Return around 50', () => {
    const chironReturn = find('chiron', 'conjunction', 1, 1);
    expect(ageOf(chironReturn)).toBeGreaterThan(49);
    expect(ageOf(chironReturn)).toBeLessThan(52);
  });

  it('shows Chiron eccentricity: this opposition is a decade early', () => {
    // ~25 by convention; 13.8 measured. The table would have been wrong.
    const opposition = find('chiron', 'opposition', 1, 1);
    expect(ageOf(opposition)).toBeGreaterThan(13);
    expect(ageOf(opposition)).toBeLessThan(15);
  });

  it('finds a Pluto waxing square but no Pluto return in a century', () => {
    expect(find('pluto', 'square', 1, 1)).toBeDefined();
    expect(events.some((event) => event.body === 'pluto' && event.aspect === 'conjunction')).toBe(
      false,
    );
  });

  it('orders one Saturn cycle: waxing square, opposition, waning square, return', () => {
    const waxing = find('saturn', 'square', 1, 1);
    const opposition = find('saturn', 'opposition', 1, 1);
    const waning = find('saturn', 'square', -1, 1);
    const saturnReturn = find('saturn', 'conjunction', 1, 1);

    expect(ageOf(waxing)).toBeLessThan(ageOf(opposition));
    expect(ageOf(opposition)).toBeLessThan(ageOf(waning));
    expect(ageOf(waning)).toBeLessThan(ageOf(saturnReturn));
  });
});

describe('the natal self-coincidence is not a return', () => {
  it('reports no conjunction at birth', () => {
    // At the birth instant every body IS its natal position. A scan that
    // started there and did not filter would report four "returns" at age
    // zero. Squares and oppositions cannot fake this — they start 90 and 180
    // degrees away — so only conjunctions need the check.
    for (const event of events) {
      if (event.aspect === 'conjunction') {
        expect(event.enterJd).toBeGreaterThan(natalJd);
      }
    }
  });

  it('still counts the first real return as occurrence 1', () => {
    // The filter must remove the birth artefact, not renumber what follows.
    const first = events.find((event) => event.body === 'saturn' && event.aspect === 'conjunction');
    expect(first?.occurrence).toBe(1);
  });
});

describe('retrograde passes fold into one occurrence', () => {
  it('reports the first Saturn Return as one event with multiple passes', () => {
    // Saturn stationed and reversed through the natal degree: three exact
    // crossings over ~292 days. Lived, that is one Saturn Return — the
    // occurrence counter must say 1, 2, 3 for the RETURNS of a lifetime, not
    // for the wobbles of a single one.
    expect(find('saturn', 'conjunction', 1, 1).passes.length).toBeGreaterThan(1);
  });

  it('numbers the second Saturn Return occurrence 2, near age 58', () => {
    const second = find('saturn', 'conjunction', 1, 2);
    expect(ageOf(second)).toBeGreaterThan(57);
    expect(ageOf(second)).toBeLessThan(60);
  });

  it('keeps every pass inside its occurrence window, in order', () => {
    for (const event of events) {
      expect(event.passes.length).toBeGreaterThan(0);
      for (const pass of event.passes) {
        expect(pass.exactJd).toBeGreaterThanOrEqual(event.enterJd);
        expect(pass.exactJd).toBeLessThanOrEqual(event.exitJd);
      }
      const sorted = [...event.passes].sort((a, b) => a.exactJd - b.exactJd);
      expect(event.passes).toEqual(sorted);
      // The representative instant is one of the passes, not an average.
      expect(event.passes.some((pass) => pass.exactJd === event.exactJd)).toBe(true);
    }
  });

  it('separates occurrences by at least an orbital period, per body and aspect', () => {
    const byKey = new Map<string, PlanetaryReturn[]>();
    for (const event of events) {
      const key = `${event.body}:${event.aspect}:${String(event.side)}`;
      byKey.set(key, [...(byKey.get(key) ?? []), event]);
    }

    for (const list of byKey.values()) {
      const sorted = [...list].sort((a, b) => a.exactJd - b.exactJd);
      for (let i = 1; i < sorted.length; i += 1) {
        const current = sorted[i];
        const previous = sorted[i - 1];
        if (current === undefined || previous === undefined) throw new Error('unreachable');
        const gapYears = (current.exactJd - previous.exactJd) / 365.25;
        // The shortest real gap in this set is Saturn's ~29.5-year period.
        expect(gapYears).toBeGreaterThan(20);
        expect(current.occurrence).toBe(previous.occurrence + 1);
      }
    }
  });
});

/**
 * `passes` promises every exact crossing, and the plan this engine was built
 * against asked for precisely that: "exactly 3" on a triple passage, "exactly
 * 5" on a quintuple one. Nothing checked the count, and it was wrong in both
 * directions. A stay inside orb that holds a station can cross the degree
 * twice — reported as one date, a day or two off — and a stay that turns back
 * short of the degree was listed as a pass although it never got there.
 *
 * The days below were cross-checked outside this codebase, with pyswisseph
 * sampling each window every 72 minutes: same count on every event of four
 * charts, every instant within three seconds.
 */
describe('a pass is an exact crossing, and nothing else', () => {
  it('puts every pass at zero separation', () => {
    for (const event of events) {
      const natal = natalLon.get(event.body);
      if (natal === undefined) throw new Error('unreachable: every event has a natal longitude');

      for (const pass of event.passes) {
        const lon = bodyState(pass.exactJd as JulianDayUT, event.body).lon;
        const off = signedSeparation(lon, natal, ASPECTS[event.aspect].angle, event.side);
        // A millionth of a day at Saturn's fastest is a ten-millionth of a degree.
        expect(Math.abs(off)).toBeLessThan(1e-5);
      }
    }
  });

  it('counts an odd number of passes wherever the horizon does not cut in', () => {
    // The body arrives on one side of the degree and leaves on the other, so
    // it crosses once, three times or five. Two or four is a miscount.
    for (const event of events) {
      if (event.exitJd >= horizonJd) continue;
      expect(event.passes.length % 2).toBe(1);
    }
  });

  it('does not list a stay inside orb that turns back before exact', () => {
    // Chiron comes within orb in September 2037, stations short of the degree
    // and withdraws; the return itself is the following June. The window
    // keeps the first stay. The passes do not.
    const chironReturn = find('chiron', 'conjunction', 1, 1);
    expect(chironReturn.passes.map((pass) => dayOf(pass.exactJd))).toEqual(['2038-06-17']);
    expect(dayOf(chironReturn.exactJd)).toBe('2038-06-17');
    expect(dayOf(chironReturn.enterJd).slice(0, 7)).toBe('2037-09');
  });

  it('finds both crossings of a stay that holds a station', () => {
    // Pluto's waxing square: four stays inside orb between 2027 and 2029.
    // The first and the last never reach the degree; the third reaches it
    // twice, retrograde in August and direct in December.
    const square = find('pluto', 'square', 1, 1);
    expect(square.passes.map((pass) => dayOf(pass.exactJd))).toEqual([
      '2028-02-14',
      '2028-08-11',
      '2028-12-22',
    ]);
    // The representative instant is the middle one: the retrograde crossing.
    expect(dayOf(square.exactJd)).toBe('2028-08-11');
  });

  it('counts a triple passage as exactly three', () => {
    // Neptune's waxing square, born 1 Oct 1985. A fourth stay inside orb, at
    // the turn of 2027, stops two thirds of a degree short: it stretches the
    // window into January and adds no pass.
    const square = only(
      eventsBornAt({ year: 1985, month: 10, day: 1, hour: 10, minute: 0 }, 'neptune'),
      'square',
      1,
    );
    expect(square.passes.map((pass) => dayOf(pass.exactJd))).toEqual([
      '2025-04-26',
      '2025-09-16',
      '2026-02-26',
    ]);
    expect(dayOf(square.exitJd).slice(0, 7)).toBe('2027-01');
  });

  it('counts a quintuple passage as exactly five', () => {
    // Born three months earlier, the same square is crossed five times: two
    // of its three stays inside orb hold a station, and two crossings each.
    const born = { year: 1985, month: 7, day: 1, hour: 10, minute: 0 };

    const neptune = only(eventsBornAt(born, 'neptune'), 'square', 1);
    expect(neptune.passes.map((pass) => dayOf(pass.exactJd))).toEqual([
      '2025-06-12',
      '2025-07-27',
      '2026-03-27',
      '2026-11-03',
      '2027-01-20',
    ]);

    const pluto = only(eventsBornAt(born, 'pluto'), 'square', 1);
    expect(pluto.passes.map((pass) => dayOf(pass.exactJd))).toEqual([
      '2024-04-07',
      '2024-05-28',
      '2025-01-29',
      '2025-08-22',
      '2025-12-03',
    ]);
  });
});

describe('the vocabulary is attached, not computed', () => {
  it('names every event of the four covered bodies', () => {
    for (const event of events) {
      expect(event.phase).toBeDefined();
      expect(event.phase?.title.toLowerCase()).toContain(event.body);
    }
  });

  it('distinguishes waxing from waning squares', () => {
    expect(find('saturn', 'square', 1, 1).phase?.id).toBe('saturn.square.waxing');
    expect(find('saturn', 'square', -1, 1).phase?.id).toBe('saturn.square.waning');
  });

  it('computes a body outside the vocabulary without naming it', () => {
    // The engine computes anything; the vocabulary names four. Jupiter's
    // return exists and is real — it just carries no phase label.
    const jupiterLon = new Map([['jupiter' as const, bodyState(natalJd, 'jupiter').lon]]);
    const jupiter = planetaryReturns({
      bodies: ['jupiter'],
      natalLon: jupiterLon,
      birthJd: natalJd,
      toJd: (natalJd + 365.25 * 15) as JulianDayUT,
    });

    const jupiterReturn = jupiter.find((event) => event.aspect === 'conjunction');
    if (jupiterReturn === undefined) throw new Error('expected a Jupiter return within 15 years');
    expect(ageOf(jupiterReturn)).toBeGreaterThan(11);
    expect(ageOf(jupiterReturn)).toBeLessThan(13);
    expect(jupiterReturn.phase).toBeUndefined();
  });
});

describe('independence from the funnel', () => {
  it('uses the cyclic policy: conjunction, opposition, square, no trine', () => {
    expect(Object.keys(ORB_POLICIES['layer1.cyclic']).sort()).toEqual([
      'conjunction',
      'opposition',
      'square',
    ]);
    for (const event of events) {
      expect(['conjunction', 'opposition', 'square']).toContain(event.aspect);
    }
  });

  it('skips a requested body with no natal longitude rather than guessing', () => {
    const result = planetaryReturns({
      bodies: ['saturn'],
      natalLon: new Map(),
      birthJd: natalJd,
      toJd: (natalJd + 365.25 * 40) as JulianDayUT,
    });
    expect(result).toEqual([]);
  });
});
