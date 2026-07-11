import { Room, Client, Delayed } from "colyseus";
import { GameState, PlayerState, CashBundleState } from "../schema/GameState";
import {
  Team,
  isEnemyBedroom,
  isOwnHome,
  isInZone,
  jailBasementForTeam,
  JAIL_POSITIONS,
  SPAWN_POINTS,
  BEDROOM_BUNDLE_SPOTS,
  WORLD_MIN_X,
  WORLD_MAX_X,
} from "../zones";

const ROUND_DURATION = 300;
const COUNTDOWN_DURATION = 3;
const WIN_SCORE = 5;
const ROUNDS_TO_WIN_MATCH = 2;
const RESCUE_RANGE = 80;

function otherTeam(team: Team): Team {
  return team === "A" ? "B" : "A";
}

// Remembers what a bundle's location/isScored were immediately before it was
// picked up, so LOCK can restore it "to where it came from" per PRD 5.4.
interface PickupOrigin {
  location: string;
  isScored: boolean;
}

export class GameRoom extends Room<GameState> {
  maxClients = 4;
  code: string = "";

  private pickupOrigin = new Map<string, PickupOrigin>();
  private countdownHandle: Delayed | null = null;

  onCreate(options: any) {
    this.setState(new GameState());
    this.code = options?.code ?? GameRoom.generateCode();
    this.setMetadata({ code: this.code });

    this.onMessage("move", (client, message: { x: number; y: number }) => this.handleMove(client, message));
    this.onMessage("pickupCash", (client, message: { bundleId: string }) => this.handlePickupCash(client, message));
    this.onMessage("depositCash", (client, message: { bundleId: string }) => this.handleDepositCash(client, message));
    this.onMessage("lockPlayer", (client, message: { targetId: string }) => this.handleLockPlayer(client, message));
    this.onMessage("rescuePlayer", (client, message: { targetId: string }) => this.handleRescuePlayer(client, message));
    this.onMessage("stealScored", (client, message: { bundleId: string }) => this.handleStealScored(client, message));

    this.clock.setInterval(() => this.tickSecond(), 1000);
  }

  static generateCode(): string {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
    return code;
  }

  onJoin(client: Client, options: any) {
    const counts = this.teamCounts();
    const team: Team = counts.B < 2 ? "B" : "A";
    const spawnIndex = counts[team];
    const spawn = SPAWN_POINTS[team][spawnIndex] ?? SPAWN_POINTS[team][0];

    const player = new PlayerState();
    player.id = client.sessionId;
    player.name = (options?.name || "Player").slice(0, 16);
    player.team = team;
    player.x = spawn.x;
    player.y = spawn.y;
    this.state.players.set(client.sessionId, player);

    if (this.state.players.size === 4 && this.state.phase === "waiting") {
      this.startMatch();
    }
  }

  onLeave(client: Client) {
    // A disconnecting carrier must drop their bundle back where it came from,
    // otherwise it stays "carried" by a ghost forever.
    const carriedBundle = Array.from(this.state.cashBundles.values()).find(
      (b) => b.location === `carried:${client.sessionId}`
    );
    if (carriedBundle) {
      const origin = this.pickupOrigin.get(carriedBundle.id);
      if (origin) {
        carriedBundle.location = origin.location;
        carriedBundle.isScored = origin.isScored;
        this.pickupOrigin.delete(carriedBundle.id);
      }
    }
    this.state.players.delete(client.sessionId);
  }

  private teamCounts(): Record<Team, number> {
    const counts: Record<Team, number> = { A: 0, B: 0 };
    this.state.players.forEach((p) => {
      counts[p.team as Team]++;
    });
    return counts;
  }

  // ---- Match / round lifecycle ----

  private startMatch() {
    this.state.roundNumber = 1;
    this.state.winsA = 0;
    this.state.winsB = 0;
    this.resetRound();
    this.startCountdown();
  }

  private resetRound() {
    this.state.scoreA = 0;
    this.state.scoreB = 0;
    this.state.roundWinner = "";
    this.state.roundTimer = ROUND_DURATION;
    this.pickupOrigin.clear();

    this.state.cashBundles.clear();
    (["B", "A"] as Team[]).forEach((team) => {
      BEDROOM_BUNDLE_SPOTS[team].forEach((spot, i) => {
        const bundle = new CashBundleState();
        bundle.id = `${team.toLowerCase()}${i + 1}`;
        bundle.x = spot.x;
        bundle.y = spot.y;
        bundle.location = `bedroom${team}`;
        bundle.isScored = false;
        this.state.cashBundles.set(bundle.id, bundle);
      });
    });

    const spawnIndexByTeam: Record<Team, number> = { A: 0, B: 0 };
    this.state.players.forEach((player) => {
      const team = player.team as Team;
      const spawn = SPAWN_POINTS[team][spawnIndexByTeam[team]] ?? SPAWN_POINTS[team][0];
      spawnIndexByTeam[team]++;
      player.x = spawn.x;
      player.y = spawn.y;
      player.isCarryingCash = false;
      player.isJailed = false;
      player.jailTimer = 0;
    });
  }

  private startCountdown() {
    this.state.phase = "countdown";
    this.state.countdown = COUNTDOWN_DURATION;
    if (this.countdownHandle) this.countdownHandle.clear();
    this.countdownHandle = this.clock.setInterval(() => {
      this.state.countdown -= 1;
      if (this.state.countdown <= 0) {
        this.countdownHandle?.clear();
        this.countdownHandle = null;
        this.state.phase = "playing";
      }
    }, 1000);
  }

  private tickSecond() {
    if (this.state.phase !== "playing") return;

    this.state.players.forEach((player) => {
      if (player.isJailed) {
        player.jailTimer -= 1;
        if (player.jailTimer <= 0) {
          player.jailTimer = 0;
          player.isJailed = false;
        }
      }
    });

    this.state.roundTimer -= 1;
    if (this.state.roundTimer <= 0) {
      this.state.roundTimer = 0;
      this.endRoundByTimer();
    }
  }

  private checkWinCondition() {
    if (this.state.phase !== "playing") return;
    if (this.state.scoreA >= WIN_SCORE) this.endRound("A");
    else if (this.state.scoreB >= WIN_SCORE) this.endRound("B");
  }

  private endRoundByTimer() {
    if (this.state.scoreA === this.state.scoreB) {
      this.endRound(null); // tie: replay round, do not advance roundNumber
    } else {
      this.endRound(this.state.scoreA > this.state.scoreB ? "A" : "B");
    }
  }

  private endRound(winner: Team | null) {
    this.state.roundWinner = winner ?? "";
    this.state.phase = "roundEnd";

    if (winner) {
      if (winner === "A") this.state.winsA += 1;
      else this.state.winsB += 1;
    }

    const matchWon = this.state.winsA >= ROUNDS_TO_WIN_MATCH || this.state.winsB >= ROUNDS_TO_WIN_MATCH;

    this.clock.setTimeout(() => {
      if (matchWon) {
        this.state.matchWinner = this.state.winsA >= ROUNDS_TO_WIN_MATCH ? "A" : "B";
        this.state.phase = "matchEnd";
        return;
      }
      if (winner) this.state.roundNumber += 1; // tie replays same round number
      this.resetRound();
      this.startCountdown();
    }, 3000);
  }

  // ---- Message handlers ----

  private handleMove(client: Client, message: { x: number; y: number }) {
    const player = this.state.players.get(client.sessionId);
    if (!player || player.isJailed || this.state.phase !== "playing") return;
    player.x = Math.max(WORLD_MIN_X, Math.min(WORLD_MAX_X, message.x));
    player.y = message.y;
  }

  private handlePickupCash(client: Client, { bundleId }: { bundleId: string }) {
    const player = this.state.players.get(client.sessionId);
    const bundle = this.state.cashBundles.get(bundleId);
    if (!player || !bundle || this.state.phase !== "playing") return;
    if (player.isJailed || player.isCarryingCash) return;
    if (bundle.isScored) return; // scored bundles go through stealScored
    if (!isEnemyBedroom(player.team as Team, player.x, player.y)) return;
    if (bundle.location !== `bedroom${otherTeam(player.team as Team)}`) return;

    this.pickupOrigin.set(bundle.id, { location: bundle.location, isScored: bundle.isScored });
    bundle.location = `carried:${player.id}`;
    player.isCarryingCash = true;
  }

  private handleStealScored(client: Client, { bundleId }: { bundleId: string }) {
    const player = this.state.players.get(client.sessionId);
    const bundle = this.state.cashBundles.get(bundleId);
    if (!player || !bundle || this.state.phase !== "playing") return;
    if (player.isJailed || player.isCarryingCash) return;
    if (!bundle.isScored) return;
    if (!isEnemyBedroom(player.team as Team, player.x, player.y)) return;
    if (bundle.location !== `scored:${otherTeam(player.team as Team)}`) return;

    this.pickupOrigin.set(bundle.id, { location: bundle.location, isScored: bundle.isScored });
    bundle.location = `carried:${player.id}`;
    player.isCarryingCash = true;
  }

  private handleDepositCash(client: Client, { bundleId }: { bundleId: string }) {
    const player = this.state.players.get(client.sessionId);
    const bundle = this.state.cashBundles.get(bundleId);
    if (!player || !bundle || this.state.phase !== "playing") return;
    if (!player.isCarryingCash || bundle.location !== `carried:${player.id}`) return;
    if (!isOwnHome(player.team as Team, player.x, player.y)) return;

    const origin = this.pickupOrigin.get(bundle.id);
    const team = player.team as Team;

    if (origin?.isScored) {
      // Steal-back: original scoring team loses a point, this team gains one.
      const scoringTeam = origin.location.replace("scored:", "") as Team;
      if (scoringTeam === "A") this.state.scoreA = Math.max(0, this.state.scoreA - 1);
      else this.state.scoreB = Math.max(0, this.state.scoreB - 1);
    }

    if (team === "A") this.state.scoreA += 1;
    else this.state.scoreB += 1;

    bundle.location = `scored:${team}`;
    bundle.isScored = true;
    player.isCarryingCash = false;
    this.pickupOrigin.delete(bundle.id);

    this.checkWinCondition();
  }

  private handleLockPlayer(client: Client, { targetId }: { targetId: string }) {
    const locker = this.state.players.get(client.sessionId);
    const target = this.state.players.get(targetId);
    if (!locker || !target || this.state.phase !== "playing") return;
    if (locker.isJailed || target.isJailed) return;
    if (locker.team === target.team) return; // no friendly fire
    if (!isOwnHome(locker.team as Team, locker.x, locker.y)) return;
    if (!isOwnHome(locker.team as Team, target.x, target.y)) return;

    if (target.isCarryingCash) {
      const carriedBundle = Array.from(this.state.cashBundles.values()).find(
        (b) => b.location === `carried:${target.id}`
      );
      if (carriedBundle) {
        const origin = this.pickupOrigin.get(carriedBundle.id);
        if (origin) {
          carriedBundle.location = origin.location;
          carriedBundle.isScored = origin.isScored;
          this.pickupOrigin.delete(carriedBundle.id);
        }
      }
      target.isCarryingCash = false;
    }

    target.isJailed = true;
    target.jailTimer = 60;
    const jailZone = jailBasementForTeam(target.team as Team) as "basementA" | "basementB";
    const jailPos = JAIL_POSITIONS[jailZone];
    target.x = jailPos.x;
    target.y = jailPos.y;
  }

  private handleRescuePlayer(client: Client, { targetId }: { targetId: string }) {
    const rescuer = this.state.players.get(client.sessionId);
    const target = this.state.players.get(targetId);
    if (!rescuer || !target || this.state.phase !== "playing") return;
    if (rescuer.team !== target.team) return;
    if (!target.isJailed) return;

    const jailZone = jailBasementForTeam(rescuer.team as Team) as "basementA" | "basementB";
    if (!isInZone(jailZone, rescuer.x, rescuer.y)) return;
    const dist = Math.hypot(rescuer.x - target.x, rescuer.y - target.y);
    if (dist > RESCUE_RANGE) return;

    target.isJailed = false;
    target.jailTimer = 0;
  }
}
