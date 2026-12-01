export const airDensity = 1.225;

export type SavoniusParams = {
  windSpeed: number;
  bucketRadius: number;
  overlapRatio: number;
  aspectRatio: number;
  tipSpeedRatio: number;
};

export type TurbineSimulation = {
  tipSpeedRatio: number;
  angularVelocity: number;
  torquePerMeter: number;
  powerPerMeter: number;
  sweptAreaPerMeter: number;
  power: number;
  powerCoefficient: number;
  Reynolds: number;
  latticeReynolds: number;
  grid: { columns: number; rows: number };
  cellsPerDiameter: number;
  averagedSteps: number;
  field?: FlowField;
};

export type FlowField = {
  columns: number;
  rows: number;
  speed: Float32Array;
  solid: Uint8Array;
  rotorRadiusCells: number;
  rotorCenter: [number, number];
};

export type PowerCurvePoint = { tipSpeedRatio: number; powerCoefficient: number; power: number; torquePerMeter: number };

export type AnnualEnergyEstimate = { meanPower: number; kWhPerYear: number };

const airKinematicViscosity = 1.48e-5;

const WEIGHTS = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
const EX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
const EY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
const OPPOSITE = [0, 3, 4, 1, 2, 7, 8, 5, 6];

const latticeViscosity = 0.004;
const latticeRelaxation = 0.5 + 3 * latticeViscosity;
const inletLatticeSpeed = 0.08;
const maxLatticeSpeed = 0.2;
const maxLatticeSpeedSquared = maxLatticeSpeed ** 2;
const cellsPerDiameter = 28;
const columnsPerDiameter = 8;
const rowsPerDiameter = 5.5;
const relaxSteps = 400;
const minAverageSteps = 400;
const averagedRevolutions = 1;
const shellHalfThickness = 0.9;

export function outerRadius(bucketRadius: number, overlapRatio: number) {
  return (2 * bucketRadius) / (1 + overlapRatio);
}

function equilibrium(rho: number, ux: number, uy: number, out: Float32Array, offset: number) {
  const rest = 1 - 1.5 * (ux * ux + uy * uy);
  for (let i = 0; i < 9; i++) {
    const eu = EX[i] * ux + EY[i] * uy;
    out[offset + i] = WEIGHTS[i] * rho * (rest + 3 * eu + 4.5 * eu * eu);
  }
}

function solidAt(
  px: number,
  py: number,
  radius: number,
  gap: number,
  halfThickness: number,
  cos: number,
  sin: number,
) {
  const a = px * cos + py * sin;
  const b = -px * sin + py * cos;
  const bucket = (offset: number, downstream: boolean) => {
    const db = b - offset;
    return Math.abs(Math.hypot(a, db) - radius) <= halfThickness && (downstream ? a >= 0 : a <= 0);
  };
  return bucket(-gap / 2, true) || bucket(gap / 2, false);
}

export function simulateSavonius(
  params: SavoniusParams,
  options: { withField?: boolean; steps?: number; startAngle?: number; onFrame?: (field: FlowField) => void } = {},
): TurbineSimulation {
  const { windSpeed, bucketRadius, overlapRatio, aspectRatio, tipSpeedRatio } = params;
  const rotorRadius = outerRadius(bucketRadius, overlapRatio);
  const rotorDiameter = 2 * rotorRadius;
  const dx = rotorDiameter / cellsPerDiameter;
  const columns = Math.round((rotorDiameter * columnsPerDiameter) / dx);
  const rows = Math.round((rotorDiameter * rowsPerDiameter) / dx);
  const cells = columns * rows;
  const latticeRadius = rotorRadius / dx;
  const latticeBucketRadius = bucketRadius / dx;
  const latticeGap = 2 * bucketRadius * (1 - overlapRatio) / (1 + overlapRatio) / dx;
  const latticeTorqueScale = airDensity * (windSpeed / inletLatticeSpeed) ** 2 * dx * dx;
  const omegaLattice = tipSpeedRatio * inletLatticeSpeed / latticeRadius;
  const angularVelocity = omegaLattice * windSpeed / (inletLatticeSpeed * dx);
  const sweptAreaPerMeter = rotorDiameter;
  const omegaAbs = Math.abs(omegaLattice);
  const revolutionSteps = omegaAbs > 1e-9 ? Math.ceil((2 * Math.PI * averagedRevolutions) / omegaAbs) : 0;
  const steps = options.steps ?? relaxSteps + Math.max(minAverageSteps, revolutionSteps);

  const f = new Float32Array(cells * 9);
  const post = new Float32Array(cells * 9);
  const rhoField = new Float32Array(cells);
  const solid = new Uint8Array(cells);
  const nextSolid = new Uint8Array(cells);
  const centerX = Math.round(columns * 0.32);
  const centerY = Math.round(rows / 2);
  const rotorReach = latticeRadius + shellHalfThickness + 1.5;
  let angle = options.startAngle ?? 0;
  let torqueSum = 0;
  const initialCos = Math.cos(angle), initialSin = Math.sin(angle);

  for (let y = 0; y < rows; y++) {
    for (let x = 1; x < columns; x++) {
      const index = y * columns + x;
      equilibrium(1, inletLatticeSpeed, 0, f, index * 9);
      if (solidAt(x - centerX, y - centerY, latticeBucketRadius, latticeGap, shellHalfThickness, initialCos, initialSin)) solid[index] = 1;
    }
  }
  for (let y = 0; y < rows; y++) {
    solid[y * columns] = 2;
  }

  const snapshot = (): FlowField => {
    const speed = new Float32Array(cells);
    for (let index = 0; index < cells; index++) {
      if (solid[index]) continue;
      const offset = index * 9;
      let rho = 0, ux = 0, uy = 0;
      for (let i = 0; i < 9; i++) {
        const fi = f[offset + i];
        rho += fi;
        ux += EX[i] * fi;
        uy += EY[i] * fi;
      }
      speed[index] = rho > 0 ? Math.hypot(ux, uy) / rho : 0;
    }
    return { columns, rows, speed, solid: solid.slice(), rotorRadiusCells: latticeRadius, rotorCenter: [centerX, centerY] };
  };

  let nextFrameAt = 0;
  for (let step = 0; step < steps; step++) {
    angle += omegaLattice;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const reach = Math.ceil(rotorReach + 2);
    for (let y = centerY - reach; y <= centerY + reach; y++) {
      for (let x = centerX - reach; x <= centerX + reach; x++) {
        nextSolid[y * columns + x] = Number(solidAt(x - centerX, y - centerY, latticeBucketRadius, latticeGap, shellHalfThickness, cos, sin));
      }
    }
    for (let y = centerY - reach; y <= centerY + reach; y++) {
      for (let x = centerX - reach; x <= centerX + reach; x++) {
        const index = y * columns + x;
        const wasSolid = solid[index] === 1;
        const isSolid = nextSolid[index];
        if (wasSolid && !isSolid) {
          let rhoSum = 0, uxSum = 0, uySum = 0, fluidNeighbors = 0;
          for (let ny = Math.max(1, y - 1); ny <= Math.min(rows - 2, y + 1); ny++) {
            for (let nx = Math.max(1, x - 1); nx <= Math.min(columns - 2, x + 1); nx++) {
              const neighbor = ny * columns + nx;
              if (!solid[neighbor] && !nextSolid[neighbor]) {
                const neighborOffset = neighbor * 9;
                let rho = 0, ux = 0, uy = 0;
                for (let i = 0; i < 9; i++) {
                  const fi = f[neighborOffset + i];
                  rho += fi;
                  ux += EX[i] * fi;
                  uy += EY[i] * fi;
                }
                if (rho > 0.2) {
                  rhoSum += rho;
                  uxSum += ux / rho;
                  uySum += uy / rho;
                  fluidNeighbors++;
                }
              }
            }
          }
          const rx = x - centerX, ry = y - centerY;
          if (fluidNeighbors > 0) {
            equilibrium(rhoSum / fluidNeighbors, uxSum / fluidNeighbors, uySum / fluidNeighbors, f, index * 9);
          } else {
            equilibrium(1, -omegaLattice * ry, omegaLattice * rx, f, index * 9);
          }
        }
      }
    }
    for (let y = centerY - reach; y <= centerY + reach; y++) {
      const start = y * columns + centerX - reach;
      solid.set(nextSolid.subarray(start, start + 2 * reach + 1), start);
    }

    for (let y = 0; y < rows; y++) {
      for (let x = 1; x < columns; x++) {
        const index = y * columns + x;
        const offset = index * 9;
        if (solid[index]) {
          rhoField[index] = 1;
          continue;
        }
        let rho = 0, ux = 0, uy = 0;
        for (let i = 0; i < 9; i++) {
          const fi = f[offset + i];
          rho += fi;
          ux += EX[i] * fi;
          uy += EY[i] * fi;
        }
        const safeRho = Number.isFinite(rho) && rho > 0.2 ? rho : 1;
        rhoField[index] = safeRho;
        ux /= safeRho; uy /= safeRho;
        const speedSquared = ux * ux + uy * uy;
        if (speedSquared > maxLatticeSpeedSquared) {
          const scale = maxLatticeSpeed / Math.sqrt(speedSquared);
          ux *= scale; uy *= scale;
        }
        const rest = 1 - 1.5 * (ux * ux + uy * uy);
        for (let i = 0; i < 9; i++) {
          const eu = EX[i] * ux + EY[i] * uy;
          const feq = WEIGHTS[i] * safeRho * (rest + 3 * eu + 4.5 * eu * eu);
          post[offset + i] = f[offset + i] + (feq - f[offset + i]) / latticeRelaxation;
        }
      }
    }

    for (let y = 0; y < rows; y++) {
      for (let x = 1; x < columns - 1; x++) {
        const index = y * columns + x;
        if (solid[index]) continue;
        const offset = index * 9;
        f[offset] = post[offset];
        const rho = rhoField[index];
        for (let i = 1; i < 9; i++) {
          const sourceX = x - EX[i], sourceY = (y - EY[i] + rows) % rows;
          const source = sourceY * columns + sourceX;
          if (solid[source]) {
            const j = OPPOSITE[i];
            const rx = sourceX - centerX, ry = sourceY - centerY;
            const uw = solid[source] === 1 ? -omegaLattice * ry * EX[j] + omegaLattice * rx * EY[j] : 0;
            const bounced = post[offset + j] - 6 * WEIGHTS[j] * rho * uw;
            f[offset + i] = bounced;
            if (step >= relaxSteps && solid[source] === 1) {
              const fx = (post[offset + j] + bounced) * EX[j];
              const fy = (post[offset + j] + bounced) * EY[j];
              torqueSum += rx * fy - ry * fx;
            }
          } else {
            f[offset + i] = post[source * 9 + i];
          }
        }
      }
    }

    for (let y = 0; y < rows; y++) {
      equilibrium(1, inletLatticeSpeed, 0, f, (y * columns + 1) * 9);
      const sourceOffset = (y * columns + columns - 2) * 9;
      let rho = 0, ux = 0, uy = 0;
      for (let i = 0; i < 9; i++) {
        rho += f[sourceOffset + i];
        ux += EX[i] * f[sourceOffset + i];
        uy += EY[i] * f[sourceOffset + i];
      }
      const safeRho = Number.isFinite(rho) && rho > 0.2 ? rho : 1;
      equilibrium(safeRho, ux / safeRho, uy / safeRho, f, (y * columns + columns - 1) * 9);
    }
    if (options.onFrame && step % 10 === 0 && performance.now() >= nextFrameAt) {
      options.onFrame(snapshot());
      nextFrameAt = performance.now() + 80;
    }
  }

  const torqueLattice = steps > relaxSteps ? torqueSum / (steps - relaxSteps) : 0;
  const torquePerMeter = torqueLattice * latticeTorqueScale;
  const powerPerMeter = torquePerMeter * angularVelocity;
  const powerCoefficient = powerPerMeter / (0.5 * airDensity * windSpeed ** 3 * sweptAreaPerMeter);

  const result: TurbineSimulation = {
    tipSpeedRatio,
    angularVelocity,
    torquePerMeter,
    powerPerMeter,
    sweptAreaPerMeter,
    power: powerPerMeter * (2 * aspectRatio * bucketRadius),
    powerCoefficient,
    Reynolds: windSpeed * rotorDiameter / airKinematicViscosity,
    latticeReynolds: inletLatticeSpeed * 2 * latticeRadius / latticeViscosity,
    grid: { columns, rows },
    cellsPerDiameter,
    averagedSteps: Math.max(0, steps - relaxSteps),
  };

  if (options.withField) result.field = snapshot();

  return result;
}

export const defaultCurveRatios = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];

export function powerCurve(
  params: Omit<SavoniusParams, "tipSpeedRatio">,
  ratios: number[] = defaultCurveRatios,
): PowerCurvePoint[] {
  return ratios.map(tipSpeedRatio => {
    const simulation = simulateSavonius({ ...params, tipSpeedRatio });
    return {
      tipSpeedRatio,
      powerCoefficient: simulation.powerCoefficient,
      power: simulation.power,
      torquePerMeter: simulation.torquePerMeter,
    };
  });
}

export function bestOperatingPoint(curve: PowerCurvePoint[]) {
  return curve.reduce((best, point) => (point.powerCoefficient > best.powerCoefficient ? point : best));
}

export function annualEnergy(params: {
  sweptArea: number;
  powerCoefficient: number;
  averageWindSpeed: number;
  cutIn?: number;
  cutOut?: number;
}): AnnualEnergyEstimate {
  const { sweptArea, powerCoefficient, averageWindSpeed } = params;
  const cutIn = params.cutIn ?? 2.5, cutOut = params.cutOut ?? 20;
  let meanPower = 0;
  const binWidth = 0.5;
  for (let lower = cutIn; lower < cutOut; lower += binWidth) {
    const width = Math.min(binWidth, cutOut - lower);
    const v = lower + width / 2;
    const probability = Math.PI * v / (2 * averageWindSpeed ** 2) * Math.exp(-Math.PI * v ** 2 / (4 * averageWindSpeed ** 2));
    meanPower += probability * 0.5 * airDensity * powerCoefficient * sweptArea * v ** 3 * width;
  }
  return { meanPower, kWhPerYear: meanPower * 8760 / 1000 };
}

export function describeWind(speed: number): string {
  if (speed < 1.6) return "calm air";
  if (speed < 3.4) return "light breeze";
  if (speed < 5.5) return "gentle breeze";
  if (speed < 8) return "moderate breeze";
  if (speed < 10.8) return "fresh breeze";
  if (speed < 13.9) return "strong breeze";
  return "near gale";
}
