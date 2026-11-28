(function () {
  "use strict";

  const byId = id => document.getElementById(id);
  const form = byId("settings");
  const stationInput = byId("station");
  const sectionCanvas = byId("section");
  const volumeCanvas = byId("volume");
  const playButton = byId("play");
  const defaultCamera = { angle: -0.38, elevation: 0.63, zoom: 1 };
  const camera = { ...defaultCamera };
  const formatters = Array.from({ length: 3 }, (_, digits) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: digits, minimumFractionDigits: digits }));
  const number = (value, digits = 0) => formatters[digits].format(value);
  const signed = (value, digits = 0) => `${value > 0 ? "+" : ""}${number(value, digits)}`;
  let result;
  let timer;
  let drag = null;
  let drawFrame = 0;
  let isVolume = false;

  for (const [id, scenario] of Object.entries(GeoModel.scenarios)) {
    byId("scenario").add(new Option(scenario.name, id));
  }
  byId("scenario").value = "fold";
  stationInput.max = GeoModel.LENGTH / GeoModel.STEP;

  function settings() {
    return {
      scenario: byId("scenario").value,
      thickness: byId("thickness").valueAsNumber,
      dls: byId("dls").valueAsNumber,
      azimuth: byId("azimuth").valueAsNumber,
      noise: byId("noise").valueAsNumber,
      measure: byId("measure").checked,
      seed: byId("seed").valueAsNumber,
    };
  }

  function showSettings() {
    const options = settings();
    byId("scenario-description").textContent = GeoModel.scenarios[options.scenario].description;
    byId("thickness-value").textContent = `${number(options.thickness)} м`;
    byId("dls-value").textContent = `${number(options.dls, 1)}°/30 м`;
    byId("azimuth-value").textContent = `${signed(options.azimuth)}°`;
    byId("noise-value").textContent = `${number(options.noise, 1)} м`;
    byId("noise").disabled = !options.measure;
    const pending = result && Object.keys(options).some(key => options[key] !== result.options[key]);
    const status = byId("calculation-status");
    status.dataset.pending = Boolean(pending);
    status.textContent = pending ? "Параметры изменены. Пересчитайте траектории." : `Шаг расчёта ${GeoModel.STEP} м по горизонтали`;
  }

  function showResults() {
    const { baseline, adaptive } = result;
    byId("baseline-pct").textContent = `${number(baseline.percent, 1)} %`;
    byId("adaptive-pct").textContent = `${number(adaptive.percent, 1)} %`;
    const gain = Math.round((adaptive.percent - baseline.percent) * 10) / 10 || 0;
    byId("gain").textContent = signed(gain, 1);
    byId("gain").classList.toggle("accent", gain > 0);
    byId("gain").classList.toggle("negative", gain < 0);
    for (const [name, route] of Object.entries({ baseline, adaptive })) {
      byId(`${name}-length`).textContent = number(route.length, 1);
      byId(`${name}-in-bed`).textContent = number(route.inBed, 1);
      byId(`${name}-dls`).textContent = number(route.maxDls, 2);
    }
  }

  function draw() {
    if (drawFrame) return;
    drawFrame = requestAnimationFrame(() => {
      drawFrame = 0;
      if (!result) return;
      const index = stationInput.valueAsNumber;
      const showForecast = byId("show-forecast").checked;
      if (isVolume) GeoCharts.volume(volumeCanvas, result, index, showForecast, camera);
      else GeoCharts.section(sectionCanvas, result, index, showForecast);
    });
  }

  function showPosition() {
    const index = stationInput.valueAsNumber;
    const point = result.adaptive.stations[index];
    const step = result.decisions[index];
    const bed = result.sampleBed(point.s);
    let location = "в пласте";
    if (point.z < bed.top) location = "выше кровли";
    if (point.z > bed.bottom) location = "ниже подошвы";

    byId("position").textContent = `${number(point.s)} / ${number(GeoModel.LENGTH)} м`;
    stationInput.setAttribute("aria-valuetext", `${number(point.s)} метров по горизонтали`);
    const prediction = `прогноз центра ${number(step.forecast + step.correction, 1)} м`;
    const observation = step.measured === null ? "измерения выключены" : `измерение ${number(step.measured, 1)} м`;
    const next = step.nextPitch === null ? "участок пройден" : `наклон к концу следующего шага ${signed(step.nextPitch, 1)}°`;
    byId("decision").textContent = `Забой ${number(point.z, 1)} м (${location}) · ${observation} · ${prediction} · ${next}`;
    draw();
  }

  function stop() {
    window.clearInterval(timer);
    timer = undefined;
    playButton.textContent = "▶";
    playButton.setAttribute("aria-label", "Воспроизвести бурение");
  }

  function calculate() {
    stop();
    result = GeoModel.run(settings());
    stationInput.value = stationInput.max;
    showSettings();
    showResults();
    showPosition();
  }

  function exportCSV() {
    const rows = [["Сценарий", "Мощность, м", "Предел, °/30 м", "Угол к X, °", "Измерения", "Шум σ, м", "Начальное число генератора",
      "Стратегия", "Шаг", "Расстояние по горизонтали, м", "X, м", "Y, м", "Глубина, м", "Наклон от горизонтали, °",
      "Длина ствола от начала участка, м", "Длина в пласте на шаге, м", "Длина в пласте от начала участка, м", "Искривление на шаге, °/30 м",
      "Кровля истинная, м", "Подошва истинная, м", "Прогноз центра до коррекции, м", "Измерение центра у забоя, м", "Прогноз центра после коррекции, м"]];
    const options = result.options;
    const decimal = (value, precision = 6) => value === null ? "" : value.toFixed(precision).replace(".", ",");
    for (const [name, route] of [["Прямая", result.baseline], ["Оптимизированная", result.adaptive]]) {
      for (const [index, point] of route.stations.entries()) {
        const bed = result.sampleBed(point.s);
        const decision = route === result.adaptive ? result.decisions[index] : null;
        rows.push([
          GeoModel.scenarios[options.scenario].name, options.thickness, decimal(options.dls, 1), options.azimuth,
          options.measure ? "да" : "нет", options.measure ? decimal(options.noise, 1) : "", options.seed,
          name, index, point.s, decimal(point.x), decimal(point.y), decimal(point.z), decimal(point.pitch), decimal(point.length),
          decimal(point.stepInBed), decimal(point.inBed), decimal(point.dls), decimal(bed.top), decimal(bed.bottom),
          decision ? decimal(decision.forecast) : "", decision ? decimal(decision.measured) : "",
          decision ? decimal(decision.forecast + decision.correction) : "",
        ]);
      }
    }
    const file = new Blob(["\uFEFF", rows.map(row => row.join(";")).join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = `geonavigator-${options.scenario}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function changeView(volume) {
    isVolume = volume;
    sectionCanvas.hidden = volume;
    volumeCanvas.hidden = !volume;
    byId("reset-view").hidden = !volume;
    byId("view-section").setAttribute("aria-pressed", String(!volume));
    byId("view-volume").setAttribute("aria-pressed", String(volume));
    draw();
  }

  function moveCamera(angle, elevation, factor = 1) {
    camera.angle += angle;
    camera.elevation = Math.max(0.15, Math.min(1.45, camera.elevation + elevation));
    camera.zoom = Math.max(0.55, Math.min(2.5, camera.zoom * factor));
    draw();
  }

  form.addEventListener("input", showSettings);
  form.addEventListener("submit", event => { event.preventDefault(); calculate(); });
  byId("view-section").addEventListener("click", () => changeView(false));
  byId("view-volume").addEventListener("click", () => changeView(true));
  byId("show-forecast").addEventListener("change", draw);
  byId("export").addEventListener("click", exportCSV);
  byId("reset-view").addEventListener("click", () => { Object.assign(camera, defaultCamera); draw(); });
  stationInput.addEventListener("input", () => { stop(); showPosition(); });
  playButton.addEventListener("click", () => {
    if (timer) { stop(); return; }
    if (stationInput.value === stationInput.max) stationInput.value = 0;
    showPosition();
    playButton.textContent = "Ⅱ";
    playButton.setAttribute("aria-label", "Приостановить бурение");
    timer = window.setInterval(() => {
      stationInput.stepUp();
      showPosition();
      if (stationInput.value === stationInput.max) stop();
    }, 115);
  });

  volumeCanvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    volumeCanvas.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY };
  });
  volumeCanvas.addEventListener("pointermove", event => {
    if (!drag || !event.isPrimary) return;
    moveCamera((event.clientX - drag.x) * 0.008, (drag.y - event.clientY) * 0.008);
    drag = { x: event.clientX, y: event.clientY };
  });
  volumeCanvas.addEventListener("lostpointercapture", () => { drag = null; });
  volumeCanvas.addEventListener("wheel", event => {
    if (document.activeElement !== volumeCanvas || event.ctrlKey) return;
    event.preventDefault();
    moveCamera(0, 0, event.deltaY < 0 ? 1.1 : 1 / 1.1);
  }, { passive: false });
  volumeCanvas.addEventListener("keydown", event => {
    const movement = { ArrowLeft: [-0.12, 0], ArrowRight: [0.12, 0], ArrowUp: [0, 0.12], ArrowDown: [0, -0.12], "+": [0, 0, 1.12], "=": [0, 0, 1.12], "-": [0, 0, 1 / 1.12] };
    if (!Object.hasOwn(movement, event.key)) return;
    event.preventDefault();
    moveCamera(...movement[event.key]);
  });

  new ResizeObserver(draw).observe(byId("plot"));
  calculate();
})();
