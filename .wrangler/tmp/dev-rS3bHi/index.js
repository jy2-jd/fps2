var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// .wrangler/tmp/bundle-mV7UhH/strip-cf-connecting-ip-header.js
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
import clientHtml from "./0cdcc3349286aa14c65b12b5c69651ca69542857-client.html";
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
      const roomName = url.searchParams.get("room") || "default-arena";
      const roomId = env.GAME_ROOM.idFromName(roomName);
      const roomStub = env.GAME_ROOM.get(roomId);
      return roomStub.fetch(request);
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
    this.arena = { width: 1200, height: 800 };
    this.obstacles = [
      { x: 300, y: 200, w: 80, h: 200 },
      { x: 820, y: 400, w: 80, h: 200 },
      { x: 520, y: 360, w: 160, h: 80 }
    ];
    this.tickInterval = null;
  }
  async fetch(request) {
    const url = new URL(request.url);
    const playerName = (url.searchParams.get("name") || "Agent").slice(0, 14);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.handleSession(server, playerName);
    return new Response(null, {
      status: 101,
      webSocket: client
    });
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
      y: spawn.y,
      angle: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      input: { up: false, down: false, left: false, right: false },
      lastShot: 0,
      deadUntil: 0
    };
    this.sessions.set(ws, id);
    this.players.set(id, player);
    ws.send(JSON.stringify({
      type: "init",
      id,
      arena: this.arena,
      obstacles: this.obstacles
    }));
    if (!this.tickInterval) {
      this.startLoop();
    }
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(event.data);
        const p = this.players.get(id);
        if (!p)
          return;
        if (msg.type === "input") {
          p.input = msg.input;
          p.angle = msg.angle;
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
      if (dx * dx + dy * dy < radius * radius)
        return true;
    }
    return false;
  }
  spawnBullet(player) {
    const now = Date.now();
    if (player.hp <= 0 || now - player.lastShot < 180)
      return;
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
      life: 65
    });
  }
  startLoop() {
    this.tickInterval = setInterval(() => this.update(), 1e3 / 30);
  }
  update() {
    const now = Date.now();
    const moveSpeed = 5.5;
    const playerRadius = 18;
    const events = [];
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
      if (p.input.up)
        dy -= 1;
      if (p.input.down)
        dy += 1;
      if (p.input.left)
        dx -= 1;
      if (p.input.right)
        dx += 1;
      if (dx !== 0 || dy !== 0) {
        const len = Math.hypot(dx, dy);
        dx = dx / len * moveSpeed;
        dy = dy / len * moveSpeed;
        const nextX = Math.max(playerRadius, Math.min(this.arena.width - playerRadius, p.x + dx));
        if (!this.collidesWithObstacles(nextX, p.y, playerRadius)) {
          p.x = nextX;
        }
        const nextY = Math.max(playerRadius, Math.min(this.arena.height - playerRadius, p.y + dy));
        if (!this.collidesWithObstacles(p.x, nextY, playerRadius)) {
          p.y = nextY;
        }
      }
    }
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.x += b.vx;
      b.y += b.vy;
      b.life--;
      if (b.life <= 0 || b.x < 0 || b.x > this.arena.width || b.y < 0 || b.y > this.arena.height || this.collidesWithObstacles(b.x, b.y, 4)) {
        events.push({ type: "hit", x: b.x, y: b.y, color: b.color });
        this.bullets.splice(i, 1);
        continue;
      }
      for (const target of this.players.values()) {
        if (target.id === b.ownerId || target.hp <= 0)
          continue;
        if (Math.hypot(target.x - b.x, target.y - b.y) < playerRadius + 4) {
          target.hp -= 25;
          events.push({ type: "hit", x: b.x, y: b.y, color: b.color });
          if (target.hp <= 0) {
            target.hp = 0;
            target.deaths += 1;
            target.deadUntil = now + 2500;
            const killer = this.players.get(b.ownerId);
            if (killer)
              killer.kills += 1;
            events.push({
              type: "kill",
              killer: killer ? killer.name : "Unknown",
              victim: target.name,
              x: target.x,
              y: target.y,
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
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        angle: Math.round(p.angle * 100) / 100,
        hp: p.hp,
        kills: p.kills,
        deaths: p.deaths
      })),
      bullets: this.bullets.map((b) => ({
        x: Math.round(b.x),
        y: Math.round(b.y),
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

// .wrangler/tmp/bundle-mV7UhH/middleware-insertion-facade.js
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

// .wrangler/tmp/bundle-mV7UhH/middleware-loader.entry.ts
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
