/**
 * A resonance: one transiting body touching one natal point, as a real
 * interval in time rather than a day that happened to be sampled.
 *
 * What this replaces: the prototype sampled once per day at local noon
 * (transit-calculator.js:35-39) and asked "is the orb within 1 degree on this
 * sample?". An aspect is then either present or absent on a given day, its
 * "exact" moment is whichever noon happened to be closest, and the activation
 * window is a flat 30 days for every body.
 *
 * Here each contact carries:
 *   - the instant it enters orb, and the instant it leaves
 *   - the exact contact, found by root-finding to sub-second precision
 *   - a continuous intensity peaking at that contact
 *   - which pass it is, when a retrograde loop crosses the same degree more
 *     than once
 *
 * The scan step adapts to the body. The prototype used one day for Neptune
 * (five times finer than needed) and one day for the Moon (fifty times too
 * coarse, which is why it could not track the Moon at all).
 */

import { BODIES, type BodyId } from '../ephemeris/bodies.js';
import { bodyState, lonSpeedAt, type JulianDayUT } from '../ephemeris/swe.js';
import { signedSeparation, wrap180 } from '../math/angle.js';
import { brentRoot } from '../math/rootfind.js';
import { ASPECTS, type AspectId } from '../domain/orb-policy.js';
import { orbFalloff } from '../domain/scoring-v2.js';
import type { TierId } from '../domain/timescales.js';

/**
 * One body touching one longitude, as a real interval in time.
 *
 * Tier-free on purpose: this is the physics — orb intervals and an exact
 * contact for a moving body against a fixed target — and it applies equally
 * to a transit against a natal point (the funnel's concern, which tags a
 * tier) and to a body against its OWN natal position (a planetary return,
 * which has no tier at all). `Resonance` below adds the funnel's tag; nothing
 * about finding the contact itself needed it.
 */
export interface Contact {
  readonly body: BodyId;
  /** The natal point touched. For a return, the body's own name. */
  readonly member: string;
  readonly aspect: AspectId;
  /**
   * Which of the two contacts of a non-symmetric aspect. A square meets a
   * natal point at +90 and at -90; the prototype's unsigned distance merged
   * them into one blob.
   */
  readonly side: 1 | -1;
  readonly enterJd: number;
  readonly exitJd: number;
  /** Exact contact, to the tolerance root-finding achieved. */
  readonly exactJd: number;
  /** Honest uncertainty on `exactJd`, in days. */
  readonly precisionDays: number;
  /** Peak intensity, always 1 at the exact contact. Present for symmetry. */
  readonly intensityAtPeak: number;
  readonly durationDays: number;
}

export interface Resonance extends Contact {
  readonly tier: TierId;
}

export interface ContactOptions {
  readonly orbDeg: number;
  readonly aspects: readonly AspectId[];
  /** Root-finding tolerance in days. 1e-6 is about 0.086 seconds. */
  readonly toleranceDays?: number;
}

export interface ResonanceOptions extends ContactOptions {
  readonly tier: TierId;
}

/**
 * Scan step, from the body's own maximum speed.
 *
 * Nyquist-style: never advance more than 40% of the orb width, so a contact
 * cannot be stepped over. For a 1-degree orb this gives Mars 0.7 days and
 * Neptune 20 days, against the prototype's flat 1 day for both.
 */
export function scanStepDays(body: BodyId, orbDeg: number): number {
  const speed = BODIES[body].maxSpeedDegPerDay;
  const ideal = (0.4 * orbDeg) / speed;
  // Bounded so a very slow body does not stride past a retrograde loop, and a
  // very fast one does not produce a pointlessly fine grid.
  return Math.min(Math.max(ideal, 0.02), 10);
}

/** Intensity of a contact at a given separation from exact. Peaks at 1. */
export function intensityAt(orb: number, maxOrb: number): number {
  return orbFalloff(Math.abs(orb), maxOrb);
}

/**
 * Every contact of one body against one longitude, over a window.
 *
 * Both contacts of a non-symmetric aspect are scanned separately. The
 * conjunction and opposition are symmetric and have one side each; scanning
 * both would double-count them.
 */
export interface ContactRequest {
  readonly body: BodyId;
  readonly member: string;
  readonly natalLon: number;
  readonly fromJd: JulianDayUT;
  readonly toJd: JulianDayUT;
  readonly options: ContactOptions;
}

export type ResonanceRequest = ContactRequest & { readonly options: ResonanceOptions };

/** One aspect, one side: scan for orb intervals and their exact contacts. */
function scanSide(request: ContactRequest, aspect: AspectId, side: 1 | -1): Contact[] {
  const { body, member, natalLon, fromJd, toJd, options } = request;
  const tolerance = options.toleranceDays ?? 1e-6;
  const step = scanStepDays(body, options.orbDeg);
  const angle = ASPECTS[aspect].angle;
  const found: Contact[] = [];

  const lonAt = (jd: number): number => bodyState(jd as JulianDayUT, body).lon;
  // Signed distance from the contact. Zero exactly at it; changes sign
  // through it, which is what makes root-finding possible.
  const f = (jd: number): number => signedSeparation(lonAt(jd), natalLon, angle, side);
  // Distance from the orb boundary. Negative inside orb.
  const g = (jd: number): number => Math.abs(f(jd)) - options.orbDeg;

  const close = (enterJd: number, exitJd: number): void => {
    const contact = findExactContact(f, enterJd, exitJd, tolerance);
    if (contact !== undefined) {
      found.push(buildContact({ body, member, aspect, side, enterJd, exitJd, contact }));
    }
  };

  let previousJd: number = fromJd;
  let previousG = g(previousJd);
  let enterJd: number | undefined = previousG <= 0 ? fromJd : undefined;

  for (let jd = fromJd + step; jd <= toJd; jd += step) {
    const currentG = g(jd);

    if (previousG > 0 && currentG <= 0) {
      enterJd = brentRoot(g, previousJd, jd, { tolerance }).x;
    } else if (previousG <= 0 && currentG > 0 && enterJd !== undefined) {
      close(enterJd, brentRoot(g, previousJd, jd, { tolerance }).x);
      enterJd = undefined;
    }

    previousJd = jd;
    previousG = currentG;
  }

  // A contact still inside orb when the window ends.
  if (enterJd !== undefined) close(enterJd, toJd);

  return found;
}

/**
 * Every contact of one body against one longitude — a return, its squares and
 * its opposition are exactly this, targeted at the body's own natal position
 * instead of a different natal point. No tier: a body meeting itself is not
 * part of the funnel's fractal, it is its own independent cycle.
 */
export function contactsFor(request: ContactRequest): Contact[] {
  const found: Contact[] = [];

  for (const aspect of request.options.aspects) {
    // Conjunction and opposition are symmetric and have one contact each;
    // scanning both sides would report every one of them twice.
    const sides: (1 | -1)[] = ASPECTS[aspect].symmetric ? [1] : [1, -1];
    for (const side of sides) found.push(...scanSide(request, aspect, side));
  }

  found.sort((a, b) => a.exactJd - b.exactJd);
  return found;
}

/** `contactsFor`, tagged with the funnel tier the caller is scanning at. */
export function resonancesFor(request: ResonanceRequest): Resonance[] {
  return contactsFor(request).map((contact) => ({ ...contact, tier: request.options.tier }));
}

/**
 * The exact contact inside an orb interval.
 *
 * `f` changes sign through the contact, so this is a root find rather than the
 * prototype's ternary search for a minimum of an unsigned distance. Where the
 * body enters and leaves orb on the same side without crossing — a near miss,
 * possible when a station falls inside the window — there is no root, and the
 * closest approach is returned instead.
 */
function findExactContact(
  f: (jd: number) => number,
  enterJd: number,
  exitJd: number,
  tolerance: number,
): { jd: number; precision: number } | undefined {
  const fEnter = f(enterJd);
  const fExit = f(exitJd);

  if (Math.sign(fEnter) !== Math.sign(fExit)) {
    const root = brentRoot(f, enterJd, exitJd, { tolerance: tolerance });
    return { jd: root.x, precision: root.precision };
  }

  // No sign change: the body approached and withdrew without reaching exact.
  // Sample for the closest approach and report the coarse precision honestly
  // rather than pretending to a root that does not exist.
  const samples = 32;
  const width = exitJd - enterJd;
  let bestJd = enterJd;
  let best = Math.abs(fEnter);

  for (let i = 1; i <= samples; i += 1) {
    const jd = enterJd + (width * i) / samples;
    const value = Math.abs(f(jd));
    if (value < best) {
      best = value;
      bestJd = jd;
    }
  }

  return { jd: bestJd, precision: width / samples };
}

/**
 * Every exact crossing inside one orb interval, in chronological order.
 *
 * `findExactContact` above answers a different question — one instant to stand
 * for the visit — and the funnel is tuned on that answer. A planetary return
 * publishes its passes as "every exact crossing", which is a count, and a
 * count needs every root. A station inside orb turns the body around: it can
 * cross the exact degree, go a little past, and cross it again without ever
 * leaving orb. Seen from the two ends of the interval that visit shows no sign
 * change at all, so it reads as a near miss — one date reported, one crossing
 * lost — while a real near miss gets a date although it never reached exact.
 *
 * Between two stations the longitude is monotone, so a stretch holds at most
 * one crossing and a sign change across it is exactly one root. The interval
 * is cut at its stations — the roots of the longitude speed — and each stretch
 * is tested on its own. A visit that never reaches exact returns an empty
 * list: a closest approach is not a crossing.
 *
 * The stations are looked for at the scan step. Two of them closer together
 * than one step would be missed, and with them a pair of crossings; no body
 * that retrogrades for weeks or months gets near that.
 */
export function exactCrossings(request: {
  readonly contact: Pick<Contact, 'body' | 'aspect' | 'side' | 'enterJd' | 'exitJd'>;
  readonly natalLon: number;
  readonly orbDeg: number;
  /** Root-finding tolerance in days. 1e-6 is about 0.086 seconds. */
  readonly toleranceDays?: number;
}): { jd: number; precision: number }[] {
  const { contact, natalLon, orbDeg } = request;
  const { body, side, enterJd, exitJd } = contact;
  const tolerance = request.toleranceDays ?? 1e-6;
  const angle = ASPECTS[contact.aspect].angle;
  if (!(exitJd > enterJd)) return [];

  const f = (jd: number): number =>
    signedSeparation(bodyState(jd as JulianDayUT, body).lon, natalLon, angle, side);

  const cuts = cutAtStations({ body, f, enterJd, exitJd, orbDeg, tolerance });
  const crossings: { jd: number; precision: number }[] = [];
  // An interval that opens exactly on the contact: only the natal placement
  // itself, at the birth instant of a conjunction scan.
  if (cuts[0]?.f === 0) crossings.push({ jd: enterJd, precision: 0 });

  for (let i = 1; i < cuts.length; i += 1) {
    const from = cuts[i - 1];
    const to = cuts[i];
    if (from === undefined || to === undefined) continue;

    if (to.f === 0) {
      crossings.push({ jd: to.jd, precision: 0 });
    } else if (from.f * to.f < 0) {
      const root = brentRoot(f, from.jd, to.jd, { tolerance });
      crossings.push({ jd: root.x, precision: root.precision });
    }
  }

  return crossings;
}

/**
 * Where an orb interval is cut into monotone stretches: every sample at the
 * scan step, plus every station between two samples. The samples alone would
 * already catch crossings a step apart; the stations are what catch two
 * crossings inside the same step.
 */
function cutAtStations(input: {
  body: BodyId;
  f: (jd: number) => number;
  enterJd: number;
  exitJd: number;
  orbDeg: number;
  tolerance: number;
}): { jd: number; f: number }[] {
  const { body, f, enterJd, exitJd, orbDeg, tolerance } = input;
  const width = exitJd - enterJd;
  const speed = (jd: number): number => lonSpeedAt(jd as JulianDayUT, body);
  const sampleAt = (jd: number): { jd: number; f: number; speed: number } => ({
    jd,
    f: f(jd),
    speed: speed(jd),
  });

  const stretches = Math.max(4, Math.ceil(width / scanStepDays(body, orbDeg)));
  let previous = sampleAt(enterJd);
  const cuts: { jd: number; f: number }[] = [previous];

  for (let i = 1; i <= stretches; i += 1) {
    const current = sampleAt(i === stretches ? exitJd : enterJd + (width * i) / stretches);
    if (previous.speed * current.speed < 0) {
      const station = brentRoot(speed, previous.jd, current.jd, { tolerance }).x;
      cuts.push({ jd: station, f: f(station) });
    }
    cuts.push(current);
    previous = current;
  }

  return cuts;
}

function buildContact(input: {
  body: BodyId;
  member: string;
  aspect: AspectId;
  side: 1 | -1;
  enterJd: number;
  exitJd: number;
  contact: { jd: number; precision: number };
}): Contact {
  const { body, member, aspect, side, enterJd, exitJd, contact } = input;

  return {
    body,
    member,
    aspect,
    side,
    enterJd,
    exitJd,
    exactJd: contact.jd,
    precisionDays: contact.precision,
    intensityAtPeak: 1,
    durationDays: exitJd - enterJd,
  };
}

/** Intensity of a resonance at an arbitrary instant inside its window. */
export function intensityOfAt(
  resonance: Resonance,
  jd: number,
  natalLon: number,
  orbDeg: number,
): number {
  if (jd < resonance.enterJd || jd > resonance.exitJd) return 0;
  const lon = bodyState(jd as JulianDayUT, resonance.body).lon;
  const angle = ASPECTS[resonance.aspect].angle;
  const separation = wrap180(lon - natalLon - resonance.side * angle);
  return intensityAt(separation, orbDeg);
}
