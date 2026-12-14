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
      const roomName = url.searchParams.get('room') || 'fps-arena-1';
      const roomId = env.GAME_ROOM.idFromName(roomName);
      return env.GAME_ROOM.get(roomId).fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};

// ============================================================================
// Durable Object: 3D FPS 데스매치 게임 서버
// ============================================================================
export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.sessions = new Map();
    this.players = new Map();
    this.bullets = [];
    this.arenaSize = 80; // -40 ~ +40 미터 크기
    // 3D 장애물 (중심 좌표 x, y, z 및 크기 w, h, d)
    this.obstacles = [
      { x: 0, y: 2, z: 0, w: 6, h: 4, d: 6 },
      { x: -16, y: 1.5, z: -14, w: 8, h: 3, d: 3 },
      { x: 16, y: 1.5, z: 14, w: 8, h: 3, d: 3 },
      { x: -15, y: 2.5, z: 15, w: 4, h: 5, d: 4 },
      { x: 15, y: 2.5, z: -15, w: 4, h: 5, d: 4 },
    ];
    this.tickInterval = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const name = (url.searchParams.get('name') || 'Agent').slice(0, 14);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.handleSession(server, name);
    return new Response(null, { status: 101, webSocket: client });
  }

  handleSession(ws, name) {
    ws.accept();
    const id = crypto.randomUUID().slice(0, 8);
    const colors = ['#00f3ff', '#ff007f', '#00ff66', '#ffaa00', '#b84dff', '#ffff00'];
    const color = colors[Math.floor(Math.random() * colors.length)];

    const spawn = this.getSafeSpawn();
    const player = {
      id,
      name,
      color,
      x: spawn.x,
      y: 0, // 발바닥 기준 높이 (0 = 바닥)
      z: spawn.z,
      vy: 0,
      yaw: 0,
      pitch: 0,
      hp: 100,
      kills: 0,
      deaths: 0,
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

  getSafeSpawn() {
    const limit = this.arenaSize / 2 - 4;
    for (let i = 0; i < 25; i++) {
      const x = (Math.random() * 2 - 1) * limit;
      const z = (Math.random() * 2 - 1) * limit;
      if (!this.collidesWithObstacles(x, 0, z, 1.0, 2.0)) {
        return { x, z };
      }
    }
    return { x: -25, z: -25 };
  }

  // 3D AABB 충돌 검사 (플레이어 반경 r, 키 h)
  collidesWithObstacles(x, y, z, r, h) {
    for (const obs of this.obstacles) {
      const halfW = obs.w / 2 + r;
      const halfD = obs.d / 2 + r;
      const minY = obs.y - obs.h / 2;
      const maxY = obs.y + obs.h / 2;

      if (
        Math.abs(x - obs.x) < halfW &&
        Math.abs(z - obs.z) < halfD &&
        y < maxY &&
        y + h > minY
      ) {
        return true;
      }
    }
    return false;
  }

  spawnBullet(p) {
    const now = Date.now();
    if (p.hp <= 0 || now - p.lastShot < 200) return;
    p.lastShot = now;

    // 3D 시선 방향 벡터 계산 (Three.js Euler YXZ 기준)
    const dirX = -Math.sin(p.yaw) * Math.cos(p.pitch);
    const dirY = Math.sin(p.pitch);
    const dirZ = -Math.cos(p.yaw) * Math.cos(p.pitch);

    const speed = 1.8;
    const eyeHeight = p.y + 1.5;

    this.bullets.push({
      ownerId: p.id,
      color: p.color,
      x: p.x + dirX * 1.1,
      y: eyeHeight + dirY * 1.1,
      z: p.z + dirZ * 1.1,
      vx: dirX * speed,
      vy: dirY * speed,
      vz: dirZ * speed,
      life: 50,
    });
  }

  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1000 / 30);
  }

  update() {
    const now = Date.now();
    const moveSpeed = 0.35;
    const playerRadius = 0.6;
    const playerHeight = 1.9;
    const halfArena = this.arenaSize / 2 - playerRadius;
    const events = [];

    // 1. 플레이어 3D 이동 및 점프 처리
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

      // 시야각(yaw) 기준 전후좌우 벡터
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
        if (!this.collidesWithObstacles(nextX, p.y, p.z, playerRadius, playerHeight)) {
          p.x = nextX;
        }

        const nextZ = Math.max(-halfArena, Math.min(halfArena, p.z + dz));
        if (!this.collidesWithObstacles(p.x, p.y, nextZ, playerRadius, playerHeight)) {
          p.z = nextZ;
        }
      }

      // 점프 및 중력
      if (p.input.jump && p.y === 0) {
        p.vy = 0.42;
      }
      p.y += p.vy;
      if (p.y > 0) {
        p.vy -= 0.025; // 중력 가속도
      } else {
        p.y = 0;
        p.vy = 0;
      }
    }

    // 2. 3D 총알 물리 및 피격 판정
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
        this.collidesWithObstacles(b.x, b.y, b.z, 0.15, 0.15)
      ) {
        events.push({ type: 'hit', x: b.x, y: b.y, z: b.z, color: b.color });
        this.bullets.splice(i, 1);
        continue;
      }

      for (const target of this.players.values()) {
        if (target.id === b.ownerId || target.hp <= 0) continue;
        const horizDist = Math.hypot(target.x - b.x, target.z - b.z);
        if (horizDist < 0.75 && b.y >= target.y && b.y <= target.y + playerHeight) {
          target.hp -= 25;
          events.push({ type: 'hit', x: b.x, y: b.y, z: b.z, color: b.color });

          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 3000;
            const killer = this.players.get(b.ownerId);
            if (killer) killer.kills += 1;

            events.push({
              type: 'kill',
              killer: killer ? killer.name : 'Unknown',
              victim: target.name,
              x: target.x,
              y: target.y + 1,
              z: target.z,
              color: target.color,
            });
          }

          this.bullets.splice(i, 1);
          break;
        }
      }
    }

    // 3. 3D 스냅샷 브로드캐스트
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
        deaths: p.deaths,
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