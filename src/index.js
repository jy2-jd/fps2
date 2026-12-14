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
      const roomName = url.searchParams.get('room') || 'warzone-240';
      const roomId = env.GAME_ROOM.idFromName(roomName);
      return env.GAME_ROOM.get(roomId).fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};

// ============================================================================
// 무기 데이터 (데미지, 탄속, 공기저항, 중력낙차, 넉백, 연사속도)
// ============================================================================
const WEAPONS = {
  pistol: { id: 'pistol', name: 'P250 전술 권총', cost: 0, damage: 28, cooldown: 220, speed: 3.0, drag: 0.996, drop: 0.0035, knockback: 0.08, spread: 0.007 },
  smg:    { id: 'smg',    name: 'MP5-SD 기관단총', cost: 2, damage: 22, cooldown: 90,  speed: 3.3, drag: 0.995, drop: 0.0040, knockback: 0.06, spread: 0.024 },
  rifle:  { id: 'rifle',  name: 'AK-47 돌격소총', cost: 4, damage: 38, cooldown: 150, speed: 4.2, drag: 0.997, drop: 0.0028, knockback: 0.14, spread: 0.012 },
  sniper: { id: 'sniper', name: 'AWP 대물 저격총', cost: 7, damage: 98, cooldown: 950, speed: 6.8, drag: 0.999, drop: 0.0012, knockback: 0.35, spread: 0.0003 },
};

// ============================================================================
// Durable Object: 240m 초대형 복합 전장 & 정밀 물리 서버
// ============================================================================
export class GameRoom {
  constructor(state, env) {
    this.state = state;
    this.sessions = new Map();
    this.players = new Map();
    this.bullets = [];
    this.arenaSize = 240; // 240m x 240m 초대형 전장

    this.obstacles = [
      // 1. 중앙 3층 전술 지휘 타워 (2층 4.4m -> 3층 옥상 8.4m)
      { x: 0, y: 2.2, z: 0, w: 20, h: 4.4, d: 18, type: 'building' },
      { x: -13.5, y: 2.2, z: 0, w: 7, h: 4.4, d: 4.5, type: 'stair', dir: 'x+' },
      { x: 13.5, y: 2.2, z: 0, w: 7, h: 4.4, d: 4.5, type: 'stair', dir: 'x-' },
      // 2층에서 3층 옥상으로 올라가는 내부/측면 계단 및 3층 전망대
      { x: 0, y: 6.4, z: -4, w: 12, h: 4.0, d: 8, type: 'tower' },
      { x: 0, y: 6.4, z: 3.5, w: 4.2, h: 4.0, d: 7, type: 'stair_z', dir: 'z-' },

      // 2. 4개 방면 감시 망루 (높이 5.6m)
      { x: -68, y: 2.8, z: -68, w: 11, h: 5.6, d: 11, type: 'tower' },
      { x: -58.5, y: 2.8, z: -68, w: 8, h: 5.6, d: 3.8, type: 'stair', dir: 'x-' },

      { x: 68, y: 2.8, z: 68, w: 11, h: 5.6, d: 11, type: 'tower' },
      { x: 58.5, y: 2.8, z: 68, w: 8, h: 5.6, d: 3.8, type: 'stair', dir: 'x+' },

      { x: -68, y: 2.8, z: 68, w: 11, h: 5.6, d: 11, type: 'tower' },
      { x: -58.5, y: 2.8, z: 68, w: 8, h: 5.6, d: 3.8, type: 'stair', dir: 'x-' },

      { x: 68, y: 2.8, z: -68, w: 11, h: 5.6, d: 11, type: 'tower' },
      { x: 58.5, y: 2.8, z: -68, w: 8, h: 5.6, d: 3.8, type: 'stair', dir: 'x+' },

      // 3. 서쪽 & 동쪽 다층 화물 컨테이너 물류 단지
      { x: -46, y: 1.6, z: 0, w: 4.5, h: 3.2, d: 14, type: 'container_red' },
      { x: -40, y: 1.6, z: 4, w: 4.5, h: 3.2, d: 14, type: 'container_blue' },
      { x: -46, y: 4.8, z: 0, w: 4.5, h: 3.2, d: 14, type: 'container_blue' },

      { x: 46, y: 1.6, z: 0, w: 4.5, h: 3.2, d: 14, type: 'container_blue' },
      { x: 40, y: 1.6, z: -4, w: 4.5, h: 3.2, d: 14, type: 'container_red' },
      { x: 46, y: 4.8, z: 0, w: 4.5, h: 3.2, d: 14, type: 'container_red' },

      // 4. 북쪽 & 남쪽 전술 창고
      { x: 0, y: 2.4, z: -56, w: 22, h: 4.8, d: 12, type: 'building' },
      { x: 0, y: 2.4, z: 56, w: 22, h: 4.8, d: 12, type: 'building' },

      // 5. 나무 보급 상자 스텝 (현실적 점프 높이(~1.2m)에 맞춰 컨테이너까지 3단 등반 경로로 재구성)
      { x: -46, y: 0.75, z: -9, w: 2.2, h: 1.5, d: 2.2, type: 'crate' },
      { x: -44.2, y: 1.5, z: -7.5, w: 2.2, h: 1.5, d: 2.2, type: 'crate' },

      { x: 46, y: 0.75, z: 9, w: 2.2, h: 1.5, d: 2.2, type: 'crate' },
      { x: 44.2, y: 1.5, z: 7.5, w: 2.2, h: 1.5, d: 2.2, type: 'crate' },

      // 6. 광장 콘크리트 방호벽 및 엄폐물
      { x: -24, y: 0.75, z: -24, w: 9, h: 1.5, d: 1.0, type: 'concrete' },
      { x: 24, y: 0.75, z: 24, w: 9, h: 1.5, d: 1.0, type: 'concrete' },
      { x: -24, y: 0.75, z: 24, w: 1.0, h: 1.5, d: 9, type: 'concrete' },
      { x: 24, y: 0.75, z: -24, w: 1.0, h: 1.5, d: 9, type: 'concrete' },
      { x: 0, y: 0.75, z: -32, w: 12, h: 1.5, d: 1.0, type: 'concrete' },
      { x: 0, y: 0.75, z: 32, w: 12, h: 1.5, d: 1.0, type: 'concrete' },
      { x: -85, y: 0.75, z: 0, w: 1.0, h: 1.5, d: 18, type: 'concrete' },
      { x: 85, y: 0.75, z: 0, w: 1.0, h: 1.5, d: 18, type: 'concrete' },
    ];

    // 오버워치식 팀 스폰 구역 (진영별 완전 분리된 안전 스폰 룸)
    // [centerX, centerZ] — 코너 4개 방면, 중앙 전장(0,0)에서 충분히 이격
    this.spawnZones = [
      { name: 'RED',   cx: -98, cz: -98, minX: -112, maxX: -84, minZ: -112, maxZ: -84, color: '#ef4444' },
      { name: 'BLUE',  cx:  98, cz: -98, minX:  84, maxX: 112, minZ: -112, maxZ: -84, color: '#3b82f6' },
      { name: 'GREEN', cx: -98, cz:  98, minX: -112, maxX: -84, minZ:  84, maxZ: 112, color: '#10b981' },
      { name: 'AMBER', cx:  98, cz:  98, minX:  84, maxX: 112, minZ:  84, maxZ: 112, color: '#f59e0b' },
    ];

    // 스폰 구역 경계벽 (물리 충돌 + 클라이언트 렌더링용 obstacles) — 4면 완전 폐쇄형 안전 룸
    for (const zn of this.spawnZones) {
      const w = zn.maxX - zn.minX;
      const d = zn.maxZ - zn.minZ;
      const t = 1.0;
      const h = 5.0;
      this.obstacles.push(
        { x: zn.cx, y: h / 2, z: zn.minZ, w: w + t, h, d: t, type: 'zone_wall' },
        { x: zn.cx, y: h / 2, z: zn.maxZ, w: w + t, h, d: t, type: 'zone_wall' },
        { x: zn.minX, y: h / 2, z: zn.cz, w: t, h, d: d + t, type: 'zone_wall' },
        { x: zn.maxX, y: h / 2, z: zn.cz, w: t, h, d: d + t, type: 'zone_wall' }
      );
    }

    // 구역 내 엄폐물 (팀별 동일 레이아웃) — 스폰 지점(중앙)과 겹치지 않게 배치
    for (const zn of this.spawnZones) {
      this.obstacles.push(
        { x: zn.cx - 7, y: 0.75, z: zn.cz, w: 1.0, h: 1.5, d: 10, type: 'concrete' },
        { x: zn.cx + 7, y: 0.75, z: zn.cz, w: 1.0, h: 1.5, d: 10, type: 'concrete' },
        { x: zn.cx, y: 0.9, z: zn.cz - 7, w: 5, h: 1.8, d: 2.5, type: 'crate' },
        { x: zn.cx, y: 0.9, z: zn.cz + 7, w: 5, h: 1.8, d: 2.5, type: 'crate' }
      );
    }

    this.zoneAssignments = []; // 라운드 로빈 진영 배정
    this.tickInterval = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const name = (url.searchParams.get('name') || 'Operative').slice(0, 14);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.handleSession(server, name);
    return new Response(null, { status: 101, webSocket: client });
  }

  handleSession(ws, name) {
    ws.accept();
    const id = crypto.randomUUID().slice(0, 8);
    const teamColors = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4'];
    const color = teamColors[Math.floor(Math.random() * teamColors.length)];

    // 먼저 플레이어를 등록한 뒤, 배정된 스폰 구역 내부에서만 스폰 지점을 생성
    const player = {
      id,
      name,
      color,
      x: 0,
      y: 0,
      z: 0,
      zone: null,
      vx: 0,
      vy: 0,
      vz: 0,
      grounded: true,
      crouching: false,
      stamina: 100,
      yaw: 0,
      pitch: 0,
      hp: 100,
      kills: 0,
      credits: 0,
      deaths: 0,
      weapon: 'pistol',
      ownedWeapons: ['pistol'],
      input: { f: false, b: false, l: false, r: false, jump: false, sprint: false, crouch: false },
      lastShot: 0,
      deadUntil: 0,
    };

    this.sessions.set(ws, id);
    this.players.set(id, player);

    // 진영(스폰 구역) 배정 및 해당 구역 내부 스폰
    const zone = this.assignZone(player);
    const spawn = this.getZoneSpawn(zone);
    player.x = spawn.x;
    player.z = spawn.z;
    // 자신의 구역 중심을 바라보도록 초기 시야 설정
    player.yaw = Math.atan2(player.x - zone.cx, player.z - zone.cz);

    ws.send(JSON.stringify({
      type: 'init',
      id,
      arenaSize: this.arenaSize,
      obstacles: this.obstacles,
      weapons: WEAPONS,
      spawnZones: this.spawnZones,
      myZone: zone.name,
      zoneColor: zone.color,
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
    if (p.ownedWeapons.includes(weaponId)) {
      p.weapon = weaponId;
      return;
    }
    if (p.credits >= spec.cost) {
      p.credits -= spec.cost;
      p.ownedWeapons.push(weaponId);
      p.weapon = weaponId;
    }
  }

  getSafeSpawn() {
    const limit = this.arenaSize / 2 - 14;
    for (let i = 0; i < 45; i++) {
      const x = (Math.random() * 2 - 1) * limit;
      const z = (Math.random() * 2 - 1) * limit;
      if (!this.collidesHorizontal(x, 0, z, 1.5, 2.0)) {
        return { x, z };
      }
    }
    return { x: -95, z: -95 };
  }

  // 오버워치식: 플레이어에게 진영(스폰 구역)을 라운드 로빈으로 배정
  assignZone(p) {
    const counts = this.spawnZones.map(() => 0);
    for (const other of this.players.values()) {
      if (other.id !== p.id && other.zone != null) counts[other.zone]++;
    }
    let best = 0;
    for (let i = 1; i < this.spawnZones.length; i++) {
      if (counts[i] < counts[best]) best = i;
    }
    p.zone = best;
    return this.spawnZones[best];
  }

  // 지정된 스폰 구역 내부에서만 안전 스폰 지점을 생성 (구역 분리 보장)
  getZoneSpawn(zone) {
    for (let i = 0; i < 30; i++) {
      const x = zone.minX + 4 + Math.random() * (zone.maxX - zone.minX - 8);
      const z = zone.minZ + 4 + Math.random() * (zone.maxZ - zone.minZ - 8);
      if (!this.collidesHorizontal(x, 0, z, 1.2, 2.0)) {
        return { x, z };
      }
    }
    return { x: zone.cx, z: zone.cz };
  }

  getSupportHeight(x, y, z, r) {
    let supportY = 0;
    for (const obs of this.obstacles) {
      const halfW = obs.w / 2 + r * 0.45;
      const halfD = obs.d / 2 + r * 0.45;
      if (Math.abs(x - obs.x) <= halfW && Math.abs(z - obs.z) <= halfD) {
        if (obs.type === 'stair') {
          const minX = obs.x - obs.w / 2;
          const maxX = obs.x + obs.w / 2;
          const ratio = obs.dir === 'x+'
            ? Math.max(0, Math.min(1, (x - minX) / obs.w))
            : Math.max(0, Math.min(1, (maxX - x) / obs.w));
          const stairTop = (obs.y - obs.h / 2) + ratio * obs.h;
          if (y + 0.7 >= stairTop) supportY = Math.max(supportY, stairTop);
        } else if (obs.type === 'stair_z') {
          const minZ = obs.z - obs.d / 2;
          const maxZ = obs.z + obs.d / 2;
          const ratio = obs.dir === 'z+'
            ? Math.max(0, Math.min(1, (z - minZ) / obs.d))
            : Math.max(0, Math.min(1, (maxZ - z) / obs.d));
          const stairTop = (obs.y - obs.h / 2) + ratio * obs.h;
          if (y + 0.7 >= stairTop) supportY = Math.max(supportY, stairTop);
        } else {
          const topY = obs.y + obs.h / 2;
          if (y + 0.58 >= topY) supportY = Math.max(supportY, topY);
        }
      }
    }
    return supportY;
  }

  collidesHorizontal(x, y, z, r, h) {
    for (const obs of this.obstacles) {
      if (obs.type === 'stair' || obs.type === 'stair_z') continue;
      const halfW = obs.w / 2 + r;
      const halfD = obs.d / 2 + r;
      const minY = obs.y - obs.h / 2;
      const maxY = obs.y + obs.h / 2;

      if (
        Math.abs(x - obs.x) < halfW &&
        Math.abs(z - obs.z) < halfD &&
        y + 0.5 < maxY &&
        y + h > minY
      ) {
        return true;
      }
    }
    return false;
  }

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

    const horizSpeed = Math.hypot(p.vx, p.vz);
    // 앉기 상태에서는 탄 퍼짐 35% 감소, 공중 점프 중에는 탄 퍼짐 증가
    const stanceMult = p.crouching ? 0.65 : 1.0;
    const dynamicSpread = (spec.spread + (p.grounded ? horizSpeed * 0.035 : 0.065)) * stanceMult;

    const yaw = p.yaw + (Math.random() - 0.5) * dynamicSpread;
    const pitch = p.pitch + (Math.random() - 0.5) * dynamicSpread;

    const dirX = -Math.sin(yaw) * Math.cos(pitch);
    const dirY = Math.sin(pitch);
    const dirZ = -Math.cos(yaw) * Math.cos(pitch);
    const eyeHeight = p.y + (p.crouching ? 1.05 : 1.62);

    this.bullets.push({
      ownerId: p.id,
      weapon: p.weapon,
      damage: spec.damage,
      drag: spec.drag,
      drop: spec.drop,
      knockback: spec.knockback,
      color: p.weapon === 'sniper' ? '#fde047' : '#fb923c',
      x: p.x + dirX * 1.1,
      y: eyeHeight + dirY * 1.1,
      z: p.z + dirZ * 1.1,
      vx: dirX * spec.speed,
      vy: dirY * spec.speed,
      vz: dirZ * spec.speed,
      life: 65,
    });
  }

  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1000 / 30);
  }

  update() {
    const now = Date.now();
    const playerRadius = 0.6;
    const halfArena = this.arenaSize / 2 - playerRadius;
    const events = [];

    for (const p of this.players.values()) {
      if (p.hp <= 0) {
        if (now >= p.deadUntil) {
          // 부활 시에도 반드시 배정된 스폰 구역 내부로만 리스폰 (구역 분리 유지)
          const zone = this.spawnZones[p.zone ?? 0];
          const spawn = this.getZoneSpawn(zone);
          p.x = spawn.x;
          p.y = 0;
          p.z = spawn.z;
          p.vx = 0; p.vy = 0; p.vz = 0;
          p.stamina = 100;
          p.hp = 100;
        }
        continue;
      }

      // 앉기 상태 및 히트박스 높이 결정
      p.crouching = Boolean(p.input.crouch);
      const playerHeight = p.crouching ? 1.25 : 1.9;

      // 스태미나 & 전력질주 물리
      const isMoving = p.input.f || p.input.b || p.input.l || p.input.r;
      const canSprint = p.input.sprint && !p.crouching && isMoving && p.stamina > 5;
      if (canSprint) {
        p.stamina = Math.max(0, p.stamina - 0.85);
      } else {
        p.stamina = Math.min(100, p.stamina + 0.55);
      }

      // 방향 벡터 계산
      const forwardX = -Math.sin(p.yaw);
      const forwardZ = -Math.cos(p.yaw);
      const rightX = Math.cos(p.yaw);
      const rightZ = -Math.sin(p.yaw);

      let wishX = 0;
      let wishZ = 0;
      if (p.input.f) { wishX += forwardX; wishZ += forwardZ; }
      if (p.input.b) { wishX -= forwardX; wishZ -= forwardZ; }
      if (p.input.r) { wishX += rightX; wishZ += rightZ; }
      if (p.input.l) { wishX -= rightX; wishZ -= rightZ; }

      if (wishX !== 0 || wishZ !== 0) {
        const len = Math.hypot(wishX, wishZ);
        wishX /= len;
        wishZ /= len;
      }

      // 관성 가속 & 지면 마찰력 vs 공중 공기저항 (조작감 개선: 즉각적 반응 + 부드러운 정지)
      const maxSpeed = p.crouching ? 0.18 : (canSprint ? 0.46 : 0.32);
      const accel = p.grounded ? 0.17 : 0.035;   // 공중에서도 약간의 조향 가능 (과도한 얼음판 느낌 제거)
      const friction = p.grounded ? 0.70 : 0.985;

      p.vx = p.vx * friction + wishX * accel;
      p.vz = p.vz * friction + wishZ * accel;

      const currentSpeed = Math.hypot(p.vx, p.vz);
      if (currentSpeed > maxSpeed && p.grounded) {
        p.vx = (p.vx / currentSpeed) * maxSpeed;
        p.vz = (p.vz / currentSpeed) * maxSpeed;
      }

      // 계단 자동 승하차 (step-up): 상승분은 수평 이동에 합산하여 걸림 없이 계단을 오름
      const curSupport = this.getSupportHeight(p.x, p.y, p.z, playerRadius);

      const applyStepUp = (nx, nz) => {
        const newSupport = this.getSupportHeight(nx, p.y, nz, playerRadius);
        if (newSupport <= curSupport + 0.55 && newSupport >= p.y - 0.001) {
          p.y = newSupport;
          p.grounded = true;
          p.vy = 0;
        }
      };

      // 수평 벽 슬라이딩 충돌
      const nextX = Math.max(-halfArena, Math.min(halfArena, p.x + p.vx));
      if (!this.collidesHorizontal(nextX, p.y, p.z, playerRadius, playerHeight)) {
        p.x = nextX;
        applyStepUp(p.x, p.z);
      } else {
        p.vx = 0;
      }

      const nextZ = Math.max(-halfArena, Math.min(halfArena, p.z + p.vz));
      if (!this.collidesHorizontal(p.x, p.y, nextZ, playerRadius, playerHeight)) {
        p.z = nextZ;
        applyStepUp(p.x, p.z);
      } else {
        p.vz = 0;
      }

      // 현실적 포물선 점프 물리 (30Hz 기준 중력 0.045/tick ≈ 1.35m/s² — 게임 스케일 1G, 점프 높이 ~1.1m)
      const groundY = this.getSupportHeight(p.x, p.y, p.z, playerRadius);

      if (p.input.jump && !p.jumpConsumed && p.grounded && !p.crouching && p.stamina >= 12) {
        p.vy = 0.31;            // 약 9.3 m/s 환산 — 사람 점프 높이에 맞는 현실 수직속도
        p.grounded = false;
        p.stamina -= 12;
        p.vx *= 1.06;           // 전방 모멘텀 소폭 보존 (과도한 공중 가속 제거)
        p.vz *= 1.06;
        p.jumpConsumed = true;  // 탭 점프 1회 보장: Space를 다시 누르기 전까지 재점프 불가
        events.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y, z: p.z });
      }
      if (!p.input.jump) p.jumpConsumed = false;

      p.y += p.vy;
      if (p.y > groundY + 0.01) {
        p.grounded = false;
        p.vy -= 0.045;          // 일정한 중력 가속도 (비현실적인 장기 체공/floating 제거)
      } else {
        if (!p.grounded) {
          const impactVy = p.vy;
          events.push({ type: 'land', playerId: p.id, impact: Math.abs(impactVy) });

          if (impactVy < -0.62) {
            const fallDamage = Math.floor((Math.abs(impactVy) - 0.62) * 145);
            if (fallDamage > 0) {
              p.hp = Math.max(0, p.hp - fallDamage);
              if (p.hp === 0) {
                p.deaths += 1;
                p.deadUntil = now + 3000;
                events.push({
                  type: 'kill',
                  killer: '추락(FALL)',
                  victim: p.name,
                  weapon: 'GRAVITY',
                  x: p.x, y: p.y + 1, z: p.z, color: '#94a3b8'
                });
              }
            }
          }
        }
        p.y = groundY;
        p.vy = 0;
        p.grounded = true;
      }
    }

    // 탄도 공기저항 + 중력 낙차 + 넉백 + 헤드샷 판정
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx;
      b.y += b.vy;
      b.z += b.vz;

      b.vx *= b.drag;
      b.vy = b.vy * b.drag - b.drop;
      b.vz *= b.drag;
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
        const targetHeight = target.crouching ? 1.25 : 1.9;
        const horizDist = Math.hypot(target.x - b.x, target.z - b.z);

        if (horizDist < 0.72 && b.y >= target.y && b.y <= target.y + targetHeight) {
          const headThreshold = target.y + (target.crouching ? 0.92 : 1.48);
          const isHeadshot = b.y >= headThreshold;
          const finalDamage = isHeadshot ? b.damage * 2 : b.damage;
          target.hp -= finalDamage;

          // 피격 물리 넉백 적용
          const bSpeed = Math.hypot(b.vx, b.vz) || 1;
          target.vx += (b.vx / bSpeed) * b.knockback;
          target.vz += (b.vz / bSpeed) * b.knockback;

          events.push({
            type: 'hit',
            x: b.x, y: b.y, z: b.z,
            color: isHeadshot ? '#facc15' : '#ef4444',
            headshot: isHeadshot,
            shooterId: b.ownerId,
          });

          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 3000;
            const killer = this.players.get(b.ownerId);
            if (killer) {
              killer.kills += 1;
              killer.credits += 1;
            }

            events.push({
              type: 'kill',
              killer: killer ? killer.name : 'Unknown',
              victim: target.name,
              weapon: isHeadshot ? `${b.weapon.toUpperCase()} 🎯HEADSHOT` : b.weapon.toUpperCase(),
              x: target.x, y: target.y + 1, z: target.z,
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
        vx: Math.round(p.vx * 100) / 100,
        vz: Math.round(p.vz * 100) / 100,
        grounded: p.grounded,
        crouching: p.crouching,
        zone: p.zone,
        stamina: Math.round(p.stamina),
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