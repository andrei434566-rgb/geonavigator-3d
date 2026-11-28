(function (root) {
  "use strict";

  const DEG = Math.PI / 180;
  const LENGTH = 1000;
  const STEP = 20;
  const HALF_WIDTH = 240;
  const DATUM = 2045;
  const MAX_PITCH = 8;
  const FAULT_X = 560;
  const HORIZON = 7;
  const BEAM_WIDTH = 16;

  const scenarios = {
    flat: { name: "Ровный пласт", description: "Почти горизонтальный коллектор для контрольного опыта.", fault: false },
    fold: { name: "Складчатый пласт", description: "Глубина коллектора меняется по длине участка и поперёк него.", fault: false },
    fault: { name: "Пласт со сбросом", description: "На разломе пласт смещён по глубине, дальше его мощность уменьшается.", fault: true },
  };

  function bedAt(scenario, thickness, x, y, forecast = false, block = x >= FAULT_X) {
    const phase = 2 * Math.PI * x / LENGTH;
    let center = DATUM + 0.012 * y;
    if (scenario === "flat") center += (forecast ? 0.5 : 1.3) * Math.sin(phase) + (forecast ? -0.7 : 0);
    if (scenario === "fold") {
      center += forecast ? -1.2 + 10 * Math.sin(1.43 * phase - 0.07) : 15 * Math.sin(1.43 * phase) - 3.3 * Math.sin(2.2 * phase);
      center += (forecast ? 0.011 : 0.026) * y * Math.sin(phase + 0.25);
    }
    if (scenario === "fault") {
      center += (forecast ? 4.5 : 7) * Math.sin(1.2 * phase) + (forecast ? -1 : 0);
      center += block ? (forecast ? 7 : 13) : 0;
      const pinch = Math.exp(-(((x - 785) / 135) ** 2));
      thickness *= 1 - (forecast ? 0.25 : 0.45) * pinch;
    }
    return { center, top: center - thickness / 2, bottom: center + thickness / 2, thickness };
  }

  function gaussian(seed) {
    let state = seed >>> 0;
    function uniform() {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return (state + 0.5) / 4294967296;
    }
    return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
  }

  // Two endpoint angles define a constant-curvature arc in a vertical plane.
  function arc(from, endPitch, distance = STEP) {
    const start = from.pitch * DEG;
    const end = endPitch * DEG;
    const halfTurn = (end - start) / 2;
    const middle = (start + end) / 2;
    const length = distance / (Math.cos(middle) * (halfTurn === 0 ? 1 : Math.sin(halfTurn) / halfTurn));
    return {
      start: from,
      end: { s: from.s + distance, z: from.z + distance * Math.tan(middle), pitch: endPitch },
      length,
      dls: Math.abs(endPitch - from.pitch) * 30 / length,
    };
  }

  function pointOn(segment, fraction) {
    const { start, end } = segment;
    if (fraction === 0) return start;
    if (fraction === 1) return end;
    const angle = Math.asin((1 - fraction) * Math.sin(start.pitch * DEG) + fraction * Math.sin(end.pitch * DEG));
    const distance = (end.s - start.s) * fraction;
    return { s: start.s + distance, z: start.z + distance * Math.tan((start.pitch * DEG + angle) / 2), pitch: angle / DEG };
  }

  function choosePitch(start, limit, predict) {
    const maxTurn = limit * STEP / 30;
    const increments = [-maxTurn, -maxTurn / 2, 0, maxTurn / 2, maxTurn];
    let beam = [{ point: start, cost: 0, first: start.pitch }];

    for (let ahead = 0; ahead < HORIZON && start.s + ahead * STEP < LENGTH; ahead++) {
      const s = start.s + ahead * STEP;
      const samples = [0.25, 0.5, 0.75, 1].map(fraction => predict(s + STEP * fraction));
      const candidates = new Map();
      for (const candidate of beam) {
        for (const increment of increments) {
          const pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, candidate.point.pitch + increment));
          const section = arc(candidate.point, pitch);
          let cost = candidate.cost + 0.035 * ((pitch - candidate.point.pitch) / maxTurn) ** 2;
          for (const [index, bed] of samples.entries()) {
            const point = pointOn(section, (index + 1) / 4);
            const relativeDepth = Math.abs(point.z - bed.center) / (bed.thickness / 2);
            const outside = Math.max(0, relativeDepth - 1);
            cost += (0.24 * relativeDepth ** 2 + 2.8 * outside + 1.8 * outside ** 2) / samples.length;
          }
          const key = `${Math.round(section.end.z * 4)},${Math.round(pitch * 1000)}`;
          if (!candidates.has(key) || cost < candidates.get(key).cost) {
            candidates.set(key, { point: section.end, cost, first: ahead === 0 ? pitch : candidate.first });
          }
        }
      }
      beam = [...candidates.values()].sort((a, b) => a.cost - b.cost).slice(0, BEAM_WIDTH);
    }

    return beam[0].first;
  }

  function run(options) {
    const angle = options.azimuth * DEG;
    const toXY = s => ({ x: s * Math.cos(angle), y: s * Math.sin(angle) });
    function sampleBed(s, forecast = false, block) {
      const { x, y } = toXY(s);
      return bedAt(options.scenario, options.thickness, x, y, forecast, block);
    }
    const noise = gaussian(options.seed);
    const initial = { s: 0, z: sampleBed(0, true).center, pitch: 0 };
    let correction = 0;
    let point = initial;
    const baseline = [];
    const adaptive = [];
    const decisions = [];

    for (let s = 0; s <= LENGTH; s += STEP) {
      const forecast = sampleBed(s, true).center;
      // The simulator only passes the optimizer a synthetic observation at the current station.
      const measured = options.measure ? sampleBed(s).center + options.noise * noise() : null;
      if (measured !== null) correction = 0.55 * (measured - forecast) + 0.45 * correction;
      if (s === LENGTH) {
        decisions.push({ forecast, measured, correction, nextPitch: null });
        break;
      }

      const predict = distance => {
        const bed = sampleBed(distance, true);
        const shift = correction * Math.exp(-(distance - s) / 200);
        return { ...bed, center: bed.center + shift };
      };
      const nextPitch = choosePitch(point, options.dls, predict);
      const section = arc(point, nextPitch);
      decisions.push({ forecast, measured, correction, nextPitch });
      adaptive.push(section);
      baseline.push(arc({ ...initial, s }, 0));
      point = section.end;
    }

    // Accumulate arc length by subintervals of at most one horizontal metre.
    function summarize(segments) {
      let length = 0;
      let inBed = 0;
      let maxDls = 0;
      const stations = [{ ...initial, ...toXY(0), length, inBed, stepInBed: 0, dls: 0 }];
      for (const segment of segments) {
        let stepInBed = 0;
        const cells = Math.ceil(segment.end.s - segment.start.s);
        for (let cell = 0; cell < cells; cell++) {
          const midpoint = pointOn(segment, (cell + 0.5) / cells);
          const bed = sampleBed(midpoint.s);
          if (midpoint.z < bed.top || midpoint.z > bed.bottom) continue;
          const left = pointOn(segment, cell / cells);
          const right = pointOn(segment, (cell + 1) / cells);
          stepInBed += arc(left, right.pitch, right.s - left.s).length;
        }
        length += segment.length;
        inBed += stepInBed;
        maxDls = Math.max(maxDls, segment.dls);
        stations.push({ ...segment.end, ...toXY(segment.end.s), length, inBed, stepInBed, dls: segment.dls });
      }
      return { segments, stations, length, inBed, maxDls, percent: 100 * inBed / length };
    }

    return { options, baseline: summarize(baseline), adaptive: summarize(adaptive), decisions, toXY, sampleBed };
  }

  const model = { LENGTH, STEP, HALF_WIDTH, DATUM, FAULT_X, HORIZON, scenarios, bedAt, arc, pointOn, run };
  if (typeof module !== "undefined" && module.exports) module.exports = model;
  else root.GeoModel = model;
})(globalThis);
