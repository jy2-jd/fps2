var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// .wrangler/tmp/bundle-xwtfCL/strip-cf-connecting-ip-header.js
function stripCfConnectingIPHeader(input, init) {
  const request = new Request(input, init);
  request.headers.delete("CF-Connecting-IP");
  return request;
}
__name(stripCfConnectingIPHeader, "stripCfConnectingIPHeader");
globalThis.fetch = new Proxy(globalThis.fetch, {
  apply(target, thisArg, argArray) {
    return Reflect.apply(target, thisArg, [
      stripCfConnectingIPHeader.apply(null, argArray)
    ]);
  }
});

// src/index.js
import clientHtml from "./e3f86f4acfea8e08f3beb8ca57eb98a32f6ca743-client.html";
var src_default = {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      return new Response(clientHtml, {
        headers: { "Content-Type": "text/html; charset=utf-8" }
      });
    }
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const roomName = url.searchParams.get("room") || "fps-arena-1";
      const roomId = env.GAME_ROOM.idFromName(roomName);
      return env.GAME_ROOM.get(roomId).fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  }
};
var GameRoom = class {
  constructor(state, env) {
    this.state = state;
    this.sessions = /* @__PURE__ */ new Map();
    this.players = /* @__PURE__ */ new Map();
    this.bullets = [];
    this.arenaSize = 80;
    this.obstacles = [
      { x: 0, y: 2, z: 0, w: 6, h: 4, d: 6 },
      { x: -16, y: 1.5, z: -14, w: 8, h: 3, d: 3 },
      { x: 16, y: 1.5, z: 14, w: 8, h: 3, d: 3 },
      { x: -15, y: 2.5, z: 15, w: 4, h: 5, d: 4 },
      { x: 15, y: 2.5, z: -15, w: 4, h: 5, d: 4 }
    ];
    this.tickInterval = null;
  }
  async fetch(request) {
    const url = new URL(request.url);
    const name = (url.searchParams.get("name") || "Agent").slice(0, 14);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.handleSession(server, name);
    return new Response(null, { status: 101, webSocket: client });
  }
  handleSession(ws, name) {
    ws.accept();
    const id = crypto.randomUUID().slice(0, 8);
    const colors = ["#00f3ff", "#ff007f", "#00ff66", "#ffaa00", "#b84dff", "#ffff00"];
    const color = colors[Math.floor(Math.random() * colors.length)];
    const spawn = this.getSafeSpawn();
    const player = {
      id,
      name,
      color,
      x: spawn.x,
      y: 0,
      // 발바닥 기준 높이 (0 = 바닥)
      z: spawn.z,
      vy: 0,
      yaw: 0,
      pitch: 0,
      hp: 100,
      kills: 0,
      deaths: 0,
      input: { f: false, b: false, l: false, r: false, jump: false },
      lastShot: 0,
      deadUntil: 0
    };
    this.sessions.set(ws, id);
    this.players.set(id, player);
    ws.send(JSON.stringify({
      type: "init",
      id,
      arenaSize: this.arenaSize,
      obstacles: this.obstacles
    }));
    if (!this.tickInterval)
      this.startLoop();
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(event.data);
        const p = this.players.get(id);
        if (!p)
          return;
        if (msg.type === "input") {
          p.input = msg.input;
          p.yaw = msg.yaw;
          p.pitch = msg.pitch;
        } else if (msg.type === "shoot") {
          this.spawnBullet(p);
        }
      } catch (e) {
      }
    });
    const cleanup = /* @__PURE__ */ __name(() => {
      this.sessions.delete(ws);
      this.players.delete(id);
      if (this.sessions.size === 0 && this.tickInterval) {
        clearInterval(this.tickInterval);
        this.tickInterval = null;
        this.bullets = [];
      }
    }, "cleanup");
    ws.addEventListener("close", cleanup);
    ws.addEventListener("error", cleanup);
  }
  getSafeSpawn() {
    const limit = this.arenaSize / 2 - 4;
    for (let i = 0; i < 25; i++) {
      const x = (Math.random() * 2 - 1) * limit;
      const z = (Math.random() * 2 - 1) * limit;
      if (!this.collidesWithObstacles(x, 0, z, 1, 2)) {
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
      if (Math.abs(x - obs.x) < halfW && Math.abs(z - obs.z) < halfD && y < maxY && y + h > minY) {
        return true;
      }
    }
    return false;
  }
  spawnBullet(p) {
    const now = Date.now();
    if (p.hp <= 0 || now - p.lastShot < 200)
      return;
    p.lastShot = now;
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
      life: 50
    });
  }
  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1e3 / 30);
  }
  update() {
    const now = Date.now();
    const moveSpeed = 0.35;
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
      if (p.input.f) {
        dx += forwardX;
        dz += forwardZ;
      }
      if (p.input.b) {
        dx -= forwardX;
        dz -= forwardZ;
      }
      if (p.input.r) {
        dx += rightX;
        dz += rightZ;
      }
      if (p.input.l) {
        dx -= rightX;
        dz -= rightZ;
      }
      if (dx !== 0 || dz !== 0) {
        const len = Math.hypot(dx, dz);
        dx = dx / len * moveSpeed;
        dz = dz / len * moveSpeed;
        const nextX = Math.max(-halfArena, Math.min(halfArena, p.x + dx));
        if (!this.collidesWithObstacles(nextX, p.y, p.z, playerRadius, playerHeight)) {
          p.x = nextX;
        }
        const nextZ = Math.max(-halfArena, Math.min(halfArena, p.z + dz));
        if (!this.collidesWithObstacles(p.x, p.y, nextZ, playerRadius, playerHeight)) {
          p.z = nextZ;
        }
      }
      if (p.input.jump && p.y === 0) {
        p.vy = 0.42;
      }
      p.y += p.vy;
      if (p.y > 0) {
        p.vy -= 0.025;
      } else {
        p.y = 0;
        p.vy = 0;
      }
    }
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx;
      b.y += b.vy;
      b.z += b.vz;
      b.life--;
      if (b.life <= 0 || b.y < 0 || Math.abs(b.x) > this.arenaSize / 2 || Math.abs(b.z) > this.arenaSize / 2 || this.collidesWithObstacles(b.x, b.y, b.z, 0.15, 0.15)) {
        events.push({ type: "hit", x: b.x, y: b.y, z: b.z, color: b.color });
        this.bullets.splice(i, 1);
        continue;
      }
      for (const target of this.players.values()) {
        if (target.id === b.ownerId || target.hp <= 0)
          continue;
        const horizDist = Math.hypot(target.x - b.x, target.z - b.z);
        if (horizDist < 0.75 && b.y >= target.y && b.y <= target.y + playerHeight) {
          target.hp -= 25;
          events.push({ type: "hit", x: b.x, y: b.y, z: b.z, color: b.color });
          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 3e3;
            const killer = this.players.get(b.ownerId);
            if (killer)
              killer.kills += 1;
            events.push({
              type: "kill",
              killer: killer ? killer.name : "Unknown",
              victim: target.name,
              x: target.x,
              y: target.y + 1,
              z: target.z,
              color: target.color
            });
          }
          this.bullets.splice(i, 1);
          break;
        }
      }
    }
    const snapshot = JSON.stringify({
      type: "state",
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
        deaths: p.deaths
      })),
      bullets: this.bullets.map((b) => ({
        x: Math.round(b.x * 10) / 10,
        y: Math.round(b.y * 10) / 10,
        z: Math.round(b.z * 10) / 10,
        color: b.color
      })),
      events
    });
    for (const ws of this.sessions.keys()) {
      try {
        ws.send(snapshot);
      } catch (e) {
        this.sessions.delete(ws);
      }
    }
  }
};
__name(GameRoom, "GameRoom");

// node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    return Response.json(error, {
      status: 500,
      headers: { "MF-Experimental-Error-Stack": "true" }
    });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-xwtfCL/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-xwtfCL/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof __Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
__name(__Facade_ScheduledController__, "__Facade_ScheduledController__");
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = (request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    };
    #dispatcher = (type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    };
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  GameRoom,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
