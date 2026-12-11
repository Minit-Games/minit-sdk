import seedrandom from 'seedrandom';
import { getConfigValue } from './config.js';
import { loadReplaySeed } from './inputReplayStorage.js';

export type RandomModule = { seedParam?: string; fallbackSeed?: string;  patchGlobal?: boolean };

let random: seedrandom.PRNG | undefined;
let generatedSeed: string | undefined;

export function getGeneratedSeed(): string | undefined {
    return generatedSeed;
}

function generateSeed(): string {
    generatedSeed = Date.now().toString();
    return generatedSeed;
}

function ensureInitialized(): void {
    if (random !== undefined) return;
    const seed = getConfigValue("seed") ?? loadReplaySeed() ?? generateSeed();
    console.log("[MinitSDK] Random seed =", seed);
    random = seedrandom(seed, { global: false });
}

export function patchSeed(seed: string): void {
    console.log("[MinitSDK] Patching global random with seed =", seed);
    random = seedrandom(seed, { global: false });
}

export function seededRandom() {
    ensureInitialized();
    return random!();
}
