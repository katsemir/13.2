'use strict';

const { rules, triggers, items } = require('openhab');
const { NODES, clamp, round } = require('grid-utils');

let tick = 0;

function ensureDefaults() {
  const defaults = {
    Grid_Mode: 'NORMAL',
    Grid_Alert: 'System initialized',
    Grid_Event_Code: 'BOOT',
    Grid_Load_Limit: '46',
    Grid_Freq_Min: '49.50',
    Grid_Freq_Max: '50.50',
    Grid_Voltage_Min: '207',
    Grid_Voltage_Max: '253',
    Grid_THD_Limit: '8.0',
    Grid_Islanding_Suspected: 'OFF',
    Emergency_Stop: 'OFF',
    Recovery_Request: 'OFF'
  };

  Object.entries(defaults).forEach(([name, value]) => {
    const current = String(items.getItem(name).state);
    if (current === 'NULL' || current === 'UNDEF') {
      items.getItem(name).postUpdate(value);
    }
  });

  NODES.forEach(node => {
    const item = items.getItem(`Node${node.id}_Status`);
    if (String(item.state) === 'NULL' || String(item.state) === 'UNDEF') {
      item.postUpdate('ON');
    }
  });
}

function profileForNode(node) {
  const enabled = String(items.getItem(`Node${node.id}_Status`).state) === 'ON';
  if (!enabled) {
    return { power: 0, voltage: 0, thd: 0 };
  }

  const phase = tick / 6 + node.id;
  const variability = Math.sin(phase) * 0.9 + Math.cos(phase / 2) * 0.4;
  let power = node.min + ((node.max - node.min) * 0.55) + variability;

  if (tick % 15 === 0 && node.id >= 5) {
    power += 1.8;
  }
  if (tick % 22 === 0 && node.id === 4) {
    power += 1.4;
  }

  let voltage = 228 + Math.sin(phase / 2) * 6;
  let thd = 2.5 + Math.abs(Math.cos(phase)) * 1.6;

  if (tick % 18 >= 12 && tick % 18 <= 14 && node.id >= 4) {
    voltage -= 14;
  }
  if (tick % 27 === 9 && node.id === 5) {
    thd += 5.5;
  }
  if (tick % 31 === 7 && node.id >= 5) {
    voltage += 11;
  }

  return {
    power: round(clamp(power, 0, node.max + 3), 2),
    voltage: round(clamp(voltage, 190, 260), 1),
    thd: round(clamp(thd, 0, 15), 2)
  };
}

rules.JSRule({
  name: 'Smart Grid Simulator',
  description: 'Generates telemetry stream for six power nodes',
  triggers: [triggers.GenericCronTrigger('0/4 * * * * ?')],
  execute: () => {
    ensureDefaults();
    tick += 1;

    let totalLoad = 0;
    let activeNodes = 0;
    const zoneLoad = { A: 0, B: 0, C: 0 };

    NODES.forEach(node => {
      const sample = profileForNode(node);
      items.getItem(`Node${node.id}_Power`).postUpdate(String(sample.power));
      items.getItem(`Node${node.id}_Voltage`).postUpdate(String(sample.voltage));
      items.getItem(`Node${node.id}_THD`).postUpdate(String(sample.thd));

      totalLoad += sample.power;
      zoneLoad[node.zone] += sample.power;
      if (sample.power > 0) activeNodes += 1;
    });

    let frequency = 50.02 - (totalLoad > 46 ? (totalLoad - 46) * 0.045 : 0);

    if (tick % 20 === 0) {
      frequency -= 0.45;
    }
    if (tick % 33 === 11) {
      frequency -= 0.75;
    }

    const powerFlow = round(zoneLoad.A - zoneLoad.C + Math.sin(tick / 5) * 1.2, 2);

    items.getItem('Grid_Total_Load').postUpdate(String(round(totalLoad, 2)));
    items.getItem('Grid_Frequency').postUpdate(String(round(clamp(frequency, 48.5, 50.7), 2)));
    items.getItem('Grid_Import_Export').postUpdate(String(powerFlow));
    items.getItem('Grid_ZoneA_Load').postUpdate(String(round(zoneLoad.A, 2)));
    items.getItem('Grid_ZoneB_Load').postUpdate(String(round(zoneLoad.B, 2)));
    items.getItem('Grid_ZoneC_Load').postUpdate(String(round(zoneLoad.C, 2)));
    items.getItem('Grid_Event_Code').postUpdate(activeNodes < 3 ? 'LOW_NODE_COUNT' : String(items.getItem('Grid_Event_Code').state));
  }
});
