'use strict';

const { rules, triggers, items } = require('openhab');
const { NODES, avg, max, min, numberState, percentUnbalance, pushWindow, round, switchOn } = require('grid-utils');

const telemetryWindow = {
  load: [],
  frequency: [],
  voltageMin: [],
  voltageMax: [],
  thdMax: []
};

function currentSnapshot() {
  const snapshot = {};
  NODES.forEach(node => {
    snapshot[`Node${node.id}_Power`] = numberState(items.getItem(`Node${node.id}_Power`));
    snapshot[`Node${node.id}_Voltage`] = numberState(items.getItem(`Node${node.id}_Voltage`));
    snapshot[`Node${node.id}_THD`] = numberState(items.getItem(`Node${node.id}_THD`));
    snapshot[`Node${node.id}_Status`] = String(items.getItem(`Node${node.id}_Status`).state);
  });
  snapshot.frequency = numberState(items.getItem('Grid_Frequency'));
  snapshot.totalLoad = numberState(items.getItem('Grid_Total_Load'));
  snapshot.flow = numberState(items.getItem('Grid_Import_Export'));
  snapshot.zoneA = numberState(items.getItem('Grid_ZoneA_Load'));
  snapshot.zoneB = numberState(items.getItem('Grid_ZoneB_Load'));
  snapshot.zoneC = numberState(items.getItem('Grid_ZoneC_Load'));
  return snapshot;
}

function computeExtremes(snapshot) {
  const voltages = NODES.map(node => snapshot[`Node${node.id}_Voltage`]).filter(v => v > 0);
  const thdValues = NODES.map(node => snapshot[`Node${node.id}_THD`]);
  return {
    minVoltage: voltages.length ? min(voltages) : 0,
    maxVoltage: voltages.length ? max(voltages) : 0,
    maxTHD: thdValues.length ? max(thdValues) : 0
  };
}

function updateWindows(snapshot, extremes) {
  pushWindow(telemetryWindow.load, snapshot.totalLoad, 15);
  pushWindow(telemetryWindow.frequency, snapshot.frequency, 15);
  pushWindow(telemetryWindow.voltageMin, extremes.minVoltage, 15);
  pushWindow(telemetryWindow.voltageMax, extremes.maxVoltage, 15);
  pushWindow(telemetryWindow.thdMax, extremes.maxTHD, 15);
}

function setDecisionStamp() {
  items.getItem('Grid_Last_Decision').postUpdate(new Date().toISOString());
}

function correlatedEvent(snapshot, extremes, limits) {
  const severeFreq = snapshot.frequency < 49.2;
  const severeVoltage = extremes.minVoltage > 0 && extremes.minVoltage < limits.vMin - 8;
  const severeTHD = extremes.maxTHD > limits.thd + 2;
  const islanding = Math.abs(snapshot.flow) < 0.6 && severeFreq && snapshot.totalLoad > limits.load * 0.75;

  let score = 0;
  if (snapshot.totalLoad > limits.load) score += 1;
  if (snapshot.frequency < limits.fMin || snapshot.frequency > limits.fMax) score += 1;
  if (extremes.minVoltage > 0 && extremes.minVoltage < limits.vMin) score += 1;
  if (extremes.maxVoltage > limits.vMax) score += 1;
  if (extremes.maxTHD > limits.thd) score += 1;
  if (islanding) score += 2;
  if (severeFreq || severeVoltage || severeTHD) score += 1;

  return { score, islanding, severeFreq, severeVoltage, severeTHD };
}

rules.JSRule({
  name: 'Smart Grid Stream Analytics',
  description: 'Performs sliding-window analytics and CEP classification',
  triggers: [triggers.GenericCronTrigger('2/4 * * * * ?')],
  execute: () => {
    const start = Date.now();
    const snapshot = currentSnapshot();
    const extremes = computeExtremes(snapshot);
    updateWindows(snapshot, extremes);

    const limits = {
      load: numberState(items.getItem('Grid_Load_Limit')) || 46,
      fMin: numberState(items.getItem('Grid_Freq_Min')) || 49.5,
      fMax: numberState(items.getItem('Grid_Freq_Max')) || 50.5,
      vMin: numberState(items.getItem('Grid_Voltage_Min')) || 207,
      vMax: numberState(items.getItem('Grid_Voltage_Max')) || 253,
      thd: numberState(items.getItem('Grid_THD_Limit')) || 8
    };

    const meanLoad = avg(telemetryWindow.load);
    const meanFreq = avg(telemetryWindow.frequency);
    const unbalance = percentUnbalance(snapshot.zoneA, snapshot.zoneB, snapshot.zoneC);

    items.getItem('Grid_Load_Window_Avg').postUpdate(String(round(meanLoad, 2)));
    items.getItem('Grid_Frequency_Avg').postUpdate(String(round(meanFreq, 2)));
    items.getItem('Grid_Min_Voltage').postUpdate(String(round(extremes.minVoltage, 1)));
    items.getItem('Grid_Max_Voltage').postUpdate(String(round(extremes.maxVoltage, 1)));
    items.getItem('Grid_Max_THD').postUpdate(String(round(extremes.maxTHD, 2)));
    items.getItem('Grid_Unbalance_Index').postUpdate(String(round(unbalance, 2)));
    items.getItem('Grid_Window_Samples').postUpdate(String(telemetryWindow.load.length));

    const cep = correlatedEvent(snapshot, extremes, limits);
    items.getItem('Grid_Islanding_Suspected').postUpdate(cep.islanding ? 'ON' : 'OFF');

    let mode = 'NORMAL';
    let alert = 'Grid operates within configured margins';
    let eventCode = 'NORMAL';

    if (cep.score >= 4) {
      mode = 'CRITICAL';
      alert = 'Correlated instability detected: risk of cascade failure';
      eventCode = cep.islanding ? 'CRIT_ISLANDING' : 'CRIT_MULTI_FACTOR';
    } else if (meanLoad > limits.load || snapshot.totalLoad > limits.load) {
      mode = 'DR_ACTIVE';
      alert = 'Peak demand detected, demand-response should reduce low-priority loads';
      eventCode = 'PEAK_DEMAND';
    } else if (
      snapshot.frequency < limits.fMin ||
      snapshot.frequency > limits.fMax ||
      extremes.minVoltage < limits.vMin ||
      extremes.maxVoltage > limits.vMax ||
      extremes.maxTHD > limits.thd ||
      unbalance > 38
    ) {
      mode = 'WARNING';
      if (snapshot.frequency < limits.fMin || snapshot.frequency > limits.fMax) {
        alert = 'Frequency deviation detected';
        eventCode = 'FREQ_DEVIATION';
      } else if (extremes.minVoltage < limits.vMin) {
        alert = 'Voltage sag detected on at least one node';
        eventCode = 'VOLTAGE_SAG';
      } else if (extremes.maxVoltage > limits.vMax) {
        alert = 'Voltage swell detected on at least one node';
        eventCode = 'VOLTAGE_SWELL';
      } else if (extremes.maxTHD > limits.thd) {
        alert = 'Harmonic distortion above configured threshold';
        eventCode = 'THD_HIGH';
      } else {
        alert = 'Zone load unbalance exceeded safe margin';
        eventCode = 'ZONE_UNBALANCE';
      }
    }

    if (switchOn(items.getItem('Emergency_Stop'))) {
      mode = 'CRITICAL';
      alert = 'Manual emergency stop is active';
      eventCode = 'MANUAL_STOP';
    }

    items.getItem('Grid_Mode').postUpdate(mode);
    items.getItem('Grid_Alert').postUpdate(alert);
    items.getItem('Grid_Event_Code').postUpdate(eventCode);
    items.getItem('Grid_Stream_Latency').postUpdate(String(Date.now() - start));
    setDecisionStamp();
  }
});
