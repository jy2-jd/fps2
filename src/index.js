import clientHtml from './client.html';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/') {
      return new Response(clientHtml, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }
      const roomName = url.searchParams.get('room') || 'urban-arena-1';
      const roomId = env.GAME_ROOM.idFromName(roomName);
      return env.GAME_ROOM.get(roomId).fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};

// ============================================================================
// 무기 스펙 정의 (서버 권위 검증용)
// ============================================================================
const WEAPONS = {
  pistol: { id: 'pistol', name: 'P250 권총', cost: 0, damage: 25, cooldown: 240, speed: 2.2, spread: 0.01 },
  smg:    { id: 'smg',    name: 'MP5 기관단총', cost: 2, damage: 20, cooldown: 105, speed: 2.4, spread: 0.035 },
  rifle:  { id: 'rifle',  name: 'AK-47 돌격소총', cost: 4, damage: 38, cooldown: 165, speed: 2.8, spread: 0.018 },
  sniper: { id: 'sniper', name: 'AWP 저격소총', cost: 7, damage: 100, cooldown: 950, speed: 4.5, spread: 0.001 },
};

// ============================================================================
// Durable Object: 3D 시가전 FPS 데스매치 서버
// ============================================================================
export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.sessions = new Map();
    this.players = new Map();
    this.bullets = [];
    this.arenaSize = 96; // 96m x 96m 시가전 맵

    // 현실적인 시가전 오브젝트 배치 (type으로 클라이언트에서 텍스처/재질 구분)
    // stair: 경사로/계단 (해당 영역 위를 걸어 올라갈 수 있음)
    this.obstacles = [
      // 중앙 2층 전술 벙커 본체 & 옥상 바닥
      { x: 0, y: 2.0, z: 0, w: 12, h: 4.0, d: 10, type: 'building' },
      // 중앙 벙커로 올라가는 양쪽 계단(경사로)
      { x: -8.5, y: 2.0, z: 0, w: 5, h: 4.0, d: 3.5, type: 'stair', dir: 'x+' },
      { x: 8.5, y: 2.0, z: 0, w: 5, h: 4.0, d: 3.5, type: 'stair', dir: 'x-' },

      // 화물 컨테이너 (붉은색/파란색)
      { x: -22, y: 1.5, z: -16, w: 4, h: 3.0, d: 10, type: 'container_red' },
      { x: 22, y: 1.5, z: 16, w: 4, h: 3.0, d: 10, type: 'container_blue' },
      { x: -18, y: 1.5, z: 22, w: 10, h: 3.0, d: 4, type: 'container_blue' },
      { x: 18, y: 1.5, z: -22, w: 10, h: 3.0, d: 4, type: 'container_red' },

      // 나무 크레이트(보급 상자) 엄폐물
      { x: -12, y: 0.9, z: -8, w: 1.8, h: 1.8, d: 1.8, type: 'crate' },
      { x: -10.2, y: 0.9, z: -8, w: 1.8, h: 1.8, d: 1.8, type: 'crate' },
      { x: -11.1, y: 2.7, z: -8, w: 1.8, h: 1.8, d: 1.8, type: 'crate' },

      { x: 12, y: 0.9, z: 8, w: 1.8, h: 1.8, d: 1.8, type: 'crate' },
      { x: 10.2, y: 0.9, z: 8, w: 1.8, h: 1.8, d: 1.8, type: 'crate' },

      // 콘크리트 방호벽 (바리케이드)
      { x: 0, y: 0.65, z: -18, w: 8, h: 1.3, d: 0.8, type: 'concrete' },
      { x: 0, y: 0.65, z: 18, w: 8, h: 1.3, d: 0.8, type: 'concrete' },
      { x: -26, y: 0.65, z: 0, w: 0.8, h: 1.3, d: 8, type: 'concrete' },
      { x: 26, y: 0.65, z: 0, w: 0.8, h: 1.3, d: 8, type: 'concrete' },
    ];

    this.tickInterval = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const name = (url.searchParams.get('name') || 'Soldier').slice(0, 14);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.handleSession(server, name);
    return new Response(null, { status: 101, webSocket: client });
  }

  handleSession(ws, name) {
    ws.accept();
    const id = crypto.randomUUID().slice(0, 8);
    const teamColors = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899'];
    const color = teamColors[Math.floor(Math.random() * teamColors.length)];

    const spawn = this.getSafeSpawn();
    const player = {
      id,
      name,
      color,
      x: spawn.x,
      y: 0,
      z: spawn.z,
      vy: 0,
      yaw: 0,
      pitch: 0,
      hp: 100,
      kills: 0,        // 총 킬 수
      credits: 0,      // 무기 구매용 사용 가능 킬 포인트
      deaths: 0,
      weapon: 'pistol',
      ownedWeapons: ['pistol'],
      input: { f: false, b: false, l: false, r: false, jump: false },
      lastShot: 0,
      deadUntil: 0,
    };

    this.sessions.set(ws, id);
    this.players.set(id, player);

    ws.send(JSON.stringify({
      type: 'init',
      id,
      arenaSize: this.arenaSize,
      obstacles: this.obstacles,
      weapons: WEAPONS,
    }));

    if (!this.tickInterval) this.startLoop();

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        const p = this.players.get(id);
        if (!p) return;

        if (msg.type === 'input') {
          p.input = msg.input;
          p.yaw = msg.yaw;
          p.pitch = msg.pitch;
        } else if (msg.type === 'shoot') {
          this.spawnBullet(p);
        } else if (msg.type === 'buy') {
          this.handleBuyWeapon(p, msg.weaponId);
        }
      } catch (e) {}
    });

    const cleanup = () => {
      this.sessions.delete(ws);
      this.players.delete(id);
      if (this.sessions.size === 0 && this.tickInterval) {
        clearInterval(this.tickInterval);
        this.tickInterval = null;
        this.bullets = [];
      }
    };

    ws.addEventListener('close', cleanup);
    ws.addEventListener('error', cleanup);
  }

  handleBuyWeapon(p, weaponId) {
    const spec = WEAPONS[weaponId];
    if (!spec) return;

    // 이미 보유한 무기면 즉시 장착
    if (p.ownedWeapons.includes(weaponId)) {
      p.weapon = weaponId;
      return;
    }

    // 킬 크레딧이 충분하면 구매 후 장착
    if (p.credits >= spec.cost) {
      p.credits -= spec.cost;
      p.ownedWeapons.push(weaponId);
      p.weapon = weaponId;
    }
  }

  getSafeSpawn() {
    const limit = this.arenaSize / 2 - 6;
    for (let i = 0; i < 30; i++) {
      const x = (Math.random() * 2 - 1) * limit;
      const z = (Math.random() * 2 - 1) * limit;
      if (!this.collidesHorizontal(x, 0, z, 1.2, 2.0)) {
        return { x, z };
      }
    }
    return { x: -35, z: -35 };
  }

  // 현재 (x, z) 위치에서 밟고 설 수 있는 바닥/옥상/계단 높이 계산
  getSupportHeight(x, y, z, r) {
    let supportY = 0;
    for (const obs of this.obstacles) {
      const halfW = obs.w / 2 + r * 0.5;
      const halfD = obs.d / 2 + r * 0.5;
      if (Math.abs(x - obs.x) <= halfW && Math.abs(z - obs.z) <= halfD) {
        if (obs.type === 'stair') {
          const minX = obs.x - obs.w / 2;
          const maxX = obs.x + obs.w / 2;
          const ratio = obs.dir === 'x+'
            ? Math.max(0, Math.min(1, (x - minX) / obs.w))
            : Math.max(0, Math.min(1, (maxX - x) / obs.w));
          const stairTop = ratio * obs.h;
          if (y + 0.6 >= stairTop) {
            supportY = Math.max(supportY, stairTop);
          }
        } else {
          const topY = obs.y + obs.h / 2;
          if (y + 0.5 >= topY) {
            supportY = Math.max(supportY, topY);
          }
        }
      }
    }
    return supportY;
  }

  // 수평 벽 충돌 검사 (계단 및 발 밑 0.45m 이하 턱은 자연스럽게 올라감)
  collidesHorizontal(x, y, z, r, h) {
    for (const obs of this.obstacles) {
      if (obs.type === 'stair') continue;
      const halfW = obs.w / 2 + r;
      const halfD = obs.d / 2 + r;
      const minY = obs.y - obs.h / 2;
      const maxY = obs.y + obs.h / 2;

      if (
        Math.abs(x - obs.x) < halfW &&
        Math.abs(z - obs.z) < halfD &&
        y + 0.45 < maxY &&
        y + h > minY
      ) {
        return true;
      }
    }
    return false;
  }

  // 총알 장애물 충돌 검사
  bulletHitsObstacle(x, y, z) {
    for (const obs of this.obstacles) {
      const halfW = obs.w / 2;
      const halfD = obs.d / 2;
      const minY = obs.y - obs.h / 2;
      const maxY = obs.y + obs.h / 2;
      if (
        Math.abs(x - obs.x) < halfW &&
        Math.abs(z - obs.z) < halfD &&
        y >= minY && y <= maxY
      ) {
        return true;
      }
    }
    return false;
  }

  spawnBullet(p) {
    const now = Date.now();
    const spec = WEAPONS[p.weapon] || WEAPONS.pistol;
    if (p.hp <= 0 || now - p.lastShot < spec.cooldown) return;
    p.lastShot = now;

    // 탄 퍼짐(Spread) 적용
    const yaw = p.yaw + (Math.random() - 0.5) * spec.spread;
    const pitch = p.pitch + (Math.random() - 0.5) * spec.spread;

    const dirX = -Math.sin(yaw) * Math.cos(pitch);
    const dirY = Math.sin(pitch);
    const dirZ = -Math.cos(yaw) * Math.cos(pitch);
    const eyeHeight = p.y + 1.55;

    this.bullets.push({
      ownerId: p.id,
      weapon: p.weapon,
      damage: spec.damage,
      color: p.weapon === 'sniper' ? '#ffdd00' : '#ffaa33',
      x: p.x + dirX * 1.1,
      y: eyeHeight + dirY * 1.1,
      z: p.z + dirZ * 1.1,
      vx: dirX * spec.speed,
      vy: dirY * spec.speed,
      vz: dirZ * spec.speed,
      life: 45,
    });
  }

  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1000 / 30);
  }

  update() {
    const now = Date.now();
    const moveSpeed = 0.34;
    const playerRadius = 0.6;
    const playerHeight = 1.9;
    const halfArena = this.arenaSize / 2 - playerRadius;
    const events = [];

    for (const p of this.players.values()) {
      if (p.hp <= 0) {
        if (now >= p.deadUntil) {
          const spawn = this.getSafeSpawn();
          p.x = spawn.x;
          p.y = 0;
          p.z = spawn.z;
          p.vy = 0;
          p.hp = 100;
        }
        continue;
      }

      const forwardX = -Math.sin(p.yaw);
      const forwardZ = -Math.cos(p.yaw);
      const rightX = Math.cos(p.yaw);
      const rightZ = -Math.sin(p.yaw);

      let dx = 0;
      let dz = 0;
      if (p.input.f) { dx += forwardX; dz += forwardZ; }
      if (p.input.b) { dx -= forwardX; dz -= forwardZ; }
      if (p.input.r) { dx += rightX; dz += rightZ; }
      if (p.input.l) { dx -= rightX; dz -= rightZ; }

      if (dx !== 0 || dz !== 0) {
        const len = Math.hypot(dx, dz);
        dx = (dx / len) * moveSpeed;
        dz = (dz / len) * moveSpeed;

        const nextX = Math.max(-halfArena, Math.min(halfArena, p.x + dx));
        if (!this.collidesHorizontal(nextX, p.y, p.z, playerRadius, playerHeight)) {
          p.x = nextX;
        }

        const nextZ = Math.max(-halfArena, Math.min(halfArena, p.z + dz));
        if (!this.collidesHorizontal(p.x, p.y, nextZ, playerRadius, playerHeight)) {
          p.z = nextZ;
        }
      }

      // 지형 지지 높이(바닥/계단/옥상) 계산 및 점프/중력 처리
      const groundY = this.getSupportHeight(p.x, p.y, p.z, playerRadius);
      if (p.input.jump && Math.abs(p.y - groundY) < 0.08) {
        p.vy = 0.42;
      }

      p.y += p.vy;
      if (p.y > groundY) {
        p.vy -= 0.026;
      } else {
        p.y = groundY;
        p.vy = 0;
      }
    }

    // 총알 업데이트 및 피격 판정
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx;
      b.y += b.vy;
      b.z += b.vz;
      b.life--;

      if (
        b.life <= 0 ||
        b.y < 0 ||
        Math.abs(b.x) > this.arenaSize / 2 ||
        Math.abs(b.z) > this.arenaSize / 2 ||
        this.bulletHitsObstacle(b.x, b.y, b.z)
      ) {
        events.push({ type: 'hit', x: b.x, y: b.y, z: b.z, color: b.color });
        this.bullets.splice(i, 1);
        continue;
      }

      for (const target of this.players.values()) {
        if (target.id === b.ownerId || target.hp <= 0) continue;
        const horizDist = Math.hypot(target.x - b.x, target.z - b.z);
        if (horizDist < 0.72 && b.y >= target.y && b.y <= target.y + playerHeight) {
          target.hp -= b.damage;
          events.push({ type: 'hit', x: b.x, y: b.y, z: b.z, color: '#ef4444' });

          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 3000;
            const killer = this.players.get(b.ownerId);
            if (killer) {
              killer.kills += 1;
              killer.credits += 1; // 무기 구매용 킬 포인트 +1 지급
            }

            events.push({
              type: 'kill',
              killer: killer ? killer.name : 'Unknown',
              victim: target.name,
              weapon: b.weapon.toUpperCase(),
              x: target.x,
              y: target.y + 1,
              z: target.z,
              color: '#ef4444',
            });
          }

          this.bullets.splice(i, 1);
          break;
        }
      }
    }

    const snapshot = JSON.stringify({
      type: 'state',
      players: Array.from(this.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        x: Math.round(p.x * 100) / 100,
        y: Math.round(p.y * 100) / 100,
        z: Math.round(p.z * 100) / 100,
        yaw: Math.round(p.yaw * 100) / 100,
        hp: p.hp,
        kills: p.kills,
        credits: p.credits,
        deaths: p.deaths,
        weapon: p.weapon,
        ownedWeapons: p.ownedWeapons,
      })),
      bullets: this.bullets.map((b) => ({
        x: Math.round(b.x * 10) / 10,
        y: Math.round(b.y * 10) / 10,
        z: Math.round(b.z * 10) / 10,
        color: b.color,
      })),
      events,
    });

    for (const ws of this.sessions.keys()) {
      try { ws.send(snapshot); } catch (e) { this.sessions.delete(ws); }
    }
  }
}