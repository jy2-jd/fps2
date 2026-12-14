import clientHtml from './client.html';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1. 메인 페이지 요청 시 HTML 클라이언트 반환
    if (url.pathname === '/') {
      return new Response(clientHtml, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }

    // 2. WebSocket 연결 요청 (/ws?room=arena1&name=Player)
    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected WebSocket', { status: 426 });
      }

      const roomName = url.searchParams.get('room') || 'default-arena';
      // 방 이름에 기반한 고유 Durable Object ID 생성
      const roomId = env.GAME_ROOM.idFromName(roomName);
      const roomStub = env.GAME_ROOM.get(roomId);

      return roomStub.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};

// ============================================================================
// Durable Object: 실시간 데스매치 게임 방 인스턴스
// ============================================================================
export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.sessions = new Map(); // WebSocket -> playerId
    this.players = new Map();  // playerId -> PlayerState
    this.bullets = [];         // 활성 투사체 배열
    this.arena = { width: 1200, height: 800 };
    this.obstacles = [
      { x: 300, y: 200, w: 80, h: 200 },
      { x: 820, y: 400, w: 80, h: 200 },
      { x: 520, y: 360, w: 160, h: 80 },
    ];
    this.tickInterval = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const playerName = (url.searchParams.get('name') || 'Agent').slice(0, 14);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.handleSession(server, playerName);

    return new Response(null, {
      status: 101,
      webSocket: client,
    });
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
      y: spawn.y,
      angle: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      input: { up: false, down: false, left: false, right: false },
      lastShot: 0,
      deadUntil: 0,
    };

    this.sessions.set(ws, id);
    this.players.set(id, player);

    // 접속 초기화 패킷 전송
    ws.send(JSON.stringify({
      type: 'init',
      id,
      arena: this.arena,
      obstacles: this.obstacles,
    }));

    // 게임 루프가 멈춰있다면 시작 (30 TPS)
    if (!this.tickInterval) {
      this.startLoop();
    }

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        const p = this.players.get(id);
        if (!p) return;

        if (msg.type === 'input') {
          p.input = msg.input;
          p.angle = msg.angle;
        } else if (msg.type === 'shoot') {
          this.spawnBullet(p);
        }
      } catch (e) {
        // 잘못된 페이로드 무시
      }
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
    for (let i = 0; i < 20; i++) {
      const x = 80 + Math.random() * (this.arena.width - 160);
      const y = 80 + Math.random() * (this.arena.height - 160);
      if (!this.collidesWithObstacles(x, y, 22)) {
        return { x, y };
      }
    }
    return { x: 100, y: 100 };
  }

  collidesWithObstacles(x, y, radius) {
    for (const obs of this.obstacles) {
      const closestX = Math.max(obs.x, Math.min(x, obs.x + obs.w));
      const closestY = Math.max(obs.y, Math.min(y, obs.y + obs.h));
      const dx = x - closestX;
      const dy = y - closestY;
      if (dx * dx + dy * dy < radius * radius) return true;
    }
    return false;
  }

  spawnBullet(player) {
    const now = Date.now();
    if (player.hp <= 0 || now - player.lastShot < 180) return; // 연사 속도 제한
    player.lastShot = now;

    const speed = 16;
    const gunOffset = 26;
    this.bullets.push({
      ownerId: player.id,
      color: player.color,
      x: player.x + Math.cos(player.angle) * gunOffset,
      y: player.y + Math.sin(player.angle) * gunOffset,
      vx: Math.cos(player.angle) * speed,
      vy: Math.sin(player.angle) * speed,
      life: 65,
    });
  }

  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1000 / 30);
  }

  update() {
    const now = Date.now();
    const moveSpeed = 5.5;
    const playerRadius = 18;
    const events = [];

    // 1. 플레이어 이동 및 리스폰 처리
    for (const p of this.players.values()) {
      if (p.hp <= 0) {
        if (now >= p.deadUntil) {
          const spawn = this.getSafeSpawn();
          p.x = spawn.x;
          p.y = spawn.y;
          p.hp = p.maxHp;
        }
        continue;
      }

      let dx = 0;
      let dy = 0;
      if (p.input.up) dy -= 1;
      if (p.input.down) dy += 1;
      if (p.input.left) dx -= 1;
      if (p.input.right) dx += 1;

      if (dx !== 0 || dy !== 0) {
        const len = Math.hypot(dx, dy);
        dx = (dx / len) * moveSpeed;
        dy = (dy / len) * moveSpeed;

        // X축 이동 및 충돌 체크
        const nextX = Math.max(playerRadius, Math.min(this.arena.width - playerRadius, p.x + dx));
        if (!this.collidesWithObstacles(nextX, p.y, playerRadius)) {
          p.x = nextX;
        }

        // Y축 이동 및 충돌 체크
        const nextY = Math.max(playerRadius, Math.min(this.arena.height - playerRadius, p.y + dy));
        if (!this.collidesWithObstacles(p.x, nextY, playerRadius)) {
          p.y = nextY;
        }
      }
    }

    // 2. 총알 이동 및 피격 판정
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx;
      b.y += b.vy;
      b.life--;

      // 맵 밖 또는 장애물 충돌
      if (
        b.life <= 0 ||
        b.x < 0 || b.x > this.arena.width ||
        b.y < 0 || b.y > this.arena.height ||
        this.collidesWithObstacles(b.x, b.y, 4)
      ) {
        events.push({ type: 'hit', x: b.x, y: b.y, color: b.color });
        this.bullets.splice(i, 1);
        continue;
      }

      // 다른 플레이어 피격 체크
      for (const target of this.players.values()) {
        if (target.id === b.ownerId || target.hp <= 0) continue;
        if (Math.hypot(target.x - b.x, target.y - b.y) < playerRadius + 4) {
          target.hp -= 25;
          events.push({ type: 'hit', x: b.x, y: b.y, color: b.color });

          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 2500; // 2.5초 후 리스폰
            const killer = this.players.get(b.ownerId);
            if (killer) killer.kills += 1;

            events.push({
              type: 'kill',
              killer: killer ? killer.name : 'Unknown',
              victim: target.name,
              x: target.x,
              y: target.y,
              color: target.color,
            });
          }

          this.bullets.splice(i, 1);
          break;
        }
      }
    }

    // 3. 상태 스냅샷 브로드캐스트
    const snapshot = JSON.stringify({
      type: 'state',
      players: Array.from(this.players.values()).map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        angle: Math.round(p.angle * 100) / 100,
        hp: p.hp,
        kills: p.kills,
        deaths: p.deaths,
      })),
      bullets: this.bullets.map((b) => ({
        x: Math.round(b.x),
        y: Math.round(b.y),
        color: b.color,
      })),
      events,
    });

    for (const ws of this.sessions.keys()) {
      try {
        ws.send(snapshot);
      } catch (e) {
        this.sessions.delete(ws);
      }
    }
  }
}