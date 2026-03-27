'use strict';

const { rules, triggers, items, actions, time } = require('openhab');
const { NODES, numberState, preferredRecoveryOrder, preferredShedOrder, switchOn } = require('grid-utils');

let recoveryTimer = null;

function statusLookup() {
  return NODES.reduce((acc, node) => {
    acc[node.id] = String(items.getItem(`Node${node.id}_Status`).state);
    return acc;
  }, {});
}

function turnOffNode(nodeId, reason) {
  items.getItem(`Node${nodeId}_Status`).sendCommand('OFF');
  items.getItem('Grid_Alert').postUpdate(reason);
  items.getItem('Grid_Last_Decision').postUpdate(new Date().toISOString());
}

function activateEmergency(reason) {
  NODES.forEach(node => {
    if (!node.critical) {
      items.getItem(`Node${node.id}_Status`).sendCommand('OFF');
    }
  });
  items.getItem('Grid_Mode').postUpdate('CRITICAL');
  items.getItem('Grid_Event_Code').postUpdate('EMERGENCY_SHED');
  items.getItem('Grid_Alert').postUpdate(reason);
  items.getItem('Grid_Last_Decision').postUpdate(new Date().toISOString());
}

function startRecoverySequence() {
  if (recoveryTimer !== null) {
    recoveryTimer.cancel();
    recoveryTimer = null;
  }

  const pending = preferredRecoveryOrder(statusLookup());
  if (!pending.length) {
    items.getItem('Grid_Alert').postUpdate('Recovery requested, but all loads are already active');
    items.getItem('Recovery_Request').postUpdate('OFF');
    return;
  }

  items.getItem('Grid_Mode').postUpdate('RECOVERY');
  items.getItem('Grid_Event_Code').postUpdate('RECOVERY_SEQUENCE');
  items.getItem('Grid_Alert').postUpdate('Recovery sequence started');

  let index = 0;
  recoveryTimer = actions.ScriptExecution.createTimer(time.ZonedDateTime.now().plusSeconds(5), function step() {
    const mode = String(items.getItem('Grid_Mode').state);
    if (mode === 'CRITICAL') {
      recoveryTimer = null;
      return;
    }

    const nodeId = pending[index];
    items.getItem(`Node${nodeId}_Status`).sendCommand('ON');
    items.getItem('Grid_Alert').postUpdate(`Recovery step completed: Node ${nodeId} reconnected`);
    items.getItem('Grid_Last_Decision').postUpdate(new Date().toISOString());

    index += 1;
    if (index < pending.length) {
      recoveryTimer.reschedule(time.ZonedDateTime.now().plusSeconds(5));
    } else {
      items.getItem('Grid_Mode').postUpdate('NORMAL');
      items.getItem('Grid_Event_Code').postUpdate('RECOVERY_DONE');
      items.getItem('Grid_Alert').postUpdate('Recovery sequence finished');
      items.getItem('Recovery_Request').postUpdate('OFF');
      recoveryTimer = null;
    }
  });
}

rules.JSRule({
  name: 'Smart Grid Emergency Controller',
  description: 'Applies load shedding, emergency shutdown and staged recovery',
  triggers: [
    triggers.ItemStateChangeTrigger('Grid_Mode'),
    triggers.ItemCommandTrigger('Emergency_Stop', 'ON'),
    triggers.ItemCommandTrigger('Recovery_Request', 'ON')
  ],
  execute: event => {
    const mode = String(items.getItem('Grid_Mode').state);
    const totalLoad = numberState(items.getItem('Grid_Total_Load'));
    const limit = numberState(items.getItem('Grid_Load_Limit')) || 46;
    const frequency = numberState(items.getItem('Grid_Frequency'));

    if (event.itemName === 'Emergency_Stop' || switchOn(items.getItem('Emergency_Stop'))) {
      activateEmergency('Manual stop command received, non-critical loads disconnected');
      return;
    }

    if (event.itemName === 'Recovery_Request') {
      if (mode === 'CRITICAL') {
        items.getItem('Grid_Alert').postUpdate('Recovery blocked: grid is still in CRITICAL mode');
        items.getItem('Recovery_Request').postUpdate('OFF');
        return;
      }
      startRecoverySequence();
      return;
    }

    if (mode === 'CRITICAL' || frequency < 49.2) {
      activateEmergency('Automatic emergency shedding activated due to critical grid state');
      return;
    }

    if (mode === 'DR_ACTIVE' || totalLoad > limit) {
      const candidates = preferredShedOrder(statusLookup());
      if (!candidates.length) {
        items.getItem('Grid_Alert').postUpdate('Demand-response requested, but no non-critical loads remain online');
        return;
      }

      const nodeId = candidates[0];
      turnOffNode(nodeId, `Demand-response executed: Node ${nodeId} shed to reduce peak load`);
      items.getItem('Grid_Event_Code').postUpdate('LOAD_SHED_STEP');
    }
  }
});
