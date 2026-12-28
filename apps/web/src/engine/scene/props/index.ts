/** Reusable scenery props: build once, place anywhere (see kit.ts and PropSet.tsx). */
export * from './kit';
export * from './PropSet';
export { broadleaf, pine, bush, getBroadleaves, getPines, getBushes } from './trees';
export { boulder, getBoulders, getPebbles } from './rocks';
export { fallenLog, jerseyBarrier, getLogs, getBarriers } from './logs';
export { sedan, boxTruck, getSedans, getTrucks, CAR_PAINT, TRUCK_PAINT } from './vehicles';
export { fieldPlacements, distToPath, type FieldProps } from './fieldPlacement';
