'use strict';

/* exported
  PROCESS_LIST_LIMIT, formatCapacity, formatConnectionLabel, formatConnectionState,
  formatPercent, formatProcessValue, formatRate, formatUptime, initializeMonitoring,
  formatMonitoringTime, monitoringDisplayState,
  initializeProcessSort, initializeProcessView, lastConnections, lastProcesses, numeric,
  processSortKey, processViewKey, pushHistory, renderConnections, renderCoreLoads,
  renderMonitoring, renderProcesses, setMeter, setProcessSortKey, setProcessView,
  setStackedMeter, setWarningState, sortProcesses, sparklinePoints, telemetryHistory,
  updateClock
*/

const telemetryHistory = {
  cpu: [],
  networkDown: [],
  networkUp: [],
  gpu: []
};
// Mirrors PROCESS_LIST_LIMIT in src/main.js — the payload carries leaders of
// every sortable column (up to ~3x this), so the renderer re-trims after sorting.
const PROCESS_LIST_LIMIT = 14;
const MONITORING_STALE_AFTER_MS = 10_000;
let lastSuccessfulSampleAt = null;
let processSortKey = 'cpuPercent';
let lastProcesses = [];
let processViewKey = 'process';
let lastConnections = [];
// Whether this platform can report these at all — set from the monitoring
// sample's energyAvailable/connectionsAvailable (see src/main/monitoring.js;
// both are macOS-only capabilities, always false on Linux/Docker). Default
// true so the buttons start visible and only disappear once a sample says
// otherwise, same as the rest of the telemetry column already does (nothing
// hides before the first sample lands).
let energyAvailable = true;
let connectionsAvailable = true;

const CONNECTION_STATE_ABBREVIATIONS = {
  ESTABLISHED: 'EST',
  LISTEN: 'LISTEN',
  SYN_SENT: 'SYN',
  SYN_RCVD: 'SYN',
  CLOSE_WAIT: 'CLOSE',
  FIN_WAIT_1: 'FIN',
  FIN_WAIT_2: 'FIN',
  CLOSING: 'CLOSING',
  LAST_ACK: 'LACK',
  TIME_WAIT: 'TIME',
  CLOSED: 'CLOSED',
  OPEN: 'OPEN'
};

function numeric(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatPercent(value, digits = 0) {
  const number = numeric(value);
  return number === null ? '--' : `${number.toFixed(digits)}%`;
}

function formatCapacity(bytes) {
  const value = numeric(bytes);
  if (value === null) return '--';
  const gibibytes = value / (1024 ** 3);
  return gibibytes >= 100 ? `${gibibytes.toFixed(0)} GB` : `${gibibytes.toFixed(1)} GB`;
}

function formatRate(bytesPerSecond) {
  const value = numeric(bytesPerSecond);
  if (value === null) return '--';
  if (value >= 1024 ** 3) return `${(value / (1024 ** 3)).toFixed(1)} GB/s`;
  if (value >= 1024 ** 2) return `${(value / (1024 ** 2)).toFixed(1)} MB/s`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB/s`;
  return `${Math.round(value)} B/s`;
}

function formatUptime(totalSeconds) {
  const seconds = numeric(totalSeconds);
  if (seconds === null) return '--';
  const totalMinutes = Math.floor(Math.max(seconds, 0) / 60);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return `${days}D ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function formatMonitoringTime(timestamp) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return 'BRAK PRÓBKI';
  return `OST. POMIAR ${date.toLocaleTimeString('pl-PL', { hour12: false })}`;
}

function monitoringDisplayState({ sampleAt = null, status = 'waiting', now = Date.now(), staleAfterMs = MONITORING_STALE_AFTER_MS } = {}) {
  if (status === 'offline') return 'OFFLINE';
  if (sampleAt === null || !Number.isFinite(Number(sampleAt))) return 'WAITING';
  if (now - Number(sampleAt) >= staleAfterMs) return 'STALE';
  if (status === 'partial') return 'PARTIAL';
  return 'LIVE';
}

function pushHistory(history, value, limit = 42) {
  history.push(Math.max(numeric(value) ?? 0, 0));
  if (history.length > limit) history.splice(0, history.length - limit);
}

function sparklinePoints(values, height, maximum = null) {
  if (values.length === 0) return `0,${height} 100,${height}`;
  const scaleMaximum = Math.max(maximum ?? Math.max(...values), 1);
  return values.map((value, index) => {
    const x = values.length === 1 ? 100 : (index / (values.length - 1)) * 100;
    const y = height - (Math.min(value, scaleMaximum) / scaleMaximum) * (height - 2);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
}

function setMeter(id, percent) {
  const value = numeric(percent);
  document.getElementById(id).style.transform = `scaleX(${value === null ? 0 : Math.min(Math.max(value, 0), 100) / 100})`;
}

function setStackedMeter(id, offsetPercent, sizePercent) {
  const clamp = (value) => Math.min(Math.max(numeric(value) ?? 0, 0), 100);
  const offset = clamp(offsetPercent);
  const size = Math.min(clamp(sizePercent), 100 - offset);
  const element = document.getElementById(id);
  element.style.left = `${offset}%`;
  element.style.width = `${size}%`;
}

function setWarningState(element, enabled) {
  element.classList.toggle('is-warning', enabled);
}

function renderCoreLoads(cores) {
  const container = document.getElementById('cpuCores');
  container.replaceChildren();
  if (!Array.isArray(cores) || cores.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'hud-label core-empty';
    empty.textContent = 'CORE DATA N/A';
    container.append(empty);
    return;
  }

  cores.forEach((load, index) => {
    const core = document.createElement('span');
    core.className = 'core-cell';
    core.title = `Core ${index + 1}: ${formatPercent(load, 0)}`;
    core.setAttribute('aria-label', core.title);
    const level = document.createElement('span');
    level.style.transform = `scaleY(${Math.min(Math.max(numeric(load) ?? 0, 0), 100) / 100})`;
    core.append(level);
    container.append(core);
  });
}

// Nulls (no energy sample yet for that pid) always sort to the bottom,
// regardless of sort direction — there's only one direction, descending.
function sortProcesses(processes, sortKey) {
  return [...processes].sort((left, right) => {
    const leftValue = numeric(left[sortKey]);
    const rightValue = numeric(right[sortKey]);
    if (leftValue === null && rightValue === null) return 0;
    if (leftValue === null) return 1;
    if (rightValue === null) return -1;
    return rightValue - leftValue;
  });
}

function formatProcessValue(processInfo, sortKey) {
  if (sortKey === 'energyImpact') {
    const value = numeric(processInfo.energyImpact);
    return value === null ? '--' : value.toFixed(1);
  }
  return formatPercent(processInfo[sortKey], 1);
}

function renderProcesses(processes, sortKey = processSortKey) {
  const list = document.getElementById('processList');
  list.replaceChildren();
  if (!Array.isArray(processes) || processes.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'process-empty hud-label';
    empty.textContent = 'PROCESS DATA N/A';
    list.append(empty);
    return;
  }

  const visible = sortProcesses(processes, sortKey).slice(0, PROCESS_LIST_LIMIT);
  visible.forEach((processInfo, index) => {
    const row = document.createElement('li');
    row.className = 'process-row';

    const rank = document.createElement('span');
    rank.className = 'process-rank';
    rank.textContent = String(index + 1).padStart(2, '0');

    const name = document.createElement('span');
    name.className = 'process-name';
    name.textContent = typeof processInfo.name === 'string' ? processInfo.name : 'UNKNOWN';
    name.title = name.textContent;

    const value = document.createElement('span');
    value.className = 'process-cpu';
    value.textContent = formatProcessValue(processInfo, sortKey);

    row.append(rank, name, value);
    list.append(row);
  });
}

function setProcessSortKey(sortKey) {
  if (sortKey === processSortKey) return;
  processSortKey = sortKey;
  document.querySelectorAll('#processSortGroup .process-sort-btn[data-sort-key]').forEach((button) => {
    const isActive = button.dataset.sortKey === sortKey;
    button.classList.toggle('is-active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
  renderProcesses(lastProcesses, processSortKey);
}

function initializeProcessSort() {
  document.querySelectorAll('#processSortGroup .process-sort-btn[data-sort-key]').forEach((button) => {
    button.addEventListener('click', () => setProcessSortKey(button.dataset.sortKey));
  });
}

// lsof reports abbreviated BSD socket state names; anything not in the map
// (a kernel state this list doesn't know about) still renders, just untrimmed.
function formatConnectionState(state) {
  if (typeof state !== 'string' || state.length === 0) return '--';
  return CONNECTION_STATE_ABBREVIATIONS[state] || state.slice(0, 8);
}

// A missing port (main.js sends null for the wildcard "*" lsof reports) is
// not the same as port 0 — numeric()'s null-coerces-to-0 rule is right for
// telemetry percentages but wrong here, so ports get their own finite check.
function port(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// LISTEN/OPEN sockets carry no remote peer — show the local port they're
// bound to instead, so the row is never blank.
function formatConnectionLabel(connectionInfo) {
  const processName = typeof connectionInfo.processName === 'string' ? connectionInfo.processName : 'UNKNOWN';
  if (connectionInfo.remoteAddress) {
    const remotePort = port(connectionInfo.remotePort);
    return `${processName} → ${connectionInfo.remoteAddress}${remotePort !== null ? `:${remotePort}` : ''}`;
  }
  const localPort = port(connectionInfo.localPort);
  return `${processName} · ${localPort !== null ? `*:${localPort}` : '*'}`;
}

function renderConnections(connections) {
  const list = document.getElementById('connectionsList');
  list.replaceChildren();
  if (!Array.isArray(connections) || connections.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'process-empty hud-label';
    empty.textContent = 'CONNECTION DATA N/A';
    list.append(empty);
    return;
  }

  connections.forEach((connectionInfo) => {
    const row = document.createElement('li');
    row.className = 'process-row';

    const protocol = document.createElement('span');
    protocol.className = 'process-rank';
    protocol.textContent = typeof connectionInfo.protocol === 'string' ? connectionInfo.protocol : '--';

    const label = document.createElement('span');
    label.className = 'process-name';
    label.textContent = formatConnectionLabel(connectionInfo);
    label.title = `${label.textContent} (PID ${port(connectionInfo.pid) ?? '--'})`;

    const state = document.createElement('span');
    state.className = 'process-cpu';
    state.textContent = formatConnectionState(connectionInfo.state);

    row.append(protocol, label, state);
    list.append(row);
  });
}

// CPU/MEM/ENERGY only make sense for the process list, so switching to
// CONNECTIONS hides them rather than adding a second row of controls — the
// telemetry column has no vertical slack to spare (see the :has(#gpuBlock)
// compaction rules below, which already claim it back for TOP PROCESSES).
// ENERGY and the CONN toggle itself are additionally gated on platform
// capability (energyAvailable/connectionsAvailable) — always true on macOS,
// permanently false on Linux, where there's no `top -o power` and (usually)
// no `lsof` at all. See collectMonitoringSample in src/main/monitoring.js.
function syncProcessControlVisibility() {
  const isProcessView = processViewKey === 'process';
  document.querySelectorAll('#processSortGroup .process-sort-btn[data-sort-key]').forEach((button) => {
    const isEnergyButton = button.dataset.sortKey === 'energyImpact';
    button.hidden = !isProcessView || (isEnergyButton && !energyAvailable);
  });
  document.getElementById('processViewConn').hidden = !isProcessView || !connectionsAvailable;
  document.getElementById('processViewProc').hidden = isProcessView;
}

function setProcessView(viewKey) {
  if (viewKey === processViewKey) return;
  processViewKey = viewKey;
  const isProcessView = viewKey === 'process';
  document.getElementById('processMetricTitle').textContent = isProcessView ? 'TOP PROCESSES' : 'CONNECTIONS';
  syncProcessControlVisibility();
  document.getElementById('processList').hidden = !isProcessView;
  document.getElementById('connectionsList').hidden = isProcessView;
}

function initializeProcessView() {
  document.getElementById('processViewConn').addEventListener('click', () => setProcessView('connections'));
  document.getElementById('processViewProc').addEventListener('click', () => setProcessView('process'));
}

function renderMonitoring(sample) {
  if (!sample || typeof sample !== 'object') return;
  document.body.dataset.monitoringReady = 'true';
  document.body.dataset.monitoringSamples = String((Number(document.body.dataset.monitoringSamples) || 0) + 1);
  if (sample.status === 'ok' || sample.status === 'partial') {
    lastSuccessfulSampleAt = Number.isFinite(Number(sample.timestamp)) ? Number(sample.timestamp) : Date.now();
    document.body.dataset.monitoringLastSampleAt = String(lastSuccessfulSampleAt);
    document.getElementById('monitoringLastSample').textContent = formatMonitoringTime(lastSuccessfulSampleAt);
    document.getElementById('monitoringLastSample').dateTime = new Date(lastSuccessfulSampleAt).toISOString();
  }
  document.getElementById('monitoringStatusText').textContent = monitoringDisplayState({
    sampleAt: lastSuccessfulSampleAt,
    status: sample.status === 'error' ? 'offline' : sample.status
  });
  document.getElementById('hudHostname').textContent = sample.session?.hostname || 'LOCALHOST';
  document.getElementById('uptimeValue').textContent = formatUptime(sample.session?.uptimeSeconds);

  const cpuLoad = sample.cpu?.loadPercent;
  document.getElementById('cpuValue').textContent = formatPercent(cpuLoad, 1);
  pushHistory(telemetryHistory.cpu, cpuLoad);
  document.getElementById('cpuSparkline').setAttribute('points', sparklinePoints(telemetryHistory.cpu, 34, 100));
  renderCoreLoads(sample.cpu?.cores);

  document.getElementById('memoryValue').textContent = formatPercent(sample.memory?.usePercent, 0);
  document.getElementById('memoryTotal').textContent = formatCapacity(sample.memory?.totalBytes);
  document.getElementById('memoryUsed').textContent = formatCapacity(sample.memory?.usedBytes);
  document.getElementById('memoryUsedShare').textContent = formatPercent(sample.memory?.usePercent, 0);
  document.getElementById('memoryCached').textContent = formatCapacity(sample.memory?.cachedBytes);
  document.getElementById('memoryCachedShare').textContent = formatPercent(sample.memory?.cachedPercent, 0);
  document.getElementById('memoryAvailable').textContent = formatCapacity(sample.memory?.availableBytes);
  document.getElementById('memoryAvailableShare').textContent = formatPercent(sample.memory?.availablePercent, 0);
  document.getElementById('memoryFree').textContent = formatCapacity(sample.memory?.freeBytes);
  document.getElementById('memoryFreeShare').textContent = formatPercent(sample.memory?.freePercent, 0);
  setMeter('memoryMeter', sample.memory?.usePercent);
  // The cached segment is stacked on top of the used bar, so offset it by the used share.
  setStackedMeter('memoryCachedMeter', sample.memory?.usePercent, sample.memory?.cachedPercent);
  setWarningState(document.getElementById('memoryValue'), numeric(sample.memory?.usePercent) > 90);

  const swapTotal = numeric(sample.memory?.swapTotalBytes) ?? 0;
  const swapRow = document.getElementById('memorySwapRow');
  swapRow.hidden = swapTotal <= 0;
  if (swapTotal > 0) {
    document.getElementById('memorySwap').textContent = `${formatCapacity(sample.memory.swapUsedBytes)} / ${formatCapacity(swapTotal)}`;
    document.getElementById('memorySwapShare').textContent = formatPercent(sample.memory.swapPercent, 0);
    setWarningState(swapRow, numeric(sample.memory.swapPercent) > 80);
  }

  const hasBattery = sample.battery?.hasBattery === true;
  const batteryPercent = numeric(sample.battery?.percent);
  const charging = sample.battery?.isCharging === true;
  document.body.dataset.batteryPresent = String(hasBattery);
  document.getElementById('powerDivider').hidden = !hasBattery;
  const powerStatus = document.getElementById('powerStatus');
  powerStatus.hidden = !hasBattery;
  if (hasBattery) {
    document.getElementById('powerLabel').textContent = charging ? 'CHG' : 'PWR';
    document.getElementById('batteryValue').textContent = formatPercent(batteryPercent, 0);
    setWarningState(powerStatus, !charging && batteryPercent !== null && batteryPercent < 20);
  }

  const down = sample.network?.downBytesPerSecond;
  const up = sample.network?.upBytesPerSecond;
  document.getElementById('networkInterface').textContent = sample.network?.interface ? `INTERFACE ${sample.network.interface}` : 'INTERFACE N/A';
  document.getElementById('networkDown').textContent = formatRate(down);
  document.getElementById('networkUp').textContent = formatRate(up);
  pushHistory(telemetryHistory.networkDown, down);
  pushHistory(telemetryHistory.networkUp, up);
  const networkMaximum = Math.max(...telemetryHistory.networkDown, ...telemetryHistory.networkUp, 1);
  document.getElementById('networkDownSparkline').setAttribute('points', sparklinePoints(telemetryHistory.networkDown, 28, networkMaximum));
  document.getElementById('networkUpSparkline').setAttribute('points', sparklinePoints(telemetryHistory.networkUp, 28, networkMaximum));

  const online = sample.connectivity?.state === 'online';
  const networkStateValue = !sample.connectivity ? 'waiting' : online ? 'online' : 'offline';
  document.body.dataset.networkState = networkStateValue;
  document.getElementById('networkLan').textContent = online && sample.connectivity?.lanIpv4 ? sample.connectivity.lanIpv4 : '—';
  document.getElementById('networkPublic').textContent = online && sample.connectivity?.publicIpv4 ? sample.connectivity.publicIpv4 : '—';
  document.getElementById('networkPing').textContent = online && numeric(sample.connectivity?.latencyMs) !== null
    ? `${Math.round(sample.connectivity.latencyMs)}ms`
    : '—';
  const networkState = document.getElementById('networkState');
  networkState.lastChild.textContent = networkStateValue.toUpperCase();
  networkState.classList.toggle('is-online', online);
  networkState.classList.toggle('is-offline', networkStateValue === 'offline');
  networkState.classList.toggle('is-waiting', networkStateValue === 'waiting');

  document.getElementById('diskValue').textContent = formatPercent(sample.disk?.usePercent, 0);
  document.getElementById('diskUsed').textContent = formatCapacity(sample.disk?.usedBytes);
  document.getElementById('diskAvailable').textContent = formatCapacity(sample.disk?.availableBytes);
  setMeter('diskMeter', sample.disk?.usePercent);
  setWarningState(document.getElementById('diskSection'), numeric(sample.disk?.usePercent) > 90);

  const gpuBlock = document.getElementById('gpuBlock');
  const hasGpu = sample.gpu && numeric(sample.gpu.utilizationPercent) !== null;
  gpuBlock.hidden = !hasGpu;
  if (hasGpu) {
    document.getElementById('gpuValue').textContent = formatPercent(sample.gpu.utilizationPercent, 1);
    document.getElementById('gpuRenderer').textContent = formatPercent(sample.gpu.rendererPercent, 0);
    document.getElementById('gpuTiler').textContent = formatPercent(sample.gpu.tilerPercent, 0);
    pushHistory(telemetryHistory.gpu, sample.gpu.utilizationPercent);
    document.getElementById('gpuSparkline').setAttribute('points', sparklinePoints(telemetryHistory.gpu, 34, 100));
  }

  lastProcesses = Array.isArray(sample.processes) ? sample.processes : [];
  renderProcesses(lastProcesses);

  lastConnections = Array.isArray(sample.connections) ? sample.connections : [];
  renderConnections(lastConnections);

  const capabilitiesChanged = energyAvailable !== (sample.energyAvailable === true)
    || connectionsAvailable !== (sample.connectionsAvailable === true);
  energyAvailable = sample.energyAvailable === true;
  connectionsAvailable = sample.connectionsAvailable === true;
  if (capabilitiesChanged) {
    // A capability disappearing out from under the current view/sort (only
    // realistic if the server itself changed platform mid-session, but
    // cheap to handle) bounces back to the always-available default instead
    // of leaving a hidden control selected. setProcessView already calls
    // syncProcessControlVisibility itself; the plain sort case needs it
    // called explicitly since setProcessSortKey doesn't touch hidden state.
    if (!connectionsAvailable && processViewKey === 'connections') setProcessView('process');
    if (!energyAvailable && processSortKey === 'energyImpact') setProcessSortKey('cpuPercent');
    syncProcessControlVisibility();
  }

  const systemUnavailable = !sample.cpu && !sample.memory;
  const networkUnavailable = !sample.network && (!sample.processes || sample.processes.length === 0);
  document.getElementById('systemError').hidden = !systemUnavailable;
  document.getElementById('networkError').hidden = !networkUnavailable;
}

function initializeMonitoring() {
  const unsubscribe = window.monitoringApi.onData(renderMonitoring);
  window.addEventListener('beforeunload', () => {
    unsubscribe();
    window.monitoringApi.stop();
  }, { once: true });

  window.monitoringApi.start().catch((error) => {
    document.body.dataset.monitoringReady = 'true';
    document.getElementById('monitoringStatusText').textContent = 'OFFLINE';
    document.getElementById('systemError').hidden = false;
    document.getElementById('networkError').hidden = false;
    console.error('Monitoring initialization failed:', error);
  });
  setInterval(() => {
    const status = document.getElementById('monitoringStatusText');
    const current = status.textContent;
    const next = monitoringDisplayState({ sampleAt: lastSuccessfulSampleAt, status: current === 'OFFLINE' ? 'offline' : current === 'PARTIAL' ? 'partial' : 'ok' });
    if (next !== current) status.textContent = next;
  }, 1000);
}

function updateClock() {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  document.getElementById('clockHours').textContent = `${hours}:${minutes}`;
  document.getElementById('clockSeconds').textContent = `:${seconds}`;
  document.getElementById('hudClock').dateTime = now.toISOString();
  document.getElementById('hudDate').textContent = date;
  document.getElementById('hudDate').dateTime = date;
}

// Node-only export for unit tests (test/renderer/telemetry-ui.test.js). This
// file stays a plain global-scope <script> in the browser — `module` is
// undefined there, so this block never runs and browser behavior is
// unchanged. Only the pure, DOM-free functions are exported.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    numeric,
    formatPercent,
    formatCapacity,
    formatRate,
    formatUptime,
    formatMonitoringTime,
    monitoringDisplayState,
    sparklinePoints,
    pushHistory,
    sortProcesses,
    formatConnectionState,
    formatConnectionLabel
  };
}
