// Pure zone/geometry helpers derived from PRD Section 3 (World Layout).
// No Colyseus imports here — this file's logic is deliberately mirrored
// (not shared via tooling) on the client for SPACE-prompt display.

export type Team = "A" | "B";

export type ZoneId =
  | "bedroomB"
  | "livingB"
  | "garden"
  | "livingA"
  | "bedroomA"
  | "basementB"
  | "dirtZone"
  | "basementA";

export const WORLD_MIN_X = 60;
export const WORLD_MAX_X = 3140;
export const GROUND_Y_MAX = 720; // ground floor: 0-720
export const UNDERGROUND_Y_MIN = 720;
export const UNDERGROUND_Y_MAX = 1020;

export const HOME_THRESHOLD_B = 980; // garden -> living room B boundary
export const HOME_THRESHOLD_A = 2220; // garden -> living room A boundary

export function getZoneAt(x: number, y: number): ZoneId {
  if (y < GROUND_Y_MAX) {
    if (x < 500) return "bedroomB";
    if (x < 980) return "livingB";
    if (x < 2220) return "garden";
    if (x < 2700) return "livingA";
    return "bedroomA";
  }
  if (x < 980) return "basementB";
  if (x < 2220) return "dirtZone"; // impassable dead zone, no rooms
  return "basementA";
}

export function isEnemyBedroom(team: Team, x: number, y: number): boolean {
  const zone = getZoneAt(x, y);
  return (team === "B" && zone === "bedroomA") || (team === "A" && zone === "bedroomB");
}

export function ownBedroomZone(team: Team): ZoneId {
  return team === "A" ? "bedroomA" : "bedroomB";
}

export function isOwnHome(team: Team, x: number, y: number): boolean {
  const zone = getZoneAt(x, y);
  if (team === "B") return zone === "bedroomB" || zone === "livingB";
  return zone === "bedroomA" || zone === "livingA";
}

// Basement that holds a given team's jailed prisoners (opposite letter, per PRD 5.5).
export function jailBasementForTeam(team: Team): ZoneId {
  return team === "A" ? "basementB" : "basementA";
}

export function isInZone(zone: ZoneId, x: number, y: number): boolean {
  return getZoneAt(x, y) === zone;
}

// Deposit fires the instant the player's X crosses their own home threshold
// while carrying cash, restricted to ground floor (garden/living rooms).
export function crossedHomeThreshold(team: Team, prevX: number, x: number, y: number): boolean {
  if (y >= GROUND_Y_MAX) return false;
  if (team === "B") return prevX >= HOME_THRESHOLD_B && x < HOME_THRESHOLD_B;
  return prevX <= HOME_THRESHOLD_A && x > HOME_THRESHOLD_A;
}

export const JAIL_POSITIONS: Record<"basementA" | "basementB", { x: number; y: number }> = {
  basementB: { x: 400, y: 880 }, // holds Team A prisoners
  basementA: { x: 2800, y: 880 }, // holds Team B prisoners
};

export const SPAWN_POINTS: Record<Team, { x: number; y: number }[]> = {
  B: [
    { x: 600, y: 620 },
    { x: 750, y: 620 },
  ],
  A: [
    { x: 2450, y: 620 },
    { x: 2600, y: 620 },
  ],
};

// 3 fixed floor spots per master bedroom, mirrored layout.
export const BEDROOM_BUNDLE_SPOTS: Record<Team, { x: number; y: number }[]> = {
  B: [
    { x: 120, y: 680 },
    { x: 200, y: 680 },
    { x: 320, y: 680 },
  ],
  A: [
    { x: 2880, y: 680 },
    { x: 3000, y: 680 },
    { x: 3080, y: 680 },
  ],
};
