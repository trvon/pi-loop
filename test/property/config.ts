const DEFAULT_SEED = 0x5eed;
const MIN_INT32 = -2_147_483_648;
const MAX_INT32 = 2_147_483_647;

function readPositiveInteger(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive safe integer`);
  }
  return parsed;
}

function readSeedInteger(name: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^-?[0-9]+$/.test(value)) {
    throw new Error(`${name} must be a 32-bit signed integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_INT32 || parsed > MAX_INT32) {
    throw new Error(`${name} must be a 32-bit signed integer`);
  }
  return parsed;
}

export function propertyOptions(defaultNumRuns = 100, maxNumRuns = Number.MAX_SAFE_INTEGER) {
  const configuredRuns = readPositiveInteger("FC_NUM_RUNS", process.env.FC_NUM_RUNS);
  const configuredSeed = readSeedInteger("FC_SEED", process.env.FC_SEED);
  const path = process.env.FC_PATH;
  if (path !== undefined && configuredSeed === undefined) {
    throw new Error("FC_PATH requires FC_SEED for deterministic replay");
  }

  return {
    numRuns: Math.min(configuredRuns ?? defaultNumRuns, maxNumRuns),
    ...(configuredRuns === undefined || configuredSeed !== undefined
      ? { seed: configuredSeed ?? DEFAULT_SEED }
      : {}),
    ...(path === undefined ? {} : { path }),
  };
}
