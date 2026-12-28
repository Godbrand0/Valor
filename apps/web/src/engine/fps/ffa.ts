/**
 * Free-for-all: the open-country map (the trail, the farm, the town, the port)
 * with nobody on it but players. The server (apps/api/src/services/ffa_server.rs)
 * runs the round: where you drop, your health, kills, health packs and guns on
 * the floor. This is the client's side of the shared facts.
 */
import { CAMPAIGN, type Mission } from './campaign';

/** Seats in a round. MUST match MAX_PLAYERS in ffa_server.rs: the scene keeps
 *  one body for each of the others. */
export const FFA_MAX_PLAYERS = 10;

const ROAD = CAMPAIGN.find((m) => m.id === 'road-1');
if (!ROAD) throw new Error('ffa: the open-road op is missing from the campaign');

/** The map without the campaign: no squads, no objectives, no plates lying about
 *  (health packs and guns are the server's, and arrive with the round). */
export const FFA_MISSION: Mission = {
  ...ROAD,
  id: 'ffa',
  op: 'FREE-FOR-ALL',
  name: 'OPEN GROUND',
  brief: 'every operator for themselves',
  story: undefined,
  enemies: [],
  objectives: [],
  pickups: [],
};

/** Body-part tags the server accepts on a hit claim. */
export type FfaPart = 'head' | 'torso' | 'arm' | 'leg';
