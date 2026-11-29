import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;
const HOST = '0.0.0.0';

app.use(express.json());

// ============================================================================
// 1. ORBIT-AIVI ADAPTER & ATLAS WAGE SETTLEMENT ENGINE
// ============================================================================
const QUALIFYING_ACTIONS = new Set([
  'module_completed',
  'system_adopted',
  'assessment_passed',
]);

const MICRO_OPVS_PER_CREDIT = 250_000; // 1 CREDIT = 0.25 OPVS (0.25 kWh)

function createInitialAdapterState() {
  return {
    processedEvents: new Set(),
    atlasWalletMicroOpvs: 518_420_000,
    atlasCreditsTotal: 0,
    baseHourlyRateCents: 2500, // $25.00 / h
    completionBonusCents: 500, // $5.00
    history: [],
  };
}

let adapterState = createInitialAdapterState();

function roundHalfUp(value) {
  return Math.floor(value + 0.5 + 1e-12);
}

// ============================================================================
// 2. THERMODYNAMIC GAME OF LIFE ENGINE (4x2 = 8 ROBOT FLEET)
// ============================================================================
const FLEET_BLUEPRINT = [
  { id: 1, code: 'OPVS-01', chassis: 'Electric Atlas 56-DoF', role: 'Heavy Pallet Lift' },
  { id: 2, code: 'OPVS-02', chassis: 'Electric Atlas 56-DoF', role: 'Torque Assembly' },
  { id: 3, code: 'OPVS-03', chassis: 'Apptronik Apollo', role: 'Tote Logistics' },
  { id: 4, code: 'OPVS-04', chassis: 'Apptronik Apollo', role: 'Battery Bay Courier' },
  { id: 5, code: 'OPVS-05', chassis: 'ALOHA Bimanual', role: 'Precision Harness' },
  { id: 6, code: 'OPVS-06', chassis: 'ALOHA Bimanual', role: 'Fine Cable Sort' },
  { id: 7, code: 'OPVS-07', chassis: 'Boston Dynamics Spot', role: 'Thermal Patrol' },
  { id: 8, code: 'OPVS-08', chassis: 'Boston Dynamics Stretch', role: 'Container Unload' },
];

function createLifeState(preset = 'healthy') {
  const presets = {
    healthy: [
      { mode: 'ACTIVE', walletKwh: 32.4, deltaKwh: 2.8, tempC: 40 },
      { mode: 'ACTIVE', walletKwh: 28.0, deltaKwh: 2.4, tempC: 42 },
      { mode: 'ACTIVE', walletKwh: 24.5, deltaKwh: 2.1, tempC: 39 },
      { mode: 'ACTIVE', walletKwh: 19.8, deltaKwh: 1.7, tempC: 43 },
      { mode: 'ACTIVE', walletKwh: 29.2, deltaKwh: 2.6, tempC: 38 },
      { mode: 'ACTIVE', walletKwh: 22.1, deltaKwh: 1.9, tempC: 41 },
      { mode: 'ACTIVE', walletKwh: 14.6, deltaKwh: 0.9, tempC: 48 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
    ],
    stress: [
      { mode: 'ACTIVE', walletKwh: 26.0, deltaKwh: 2.1, tempC: 43 },
      { mode: 'CRITICAL', walletKwh: -1.4, deltaKwh: -1.8, tempC: 66 },
      { mode: 'ACTIVE', walletKwh: 11.2, deltaKwh: 0.4, tempC: 54 },
      { mode: 'CRITICAL', walletKwh: -0.8, deltaKwh: -1.5, tempC: 63 },
      { mode: 'ACTIVE', walletKwh: 24.0, deltaKwh: 2.0, tempC: 41 },
      { mode: 'ACTIVE', walletKwh: 12.5, deltaKwh: 0.5, tempC: 52 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
    ],
    birth: [
      { mode: 'ACTIVE', walletKwh: 31.0, deltaKwh: 2.7, tempC: 39 },
      { mode: 'ACTIVE', walletKwh: 29.5, deltaKwh: 2.5, tempC: 40 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
      { mode: 'ACTIVE', walletKwh: 27.0, deltaKwh: 2.3, tempC: 41 },
      { mode: 'ACTIVE', walletKwh: 28.4, deltaKwh: 2.4, tempC: 40 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
      { mode: 'ACTIVE', walletKwh: 30.2, deltaKwh: 2.6, tempC: 39 },
      { mode: 'RESERVE', walletKwh: 0.0, deltaKwh: 0.0, tempC: 24 },
    ],
  };

  const chosen = presets[preset] || presets.healthy;
  const cells = FLEET_BLUEPRINT.map((bp, idx) => {
    const row = Math.floor(idx / 4);
    const col = idx % 4;
    const init = chosen[idx];
    return {
      index: idx,
      id: bp.id,
      code: bp.code,
      chassis: bp.chassis,
      role: bp.role,
      row,
      col,
      mode: init.mode,
      walletKwh: init.walletKwh,
      deltaKwh: init.deltaKwh,
      tempC: init.tempC,
      neighbors: 0,
      thrivingNeighbors: 0,
    };
  });

  const state = {
    generation: 1,
    preset,
    grid: '4x2',
    cells,
  };
  recomputeNeighbors(state);
  return state;
}

function recomputeNeighbors(state) {
  for (let idx = 0; idx < 8; idx++) {
    const r = Math.floor(idx / 4);
    const c = idx % 4;
    let active = 0;
    let thriving = 0;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= 2 || nc < 0 || nc >= 4) continue;
        const nb = state.cells[nr * 4 + nc];
        if (nb && nb.mode === 'ACTIVE' && nb.walletKwh > 0) {
          active += 1;
          if (nb.walletKwh >= 18) thriving += 1;
        }
      }
    }
    state.cells[idx].neighbors = active;
    state.cells[idx].thrivingNeighbors = thriving;
  }
}

function stepLifeGeneration(state) {
  recomputeNeighbors(state);
  state.generation += 1;
  let births = 0;
  let halts = 0;

  const nextModes = state.cells.map((c) => c.mode);
  const nextWallet = state.cells.map((c) => c.walletKwh);
  const nextDelta = state.cells.map((c) => c.deltaKwh);
  const nextTemp = state.cells.map((c) => c.tempC);

  for (let idx = 0; idx < 8; idx++) {
    const cell = state.cells[idx];
    const n = cell.neighbors;
    const tn = cell.thrivingNeighbors;

    if (cell.mode === 'RESERVE') {
      if (tn >= 3 || (n >= 3 && tn >= 2)) {
        nextModes[idx] = 'ACTIVE';
        nextWallet[idx] = 20.0;
        nextDelta[idx] = 2.0;
        nextTemp[idx] = 40;
        births += 1;
      }
    } else if (cell.mode === 'ACTIVE') {
      if (n >= 2 && n <= 4) {
        const gain = Number((1.4 + n * 0.35).toFixed(1));
        nextWallet[idx] = Number(Math.min(60, cell.walletKwh + gain).toFixed(1));
        nextDelta[idx] = gain;
        nextTemp[idx] = Math.max(38, cell.tempC - 1);
      } else if (n >= 5) {
        nextTemp[idx] = Math.min(68, cell.tempC + 4);
        nextDelta[idx] = -1.2;
        nextWallet[idx] = Number((cell.walletKwh - 1.2).toFixed(1));
      } else {
        nextDelta[idx] = -0.8;
        nextWallet[idx] = Number((cell.walletKwh - 0.8).toFixed(1));
      }

      if (nextWallet[idx] <= 0 || nextTemp[idx] >= 62) {
        nextModes[idx] = 'CRITICAL';
        nextWallet[idx] = -1.0;
        nextDelta[idx] = -1.4;
        halts += 1;
      }
    } else if (cell.mode === 'CRITICAL') {
      if (tn >= 3) {
        nextModes[idx] = 'ACTIVE';
        nextWallet[idx] = 15.0;
        nextDelta[idx] = 1.6;
        nextTemp[idx] = 42;
        births += 1;
      }
    }
  }

  for (let idx = 0; idx < 8; idx++) {
    state.cells[idx].mode = nextModes[idx];
    state.cells[idx].walletKwh = nextWallet[idx];
    state.cells[idx].deltaKwh = nextDelta[idx];
    state.cells[idx].tempC = nextTemp[idx];
  }
  recomputeNeighbors(state);
  return { generation: state.generation, births, halts };
}

let lifeState = createLifeState('healthy');

app.get('/api/life/state', (_req, res) => {
  res.json(lifeState);
});

app.post('/api/life/step', (_req, res) => {
  const summary = stepLifeGeneration(lifeState);
  res.json({ ...summary, state: lifeState });
});

app.post('/api/life/preset', (req, res) => {
  const { preset = 'phalanx' } = req.body || {};
  lifeState = createLifeState(preset);
  res.json({ status: 'reset', preset, state: lifeState });
});

app.get('/api/adapter/state', (_req, res) => {
  res.json({
    processed_count: adapterState.processedEvents.size,
    atlas_wallet_micro_opvs: adapterState.atlasWalletMicroOpvs,
    atlas_credits_total: (adapterState.atlasCreditsTotal / 100).toFixed(2),
    micro_opvs_per_credit: MICRO_OPVS_PER_CREDIT,
    history: adapterState.history,
  });
});

app.post('/api/adapter/events', (req, res) => {
  const {
    event_id,
    source,
    user_or_agent_id = 'atlas',
    module_id = 'mod_locomotion_v4',
    action = 'module_completed',
    score = 1.0,
    duration_minutes = 30,
  } = req.body || {};

  if (!event_id || typeof event_id !== 'string') {
    return res.status(422).json({ error: 'event_id is required' });
  }
  if (source !== 'orbit' && source !== 'aivi_learning') {
    return res.status(422).json({ error: 'source must be "orbit" or "aivi_learning"' });
  }

  const clampedScore = Math.max(0, Math.min(1, Number(score) || 0));
  const clampedMinutes = Math.max(0, Number(duration_minutes) || 0);

  const syncResult =
    source === 'aivi_learning'
      ? 'synced_to_orbit'
      : source === 'orbit'
        ? 'synced_to_aivi'
        : 'no_sync_required';

  let payout = null;
  let idempotencyStatus = 'APPLIED';
  let opvsSettledMicro = 0;

  const isAtlas = String(user_or_agent_id).trim().toLowerCase() === 'atlas';
  const isQualifying = QUALIFYING_ACTIONS.has(action);

  if (!isAtlas || !isQualifying) {
    idempotencyStatus = !isAtlas ? 'SKIPPED_NON_ATLAS' : 'SKIPPED_NON_QUALIFYING_ACTION';
  } else if (adapterState.processedEvents.has(event_id)) {
    idempotencyStatus = 'IDEMPOTENT_DUPLICATE_BLOCKED';
  } else {
    const timePayCents = (clampedMinutes / 60) * adapterState.baseHourlyRateCents;
    const bonusCents = adapterState.completionBonusCents * clampedScore;
    const totalCents = roundHalfUp(timePayCents + bonusCents);

    if (totalCents > 0) {
      opvsSettledMicro = Math.round((totalCents / 100) * MICRO_OPVS_PER_CREDIT);
      adapterState.processedEvents.add(event_id);
      adapterState.atlasCreditsTotal += totalCents;
      adapterState.atlasWalletMicroOpvs += opvsSettledMicro;

      payout = {
        payout_id: crypto.randomUUID(),
        recipient_id: user_or_agent_id,
        source_event_id: event_id,
        amount: (totalCents / 100).toFixed(2),
        currency: 'CREDITS',
        opvs_equivalent_micro_opvs: opvsSettledMicro,
        reason: `${source}:${action} (${module_id})`,
        created_at: new Date().toISOString(),
      };
    } else {
      idempotencyStatus = 'ZERO_AMOUNT_SKIPPED';
    }
  }

  const record = {
    status: 'processed',
    event_id,
    source,
    user_or_agent_id,
    module_id,
    action,
    score: clampedScore,
    duration_minutes: clampedMinutes,
    sync_result: syncResult,
    idempotency_status: idempotencyStatus,
    wage_payout: payout,
    atlas_wallet_micro_opvs: adapterState.atlasWalletMicroOpvs,
    timestamp: new Date().toISOString(),
  };

  adapterState.history.unshift(record);
  if (adapterState.history.length > 30) {
    adapterState.history.pop();
  }

  return res.json(record);
});

app.post('/api/adapter/reset', (_req, res) => {
  adapterState = createInitialAdapterState();
  return res.json({ status: 'reset', atlas_wallet_micro_opvs: adapterState.atlasWalletMicroOpvs });
});

app.get('/whitepaper.pdf', (_req, res) => {
  res.sendFile(
    path.join(
      __dirname,
      'public/assets/aistudio/Operae_Vis_OPVS_Technical_Whitepaper_v2.0_print_1bd25ab0.pdf'
    )
  );
});

app.get(['/workforce-os', '/simulator-3d'], (_req, res) => {
  res.sendFile(
    path.join(
      __dirname,
      'public/assets/aistudio/opvs_workforce_os_simulateur_3d_phalange_sirh_robotique_0c03274d.html'
    )
  );
});

app.get(['/', '/castra', '/castra-256', '/workforce-v2'], (_req, res) => {
  res.sendFile(
    path.join(
      __dirname,
      'opvs_v2_0_thermodynamic_protocol_robot_workforce_os.html'
    )
  );
});

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get(/.*/, (_req, res) => {
  res.sendFile(
    path.join(
      __dirname,
      'opvs_v2_0_thermodynamic_protocol_robot_workforce_os.html'
    )
  );
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
