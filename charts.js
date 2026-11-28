(function () {
  "use strict";

  const { LENGTH, HALF_WIDTH, DATUM, FAULT_X, bedAt, pointOn, scenarios } = GeoModel;
  const color = { mint: "#73efc1", orange: "#ffc298", purple: "#bdace9", text: "#adbed1", grid: "#6b81934b" };
  const faceColors = ["#344455", "#496275", "#88693e", "#3e4159"];

  function begin(canvas) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.font = '12px "Segoe UI", sans-serif';
    return { ctx, width, height };
  }

  function path(ctx, points) {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
  }

  function stroke(ctx, points, paint, width = 1, pattern = []) {
    path(ctx, points);
    ctx.strokeStyle = paint;
    ctx.lineWidth = width;
    ctx.setLineDash(pattern);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function fill(ctx, points, paint, edge) {
    path(ctx, points);
    ctx.closePath();
    ctx.fillStyle = paint;
    ctx.fill();
    if (edge) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }

  function dot(ctx, [x, y], size, paint) {
    ctx.beginPath();
    ctx.arc(x, y, size, 0, 2 * Math.PI);
    ctx.fillStyle = paint;
    ctx.fill();
  }

  function linePoints(route, station, project) {
    const points = [project(route.stations[0])];
    for (const segment of route.segments.slice(0, station)) {
      for (const fraction of [0.25, 0.5, 0.75, 1]) points.push(project(pointOn(segment, fraction)));
    }
    return points;
  }

  function samples(start, end, spacing) {
    const count = Math.max(1, Math.ceil((end - start) / spacing));
    return Array.from({ length: count + 1 }, (_, i) => start + (end - start) * i / count);
  }

  function forecastSeries(result, station, start, end, block) {
    const stationS = result.adaptive.stations[station].s;
    const { correction } = result.decisions[station];
    return samples(start, end, 5).map(s => ({
      s,
      z: result.sampleBed(s, true, block).center + (s < stationS ? 0 : correction * Math.exp(-(s - stationS) / 200)),
    }));
  }

  function forecastParts(result, station, intervals) {
    // The original model is visible behind the station. Only the forecast ahead is updated.
    const stationS = result.adaptive.stations[station].s;
    return intervals.flatMap(([start, end, block]) => {
      const parts = [];
      if (start < stationS) {
        const originalEnd = Math.min(end, stationS);
        parts.push(samples(start, originalEnd, 5).map(s => ({ s, z: result.sampleBed(s, true, block).center })));
      }
      if (end > stationS) parts.push(forecastSeries(result, station, Math.max(start, stationS), end, block));
      return parts;
    });
  }

  function section(canvas, result, station, showForecast) {
    const { ctx, width, height } = begin(canvas);
    const fault = scenarios[result.options.scenario].fault;
    const faultS = FAULT_X / result.toXY(1).x;
    const intervals = fault ? [[0, faultS, false], [faultS, LENGTH, true]] : [[0, LENGTH, false]];
    const geology = intervals.map(([start, end, block]) => samples(start, end, 5).map(s => ({ s, ...result.sampleBed(s, false, block) })));
    const beds = geology.flat();
    const depths = [...result.baseline.stations, ...result.adaptive.stations].map(p => p.z);
    const step = width < 470 ? 20 : 10;
    const min = Math.floor(Math.min(...beds.map(b => b.top - 11), ...depths) / step) * step;
    const max = Math.ceil(Math.max(...beds.map(b => b.bottom + 8), ...depths) / step) * step;
    const margin = { left: 49, top: 26, right: 17, bottom: 50 };
    const bottom = height - margin.bottom;
    const right = width - margin.right;
    const x = s => margin.left + s / LENGTH * (right - margin.left);
    const y = z => margin.top + (z - min) / (max - min) * (bottom - margin.top);
    const project = p => [x(p.s), y(p.z)];
    const bands = [b => min, b => b.top - 8, b => b.top, b => b.bottom, b => max];
    const shades = ["#263847", "#365063", "#795e3d", "#303349"];
    for (const side of geology) {
      for (let layer = 0; layer < shades.length; layer++) {
        const roof = side.map(b => [x(b.s), y(bands[layer](b))]);
        const floor = side.map(b => [x(b.s), y(bands[layer + 1](b))]);
        fill(ctx, [...roof, ...floor.reverse()], shades[layer]);
        if (layer === 2) {
          stroke(ctx, roof, "#c9a06c", 1.2);
          stroke(ctx, floor, "#c9a06c", 1.2);
        }
      }
    }

    ctx.fillStyle = color.text;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let z = min; z <= max; z += step) {
      stroke(ctx, [[margin.left, y(z)], [right, y(z)]], color.grid);
      ctx.fillText(String(z), margin.left - 7, y(z));
    }
    ctx.textAlign = "center";
    const tick = width < 510 ? 250 : 200;
    for (let s = 0; s <= LENGTH; s += tick) {
      stroke(ctx, [[x(s), margin.top], [x(s), bottom]], color.grid);
      ctx.fillText(String(s), x(s), bottom + 14);
    }
    ctx.fillText("Расстояние по горизонтали, м", (margin.left + right) / 2, height - 13);
    ctx.textAlign = "left";
    ctx.fillText("Глубина, м", margin.left, 12);

    if (fault) {
      stroke(ctx, [[x(faultS), margin.top], [x(faultS), bottom]], "#f4d3b196", 1.3, [4, 4]);
      ctx.fillText("Сброс", x(faultS) + 6, margin.top + 12);
    }
    if (showForecast) {
      for (const points of forecastParts(result, station, intervals)) stroke(ctx, points.map(project), color.purple, 1.8, [2, 5]);
    }

    const flat = linePoints(result.baseline, station, project);
    const optimized = linePoints(result.adaptive, station, project);
    const tip = optimized.at(-1);
    if (station < result.adaptive.segments.length) {
      stroke(ctx, [[tip[0], margin.top], [tip[0], bottom]], "#c3d2e58c", 1, [3, 4]);
    }
    stroke(ctx, optimized, "#0b1726bb", 5.5);
    stroke(ctx, flat, color.orange, 4, [7, 5]);
    stroke(ctx, optimized, color.mint, 2.6);
    dot(ctx, flat.at(-1), 3.3, color.orange);
    dot(ctx, tip, 6, "#17333c");
    dot(ctx, tip, 3.5, color.mint);
  }

  function volume(canvas, result, station, showForecast, camera) {
    const { ctx, width, height } = begin(canvas);
    const { scenario, thickness } = result.options;
    const hasFault = scenarios[scenario].fault;
    const intervals = hasFault ? [[0, FAULT_X, false], [FAULT_X, LENGTH, true]] : [[0, LENGTH, false]];
    const cos = Math.cos(camera.angle);
    const sin = Math.sin(camera.angle);
    const elevationSin = Math.sin(camera.elevation);
    const elevationCos = Math.cos(camera.elevation);
    const exaggeration = 4;

    function project([x, y, z]) {
      const u = (x - LENGTH / 2) * cos - y * sin;
      const v = (x - LENGTH / 2) * sin + y * cos;
      const depth = (z - DATUM) * exaggeration;
      return [u, v * elevationSin + depth * elevationCos, v * elevationCos - depth * elevationSin];
    }

    function layers(x, y, block) {
      const bed = bedAt(scenario, thickness, x, y, false, block);
      return [bed.top - 19, bed.top - 8, bed.top, bed.bottom, bed.bottom + 14].map(z => project([x, y, z]));
    }

    const faces = [];
    function face(vertices, paint, edge) {
      faces.push({ vertices, paint, edge, depth: vertices.reduce((sum, point) => sum + point[2], 0) / vertices.length });
    }
    function wall(a, b) {
      for (const [layer, paint] of faceColors.entries()) {
        face([a[layer], b[layer], b[layer + 1], a[layer + 1]], paint, `${paint}e0`);
      }
    }

    const yValues = samples(-HALF_WIDTH, HALF_WIDTH, 60);
    for (const [start, end, block] of intervals) {
      const xValues = samples(start, end, 35);
      const rows = xValues.map(x => yValues.map(y => layers(x, y, block)));
      for (let i = 0; i < rows.length - 1; i++) {
        const a = rows[i];
        const b = rows[i + 1];
        for (let j = 0; j < yValues.length - 1; j++) {
          face([a[j][0], b[j][0], b[j + 1][0], a[j + 1][0]], "#344858", "#56728457");
        }
        wall(a[0], b[0]);
        wall(a.at(-1), b.at(-1));
      }
      for (const row of [rows[0], rows.at(-1)]) {
        for (let j = 0; j < row.length - 1; j++) wall(row[j], row[j + 1]);
      }
    }
    const modelPoints = faces.flatMap(face => face.vertices);
    for (const route of [result.baseline, result.adaptive]) {
      for (const { x, y, z } of route.stations) modelPoints.push(project([x, y, z]));
    }
    const xs = modelPoints.map(point => point[0]);
    const ys = modelPoints.map(point => point[1]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const scale = Math.min((width - 32) / (maxX - minX), (height - 68) / (maxY - minY)) * camera.zoom;
    const screen = ([x, y]) => [width / 2 + (x - (minX + maxX) / 2) * scale, (height - 24) / 2 + (y - (minY + maxY) / 2) * scale];
    faces.sort((a, b) => a.depth - b.depth);
    for (const { vertices, paint, edge } of faces) fill(ctx, vertices.map(screen), paint, edge);

    const bore = p => {
      const { x, y } = result.toXY(p.s);
      return screen(project([x, y, p.z]));
    };
    if (showForecast) {
      const intervalsAlongWell = intervals.map(([start, end, block]) => [start / result.toXY(1).x, Math.min(end / result.toXY(1).x, LENGTH), block]);
      for (const points of forecastParts(result, station, intervalsAlongWell)) stroke(ctx, points.map(bore), color.purple, 1.6, [2, 5]);
    }
    const flat = linePoints(result.baseline, station, bore);
    const optimized = linePoints(result.adaptive, station, bore);
    stroke(ctx, optimized, "#0b1726bb", 5);
    stroke(ctx, flat, color.orange, 3.8, [6, 5]);
    stroke(ctx, optimized, color.mint, 2.5);
    dot(ctx, flat.at(-1), 3, color.orange);
    dot(ctx, optimized.at(-1), 3.7, color.mint);

    ctx.fillStyle = color.text;
    ctx.fillText("Траектории видны сквозь породу", 13, height - 31);
    ctx.fillText("Вертикальный масштаб ×4", 13, height - 13);
  }

  window.GeoCharts = { section, volume };
})();
