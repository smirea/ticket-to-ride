import { GAME_MAPS } from './maps';

export * from './ids';
export * from './rng';
export * from './stack';
export * from './patch';
export * from './route-graph';
export * from './state';
export * from './maps';
export * from './mechanics';
export * from './engine';
export * from './save';
export * from './options';
export * from './view';
export * from './view-helpers';
export * from './timeline';
export * from './invariants';
export * from './bots';
export * from './events';
export * from './record';
export * from './scenarios';

// Maps resolve their mechanics lazily (see maps/define.ts); touching them here, once every module has loaded,
// keeps a map with a missing or misconfigured mechanic failing at import time.
for (const map of GAME_MAPS) void map.mechanics;
